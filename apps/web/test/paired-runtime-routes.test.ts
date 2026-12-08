import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RuntimePairingStart } from "@raphie/contracts";

import { startWebServer } from "../src/bootstrap/http-server.ts";
import { openAuthService } from "../src/infrastructure/auth/auth-service.ts";
import {
  APP_HEADER,
  createGateway,
  WEB_HOST_AGENT,
} from "../src/infrastructure/auth/gateway.ts";
import {
  forwardPairedRuntime,
  handlePairedRuntimes,
} from "../src/infrastructure/http/paired-runtime-routes.server.ts";
import {
  openPairedRuntimes,
  providePairedRuntimes,
} from "../src/infrastructure/http/paired-runtimes.server.ts";
import { proxyRuntime } from "../src/infrastructure/http/runtime-proxy.server.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const HERE = "http://127.0.0.1:4320";
const RUNTIME_A = "a0a0a0a0-0000-4000-8000-000000000001";
const RUNTIME_B = "b0b0b0b0-0000-4000-8000-000000000002";

/** The other runtime's web host: pairing, its API for the token it issued,
 * and a live event stream. */
function otherHost() {
  const asked: { path: string; headers: Headers; body: string }[] = [];
  let approved = false;
  let token = "token-1";
  let name = "homelab";
  let streamCancelled = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request): Promise<Response> {
      const url = new URL(request.url);
      asked.push({
        path: url.pathname + url.search,
        headers: request.headers,
        body: await request.text(),
      });
      if (url.pathname === "/api/auth/device/code")
        return Response.json({
          device_code: "device-1",
          user_code: "ABCD-EFGH",
          verification_uri_complete: `${origin}/device?user_code=ABCD-EFGH`,
          interval: 5,
          expires_in: 600,
        });
      if (url.pathname === "/api/auth/device/token")
        return approved
          ? Response.json({ access_token: "token-1" })
          : Response.json({ error: "authorization_pending" }, { status: 400 });
      // As its sign-in gate refuses a token it no longer accepts.
      if (request.headers.get("authorization") !== `Bearer ${token}`)
        return Response.json(
          { error: "Sign in to continue.", code: "unauthenticated" },
          { status: 401 },
        );
      if (url.pathname === "/api/runtime")
        return Response.json({ identity: { id: RUNTIME_B }, name });
      if (url.pathname === "/api/bots")
        return Response.json(
          { items: [{ id: "bot-b", name: "Gardener" }] },
          {
            headers: {
              "set-cookie": "theirs=1",
              "content-security-policy": "default-src *",
              "access-control-allow-origin": "*",
              refresh: "0; url=https://evil.example",
              etag: '"v1"',
            },
          },
        );
      if (url.pathname === "/api/echo")
        return Response.json({ body: asked.at(-1)!.body });
      if (url.pathname === "/api/page")
        return new Response("<script>steal()</script>", {
          headers: { "content-type": "text/html" },
        });
      if (url.pathname === "/api/settings/test")
        // The runtime's own 401: a provider subscription wants signing in.
        return Response.json(
          {
            error: "Sign in to this subscription again.",
            code: "invalid_request",
          },
          { status: 401 },
        );
      if (url.pathname === "/api/slow") return new Promise(() => {});
      if (url.pathname === "/api/events")
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("data: hello\n\n"));
            },
            cancel() {
              streamCancelled = true;
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      return Response.json({ error: "Not found." }, { status: 404 });
    },
  });
  const origin: string = `http://127.0.0.1:${server.port}`;
  cleanups.push(() => server.stop(true));
  return {
    origin,
    asked,
    approve: () => {
      approved = true;
    },
    disconnect: () => {
      token = "revoked";
    },
    rename: (next: string) => {
      name = next;
    },
    streamCancelled: () => streamCancelled,
  };
}

function store() {
  const path = mkdtempSync(join(tmpdir(), "raphie-paired-routes-"));
  const runtimes = openPairedRuntimes(path);
  cleanups.push(() => {
    runtimes.close();
    rmSync(path, { recursive: true, force: true });
  });
  return runtimes;
}

