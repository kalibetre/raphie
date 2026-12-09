import { randomUUID } from "node:crypto";

import type {
  HandoffLink,
  HandoffLinks,
  IssuedHandoffGrant,
  RuntimePairingPoll,
  RuntimePairingStart,
} from "@raphie/contracts";

import { APP_HEADER, boundedBody, WEB_HOST_AGENT } from "../auth/gateway";
import {
  isRuntimeId,
  pairedRuntimeInfo,
  type PairedRuntimes,
  pollPairing,
  runtimeAddress,
  startPairing,
} from "./paired-runtimes.server";

const noStore = { "cache-control": "no-store" };

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: noStore });

/** A pairing waiting for the owner's approval on the other host. The device
 * code stays here; the browser only holds the pairing's id. */
type Pending = {
  address: string;
  deviceCode: string;
  expiresAt: number;
  /** A poll is asking the other host right now. */
  polling: boolean;
};

/** Pairings in progress at once; more is a client gone wrong. */
const MAX_PENDING = 16;

/** How long a paired runtime may take to start answering. Streams may then
 * run as long as they like. */
const ANSWER_TIMEOUT_MS = 30_000;

export type PairedRuntimeOptions = {
  runtimes: PairedRuntimes;
  /** This host's own runtime, which cannot be paired with itself. */
  localRuntime: () => Promise<string | undefined>;
  /** Where this host's own runtime answers, for its handoff links. */
  localBase?: () => string;
  /** Every origin this host answers on. */
  origins: string[];
  fetcher?: (input: string, init?: RequestInit) => Promise<Response>;
  pending?: Map<string, Pending>;
  now?: () => number;
};

const pendingPairings = new Map<string, Pending>();