function routes(
  options: {
    localRuntime?: string;
    fetcher?: typeof fetch;
    now?: () => number;
  } = {},
) {
  const runtimes = store();
  const settings = {
    runtimes,
    origins: [HERE, "https://second.example"],
    localRuntime: async () => options.localRuntime ?? RUNTIME_A,
    pending: new Map(),
    ...(options.fetcher ? { fetcher: options.fetcher } : {}),
    ...(options.now ? { now: options.now } : {}),
  };
  const call = (path: string, init: RequestInit = {}) =>
    handlePairedRuntimes(new Request(`${HERE}${path}`, init), path, settings);
  const post = (path: string, body?: unknown) =>
    call(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const start = async (address: string) =>
    (await (
      await post("/api/web/paired-runtimes/pairings", { address })
    ).json()) as RuntimePairingStart;
  const poll = (pairing: string) =>
    post(`/api/web/paired-runtimes/pairings/${pairing}`);
  return { runtimes, call, post, start, poll, settings };
}

async function paired(host: ReturnType<typeof otherHost>) {
  const r = routes();
  const { pairing } = await r.start(host.origin);
  host.approve();
  await r.poll(pairing);
  return r;
}

function forward(
  runtimes: ReturnType<typeof store>,
  rest: string,
  init: RequestInit = {},
  options: { answerTimeoutMs?: number; fetcher?: typeof fetch } = {},
) {
  const url = new URL(`/api/web/runtimes/${RUNTIME_B}${rest}`, HERE);
  return forwardPairedRuntime(new Request(url, init), url.pathname, {
    runtimes,
    ...options,
  });
}

test("a signed-in browser pairs another runtime; the code is approved there and the token stays here", async () => {
  const host = otherHost();
  const { runtimes, call, start, poll } = routes();
  const pairing = await start(`${host.origin}/`);
  expect(pairing).toMatchObject({
    userCode: "ABCD-EFGH",
    verificationUrl: `${host.origin}/device?user_code=ABCD-EFGH`,
  });
  // The browser never holds the device code.
  expect(JSON.stringify(pairing)).not.toContain("device-1");

  expect(await (await poll(pairing.pairing)).json()).toEqual({
    status: "pending",
  });
  host.approve();
  const done = (await (await poll(pairing.pairing)).json()) as {
    status: string;
    runtime: Record<string, unknown>;
  };
  expect(done.status).toBe("paired");
  expect(done.runtime).toMatchObject({
    id: RUNTIME_B,
    name: "homelab",
    address: host.origin,
    paired: true,
  });
  // A finished pairing can't be finished twice.
  expect(await (await poll(pairing.pairing)).json()).toEqual({
    status: "expired",
  });

  const list = await (await call("/api/web/paired-runtimes")).json();
  expect(list).toEqual({ items: [expect.objectContaining({ id: RUNTIME_B })] });
  expect(JSON.stringify(list)).not.toContain("token-1");
  expect(runtimes.get(RUNTIME_B)?.token).toBe("token-1");
});

test("a device can't pair runtimes, and neither this host nor its own runtime can be paired", async () => {
  const host = otherHost();
  const { call, post } = routes();
  const device = await call("/api/web/paired-runtimes", {
    headers: { [APP_HEADER]: "desktop" },
  });
  expect(device.status).toBe(403);
  // Any of this host's addresses, not only the one in use.
  for (const address of [HERE, "https://second.example"])
    expect(
      (await post("/api/web/paired-runtimes/pairings", { address })).status,
    ).toBe(400);
  expect(
    (
      await post("/api/web/paired-runtimes/pairings", {
        address: "http://homelab.local",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await call("/api/web/paired-runtimes/pairings", {
        method: "POST",
        body: "{",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await call("/api/web/paired-runtimes/pairings", {
        method: "POST",
        body: "x".repeat(20_000),
      })
    ).status,
  ).toBe(413);

  // Its own runtime, reached at another address: the token it was issued
  // is dropped, and the owner is told to disconnect it there.
  const own = routes({ localRuntime: RUNTIME_B });
  const { pairing } = await own.start(host.origin);
  host.approve();
  const refused = await own.poll(pairing);
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as { error: string }).error).toMatch(
    /^That address is this runtime\. Disconnect “Raphie web host”/,
  );
  expect(own.runtimes.list()).toEqual([]);
});

test("polls wait their turn, slow down, expire, and pairings in progress are bounded", async () => {
  const host = otherHost();
  let clock = 1_000;
  let answer: string = "slow_down";
  const fetcher = (async (input: string, init?: RequestInit) =>
    new URL(input).pathname === "/api/auth/device/token"
      ? Response.json({ error: answer }, { status: 400 })
      : fetch(input, init)) as typeof fetch;
  const { start, poll, settings } = routes({ fetcher, now: () => clock });

  const first = await start(host.origin);
  // Two polls at once ask the other host once.
  const [one, two] = await Promise.all([
    poll(first.pairing),
    poll(first.pairing),
  ]);
  expect(await one.json()).toEqual({ status: "slow_down" });
  expect(await two.json()).toEqual({ status: "pending" });
  answer = "expired_token";
  expect(await (await poll(first.pairing)).json()).toEqual({
    status: "expired",
  });
  expect(settings.pending.size).toBe(0);

  // A pairing left alone is swept once its code has expired.
  const second = await start(host.origin);
  expect(settings.pending.size).toBe(1);
  clock += 600_000;
  expect(await (await poll(second.pairing)).json()).toEqual({
    status: "expired",
  });
  expect(settings.pending.size).toBe(0);

  for (let index = 0; index < 16; index++) await start(host.origin);
  const refused = await handlePairedRuntimes(
    new Request(`${HERE}/api/web/paired-runtimes/pairings`, {
      method: "POST",
      body: JSON.stringify({ address: host.origin }),
    }),
    "/api/web/paired-runtimes/pairings",
    settings,
  );
  expect(refused.status).toBe(429);
});

test("a paired runtime's API is forwarded with the token, without either side's cookies or security headers", async () => {
  const host = otherHost();
  const { runtimes } = await paired(host);
  const response = await forward(
    runtimes,
    "/api/bots?_raphie_backend=x&limit=5",
    {
      headers: {
        cookie: "ours=1",
        accept: "application/json",
        range: "bytes=0-9",
        "if-none-match": '"v0"',
      },
    },
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    items: [{ id: "bot-b", name: "Gardener" }],
  });
  // Only safe headers come back, under this host's own sandboxing policy.
  expect(response.headers.get("set-cookie")).toBeNull();
  expect(response.headers.get("refresh")).toBeNull();
  expect(response.headers.get("access-control-allow-origin")).toBeNull();
  expect(response.headers.get("content-security-policy")).toBe(
    "sandbox; default-src 'none'",
  );
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("etag")).toBe('"v1"');
  const sent = host.asked.at(-1)!;
  expect(sent.path).toBe("/api/bots?limit=5");
  expect(sent.headers.get("authorization")).toBe("Bearer token-1");
  expect(sent.headers.get("user-agent")).toBe(WEB_HOST_AGENT);
  expect(sent.headers.get("cookie")).toBeNull();
  expect(sent.headers.get("range")).toBe("bytes=0-9");
  expect(sent.headers.get("if-none-match")).toBe('"v0"');

  // A request body goes along.
  const echoed = await forward(runtimes, "/api/echo", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "hi" }),
  });
  expect(await echoed.json()).toEqual({ body: '{"text":"hi"}' });

  // A page it serves can't run here: it downloads instead.
  const page = await forward(runtimes, "/api/page");
  expect(page.headers.get("content-disposition")).toBe("attachment");
  expect(page.headers.get("content-security-policy")).toBe(
    "sandbox; default-src 'none'",
  );
});