/** A path segment, or undefined when its escapes are malformed. */
function segment(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

/** What to tell the owner when the other host issued a token this host then
 * dropped: it stays listed there until disconnected. */
const leftDevice = `Disconnect “${WEB_HOST_AGENT}” in that runtime's Settings → Account.`;

/**
 * `/api/web/paired-runtimes`: list, pair and forget paired runtimes. Pairing
 * opens another runtime's bots to anyone signed in here, so like every
 * access change it answers to a signed-in browser only, never a device.
 */
export async function handlePairedRuntimes(
  request: Request,
  path: string,
  options: PairedRuntimeOptions,
): Promise<Response> {
  if (request.headers.get(APP_HEADER))
    return json({ error: "Pair runtimes from a signed-in browser." }, 403);
  const { runtimes } = options;
  const pending = options.pending ?? pendingPairings;
  const now = options.now ?? Date.now;
  for (const [id, pairing] of pending)
    if (pairing.expiresAt <= now()) pending.delete(id);
  const rest = path.slice("/api/web/paired-runtimes".length);

  if (rest === "" || rest === "/") {
    if (request.method !== "GET")
      return json({ error: "Method not allowed." }, 405);
    return json({ items: runtimes.list() });
  }

  if (rest === "/pairings") {
    if (request.method !== "POST")
      return json({ error: "Method not allowed." }, 405);
    const text = await boundedBody(request);
    if (text === null) return json({ error: "Request too large." }, 413);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return json({ error: "Invalid JSON." }, 400);
    }
    const value = (body as { address?: unknown } | null)?.address;
    if (typeof value !== "string")
      return json({ error: "Enter the other runtime's address." }, 400);
    let address: string;
    try {
      address = runtimeAddress(value);
    } catch (error) {
      return json({ error: (error as Error).message }, 400);
    }
    if (options.origins.includes(address))
      return json({ error: "That address is this runtime." }, 400);
    if (pending.size >= MAX_PENDING)
      return json(
        { error: "Too many pairings are waiting. Finish or let one expire." },
        429,
      );
    try {
      const start = await startPairing(address, options.fetcher);
      const pairing = randomUUID();
      pending.set(pairing, {
        address,
        deviceCode: start.deviceCode,
        expiresAt: now() + start.expiresIn * 1000,
        polling: false,
      });
      return json({
        pairing,
        userCode: start.userCode,
        verificationUrl: start.verificationUrl,
        interval: start.interval,
        expiresIn: start.expiresIn,
      } satisfies RuntimePairingStart);
    } catch (error) {
      return json({ error: (error as Error).message }, 502);
    }
  }

  const pairingMatch = /^\/pairings\/([\w-]{1,64})$/.exec(rest);
  if (pairingMatch) {
    if (request.method !== "POST")
      return json({ error: "Method not allowed." }, 405);
    const id = pairingMatch[1]!;
    const pairing = pending.get(id);
    if (!pairing)
      return json({ status: "expired" } satisfies RuntimePairingPoll);
    // A second poll while one is out would spend the code twice.
    if (pairing.polling)
      return json({ status: "pending" } satisfies RuntimePairingPoll);
    pairing.polling = true;
    let token: string | undefined;
    try {
      const poll = await pollPairing(
        pairing.address,
        pairing.deviceCode,
        options.fetcher,
      );
      if (poll.status !== "approved") {
        if (poll.status === "denied" || poll.status === "expired")
          pending.delete(id);
        return json({ status: poll.status } satisfies RuntimePairingPoll);
      }
      pending.delete(id);
      token = poll.token;
      const info = await pairedRuntimeInfo(
        pairing.address,
        token,
        options.fetcher,
      );
      if (info.id === (await options.localRuntime()))
        return json(
          { error: `That address is this runtime. ${leftDevice}` },
          400,
        );
      const runtime = runtimes.save({
        id: info.id,
        name: info.name,
        address: pairing.address,
        token,
      });
      return json({ status: "paired", runtime } satisfies RuntimePairingPoll);
    } catch (error) {
      const message = (error as Error).message;
      return json(
        { error: token ? `${message} ${leftDevice}` : message },
        token ? 400 : 502,
      );
    } finally {
      pairing.polling = false;
    }
  }

  const linkMatch = /^\/([^/]{1,256})\/handoff-link$/.exec(rest);
  if (linkMatch) {
    const id = segment(linkMatch[1]!);
    const runtime = id && isRuntimeId(id) ? runtimes.get(id) : undefined;
    if (!runtime || !options.localBase)
      return json({ error: "No runtime is paired by that id." }, 404);
    if (request.method === "POST")
      return linkRuntime(runtime, options.localBase(), options.fetcher);
    if (request.method === "DELETE")
      return unlinkRuntime(runtime.id, options.localBase(), options.fetcher);
    return json({ error: "Method not allowed." }, 405);
  }

  const runtimeMatch = /^\/([^/]{1,256})$/.exec(rest);
  if (runtimeMatch) {
    if (request.method !== "DELETE")
      return json({ error: "Method not allowed." }, 405);
    const id = segment(runtimeMatch[1]!);
    if (id === undefined) return json({ error: "Invalid runtime id." }, 400);
    // Unpairing ends this runtime's handoff link to it too.
    if (options.localBase && runtimes.get(id))
      await unlinkRuntime(id, options.localBase(), options.fetcher);
    return runtimes.remove(id)
      ? new Response(null, { status: 204, headers: noStore })
      : json({ error: "No runtime is paired by that id." }, 404);
  }

  return json({ error: "Not found." }, 404);
}