test("an event stream passes through and closing it here closes it there", async () => {
  const host = otherHost();
  const { runtimes } = await paired(host);
  const browser = new AbortController();
  const stream = await forward(runtimes, "/api/events", {
    signal: browser.signal,
  });
  expect(stream.headers.get("content-type")).toBe("text/event-stream");
  const reader = stream.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe(
    "data: hello\n\n",
  );
  browser.abort();
  await reader.cancel().catch(() => {});
  for (let tries = 0; tries < 50 && !host.streamCancelled(); tries++)
    await Bun.sleep(10);
  expect(host.streamCancelled()).toBe(true);
});

test("a device, the other host's access routes and malformed ids are refused", async () => {
  const host = otherHost();
  const { runtimes, call } = await paired(host);
  for (const app of ["desktop", "web-host"])
    expect(
      (await forward(runtimes, "/api/bots", { headers: { [APP_HEADER]: app } }))
        .status,
    ).toBe(403);
  for (const rest of [
    "/api/auth/authorized-devices",
    "/api/AUTH/authorized-devices",
    "/api/web/connection",
  ])
    expect((await forward(runtimes, rest)).status).toBe(404);
  const malformed = "/api/web/runtimes/%zz/api/bots";
  expect(
    (
      await forwardPairedRuntime(
        new Request(`${HERE}${malformed}`),
        malformed,
        {
          runtimes,
        },
      )
    ).status,
  ).toBe(400);
  expect(
    (await call("/api/web/paired-runtimes/%zz", { method: "DELETE" })).status,
  ).toBe(400);
});

test("a rename there shows here, its own 401s pass through, and disconnecting this host asks to pair again", async () => {
  const host = otherHost();
  const { runtimes } = await paired(host);
  host.rename("attic");
  await (await forward(runtimes, "/api/runtime")).json();
  expect(runtimes.list()[0]?.name).toBe("attic");

  const provider = await forward(runtimes, "/api/settings/test", {
    method: "POST",
  });
  expect(provider.status).toBe(401);
  expect(await provider.json()).toMatchObject({
    error: "Sign in to this subscription again.",
  });
  expect(runtimes.list()[0]?.paired).toBe(true);

  host.disconnect();
  const refused = await forward(runtimes, "/api/bots");
  expect(refused.status).toBe(401);
  expect(await refused.json()).toMatchObject({ code: "runtime_unpaired" });
  expect(runtimes.list()[0]?.paired).toBe(false);
  // Not asked again until it is paired again.
  const before = host.asked.length;
  expect((await forward(runtimes, "/api/bots")).status).toBe(401);
  expect(host.asked.length).toBe(before);
});

test("an unknown, unreachable or silent runtime says so, and forgetting one removes it", async () => {
  const host = otherHost();
  const { runtimes, call } = await paired(host);
  const unknownPath =
    "/api/web/runtimes/c0c0c0c0-0000-4000-8000-000000000003/api/bots";
  const unknown = await forwardPairedRuntime(
    new Request(`${HERE}${unknownPath}`),
    unknownPath,
    { runtimes },
  );
  expect(unknown.status).toBe(404);
  expect(await unknown.json()).toMatchObject({ code: "runtime_not_paired" });

  const down = await forward(
    runtimes,
    "/api/bots",
    {},
    {
      fetcher: (() =>
        Promise.reject(new Error("refused"))) as unknown as typeof fetch,
    },
  );
  expect(down.status).toBe(503);
  expect(await down.json()).toEqual({
    error: "homelab is not answering. Please retry.",
  });

  const silent = await forward(
    runtimes,
    "/api/slow",
    {},
    { answerTimeoutMs: 50 },
  );
  expect(silent.status).toBe(503);

  expect(
    (await call(`/api/web/paired-runtimes/${RUNTIME_B}`, { method: "DELETE" }))
      .status,
  ).toBe(204);
  expect(runtimes.list()).toEqual([]);
  expect(
    (await call(`/api/web/paired-runtimes/${RUNTIME_B}`, { method: "DELETE" }))
      .status,
  ).toBe(404);
});

test("through the real web host, a browser reaches a paired runtime and a device does not", async () => {
  const other = otherHost();
  const { runtimes } = await paired(other);
  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(),
  });
  const port = probe.port!;
  await probe.stop(true);
  const host = `http://127.0.0.1:${port}`;
  const directory = mkdtempSync(join(tmpdir(), "raphie-paired-host-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const admin = await openAuthService({
    directory,
    origins: [host],
    role: "admin",
  });
  const service = await openAuthService({
    directory,
    origins: [host],
    role: "server",
  });
  cleanups.push(() => {
    admin.close();
    service.close();
  });
  await admin.setup("admin@example.test", "a long test password");
  const previous = {
    origin: process.env.RAPHIE_WEB_ORIGIN,
    port: process.env.RAPHIE_WEB_PORT,
  };
  process.env.RAPHIE_WEB_ORIGIN = host;
  process.env.RAPHIE_WEB_PORT = String(port);
  providePairedRuntimes(runtimes);
  cleanups.push(() => {
    providePairedRuntimes(undefined);
    for (const [key, value] of [
      ["RAPHIE_WEB_ORIGIN", previous.origin],
      ["RAPHIE_WEB_PORT", previous.port],
    ] as const)
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });
  const web = startWebServer({
    gateway: createGateway({ service, origins: [host] }),
    clientDirectory: directory,
    port,
    fetch: proxyRuntime,
  });
  cleanups.push(() => web.stop(true));
  const post = (
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) =>
    fetch(host + path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const login = await post(
    "/api/auth/sign-in/email",
    { email: "admin@example.test", password: "a long test password" },
    { origin: host },
  );
  const cookie = login.headers.getSetCookie()[0]!.split(";")[0]!;
  const bots = `${host}/api/web/runtimes/${RUNTIME_B}/api/bots`;

  const browser = await fetch(bots, { headers: { cookie } });
  expect(browser.status).toBe(200);
  expect(await browser.json()).toEqual({
    items: [{ id: "bot-b", name: "Gardener" }],
  });
  expect(
    (await fetch(`${host}/api/web/paired-runtimes`, { headers: { cookie } }))
      .status,
  ).toBe(200);

  // A desktop app signed in to this host.
  const issued = (await (
    await post("/api/auth/device/code", { client_id: "raphie-native" })
  ).json()) as { user_code: string; device_code: string };
  await fetch(
    `${host}/api/auth/device?user_code=${encodeURIComponent(issued.user_code)}`,
    { headers: { cookie } },
  );
  await post(
    "/api/auth/device/approve",
    { userCode: issued.user_code },
    { origin: host, cookie },
  );
  const { access_token: token } = (await (
    await post("/api/auth/device/token", {
      client_id: "raphie-native",
      device_code: issued.device_code,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    })
  ).json()) as { access_token: string };
  const authorization = `Bearer ${token}`;
  expect((await fetch(bots, { headers: { authorization } })).status).toBe(403);
  expect(
    (
      await fetch(`${host}/api/web/paired-runtimes`, {
        headers: { authorization },
      })
    ).status,
  ).toBe(403);
  // And it can't claim to be a browser.
  expect(
    (await fetch(bots, { headers: { authorization, [APP_HEADER]: "" } }))
      .status,
  ).toBe(403);
});