/** Calls a runtime's API as its web client, with a token when it is another runtime. */
async function call<T>(
  base: string,
  path: string,
  init: { method?: string; body?: unknown; token?: string },
  fetcher: PairedRuntimeOptions["fetcher"] = fetch,
): Promise<T> {
  const response = await fetcher(new URL(path, base).href, {
    method: init.method ?? "GET",
    redirect: "error",
    headers: {
      "x-raphie-client": "web",
      ...(init.token
        ? {
            authorization: `Bearer ${init.token}`,
            "user-agent": WEB_HOST_AGENT,
          }
        : {}),
      ...(init.body === undefined
        ? {}
        : { "content-type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
  });
  const payload = (await response.json().catch(() => null)) as
    (T & { error?: unknown }) | null;
  if (!response.ok)
    throw new Error(
      typeof payload?.error === "string"
        ? payload.error
        : "The runtime refused the request.",
    );
  return payload as T;
}

/**
 * Lets this host's runtime's bots hand tasks to a paired runtime's bots: the
 * paired runtime grants a link, and this host's runtime starts using it at
 * the address this host reaches it by. The token never reaches the browser.
 */
async function linkRuntime(
  runtime: NonNullable<ReturnType<PairedRuntimes["get"]>>,
  base: string,
  fetcher: PairedRuntimeOptions["fetcher"],
) {
  if (!runtime.paired)
    return json(
      {
        error: `${runtime.name} no longer accepts this runtime. Pair it again.`,
      },
      401,
    );
  let issued: IssuedHandoffGrant;
  try {
    const self = await call<{ identity?: { id?: string }; name?: string }>(
      base,
      "/api/runtime",
      {},
      fetcher,
    );
    if (!self.identity?.id)
      return json({ error: "This runtime didn't say who it is." }, 502);
    issued = await call<IssuedHandoffGrant>(
      runtime.address,
      "/api/runtime/handoff-links/grants",
      {
        method: "POST",
        token: runtime.token,
        body: {
          runtime: { id: self.identity.id, name: self.name ?? "Raphie" },
        },
      },
      fetcher,
    );
  } catch (error) {
    return json(
      {
        error: `${runtime.name} didn't grant the link: ${(error as Error).message}`,
      },
      502,
    );
  }
  try {
    const link = await call<HandoffLink>(
      base,
      "/api/runtime/handoff-links",
      {
        method: "POST",
        body: { address: runtime.address, token: issued.token },
      },
      fetcher,
    );
    return json(link);
  } catch (error) {
    // Unused, the grant is withdrawn again.
    await call(
      runtime.address,
      `/api/runtime/handoff-links/grants/${encodeURIComponent(issued.grant.id)}`,
      { method: "DELETE", token: runtime.token },
      fetcher,
    ).catch(() => {});
    return json({ error: (error as Error).message }, 502);
  }
}

/** Stops this host's runtime's bots handing tasks to a paired runtime. */
async function unlinkRuntime(
  runtimeId: string,
  base: string,
  fetcher: PairedRuntimeOptions["fetcher"],
) {
  try {
    const { links } = await call<HandoffLinks>(
      base,
      "/api/runtime/handoff-links",
      {},
      fetcher,
    );
    const link = links.find((item) => item.runtime.id === runtimeId);
    if (link)
      await call(
        base,
        `/api/runtime/handoff-links/${encodeURIComponent(link.id)}`,
        { method: "DELETE" },
        fetcher,
      );
    return new Response(null, { status: 204, headers: noStore });
  } catch (error) {
    return json({ error: (error as Error).message }, 502);
  }
}

/** Request headers a paired runtime is sent besides the token. */
const FORWARDED_REQUEST_HEADERS = [
  "content-type",
  "accept",
  "last-event-id",
  "x-raphie-client",
  "range",
  "if-range",
  "if-none-match",
  "if-modified-since",
];

/** The only headers of a paired runtime's answer passed on. Anything else,
 * its cookies, security policy or redirects included, stays behind. */
const FORWARDED_RESPONSE_HEADERS = [
  "content-type",
  "content-disposition",
  "content-range",
  "accept-ranges",
  "cache-control",
  "etag",
  "last-modified",
  "retry-after",
  "x-accel-buffering",
];

/** Types a browser would run as a page or script on this host's origin. */
const ACTIVE_CONTENT = /html|xml|svg|javascript|ecmascript/i;

/**
 * Rebuilds a paired runtime's answer with only safe headers. It is served
 * on this host's origin, so it must never become a page or script that
 * runs here: a sandboxing policy and no sniffing, and active content is
 * downloaded instead of shown.
 */
function contained(response: Response) {
  const headers = new Headers();
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set("x-content-type-options", "nosniff");
  headers.set("content-security-policy", "sandbox; default-src 'none'");
  if (ACTIVE_CONTENT.test(headers.get("content-type") ?? ""))
    headers.set("content-disposition", "attachment");
  return new Response(response.body, { status: response.status, headers });
}

/**
 * `/api/web/runtimes/:id/api/...`: a request for a paired runtime's bots,
 * forwarded to its web host with this host's token. Event streams pass
 * through as they come. For browsers only: a device pairs with each
 * runtime itself.
 */
export async function forwardPairedRuntime(
  request: Request,
  path: string,
  options: Pick<PairedRuntimeOptions, "runtimes" | "fetcher"> & {
    answerTimeoutMs?: number;
  },
): Promise<Response> {
  if (request.headers.get(APP_HEADER))
    return json({ error: "Pair this device with that runtime directly." }, 403);
  const match = /^\/api\/web\/runtimes\/([^/]{1,256})(\/api\/.*)$/.exec(path);
  if (!match) return json({ error: "Not found." }, 404);
  const id = segment(match[1]!);
  if (id === undefined) return json({ error: "Invalid runtime id." }, 400);
  const rest = match[2]!;
  // Only the runtime's API: never the other host's access management.
  const lower = rest.toLowerCase();
  if (lower.startsWith("/api/auth") || lower.startsWith("/api/web/"))
    return json({ error: "Not found." }, 404);
  const runtime = isRuntimeId(id) ? options.runtimes.get(id) : undefined;
  if (!runtime)
    return json(
      { error: "No runtime is paired by that id.", code: "runtime_not_paired" },
      404,
    );
  const unpaired = () =>
    json(
      {
        error: `${runtime.name} no longer accepts this runtime. Pair it again.`,
        code: "runtime_unpaired",
      },
      401,
    );
  if (!runtime.paired) return unpaired();
  const incoming = new URL(request.url);
  incoming.searchParams.delete("_raphie_backend");
  const target = new URL(rest + incoming.search, runtime.address);
  const headers = new Headers({
    authorization: `Bearer ${runtime.token}`,
    "user-agent": WEB_HOST_AGENT,
  });
  for (const key of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(key);
    if (value) headers.set(key, value);
  }
  // Ends with the browser's request, or when nothing answers in time.
  const abort = new AbortController();
  const cancel = () => abort.abort();
  request.signal.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(
    cancel,
    options.answerTimeoutMs ?? ANSWER_TIMEOUT_MS,
  );
  let response: Response;
  try {
    response = await (options.fetcher ?? fetch)(target.href, {
      method: request.method,
      redirect: "error",
      headers,
      signal: abort.signal,
      ...(request.method !== "GET" && request.method !== "HEAD"
        ? { body: request.body, duplex: "half" }
        : {}),
    } as RequestInit);
  } catch {
    request.signal.removeEventListener("abort", cancel);
    return json(
      { error: `${runtime.name} is not answering. Please retry.` },
      503,
    );
  } finally {
    clearTimeout(timer);
  }
  if (response.status === 401) {
    // Only its sign-in gate refusing the token unpairs it; the runtime's
    // own 401s, such as a provider asking to sign in again, pass through.
    const answer = (await response
      .clone()
      .json()
      .catch(() => null)) as { code?: unknown } | null;
    if (answer?.code === "unauthenticated") {
      options.runtimes.unpaired(id, runtime.token);
      await response.body?.cancel();
      return unpaired();
    }
  }
  // Keep its name current whenever it says what it is called.
  if (rest === "/api/runtime" && response.ok) {
    const info = (await response
      .clone()
      .json()
      .catch(() => null)) as { name?: unknown } | null;
    if (typeof info?.name === "string" && info.name !== runtime.name)
      options.runtimes.rename(id, info.name);
  }
  return contained(response);
}
