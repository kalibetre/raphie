import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { WEB_HOST_AGENT } from "../auth/gateway";

/**
 * Other runtimes this web host is paired with. The host signs in to each
 * one's web host as a device, the way the desktop app does, and keeps the
 * token here, never in the browser. Requests for a paired runtime's bots
 * are forwarded with it (see `paired-runtime-routes.server.ts`).
 */
export type PairedRuntime = {
  /** The paired runtime's identity, as its `/api/runtime` reports it. */
  id: string;
  /** What the runtime calls itself; refreshed whenever it answers. */
  name: string;
  /** Its web host's origin, such as `https://homelab.tailnet.ts.net`. */
  address: string;
  /** False once the runtime refused the token: pair again to reach it. */
  paired: boolean;
  pairedAt: number;
};

type StoredRuntime = PairedRuntime & { token: string };

/** The one client id every Raphie device signs in with. */
const CLIENT_ID = "raphie-native";

const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

/** Long enough for a slow tailnet, short enough to fail a pairing visibly. */
const PAIRING_TIMEOUT_MS = 10_000;

/** Bounds on what the other host says about its code. */
const MAX_INTERVAL_SECONDS = 60;
const MAX_EXPIRY_SECONDS = 30 * 60;

const NAME_LIMIT = 80;

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];

/**
 * A runtime identity this host will keep and route by: letters, digits and
 * dashes, as the UUIDs runtimes give themselves are. Anything else would
 * be unsafe in a path or unreachable through the routes.
 */
export function isRuntimeId(value: string) {
  return /^[A-Za-z0-9-]{8,128}$/.test(value) && value !== "pairings";
}

/**
 * A paired runtime's address: its web host's `scheme://host[:port]`. Plain
 * HTTP only on this machine, since a bearer token must not cross a network
 * unencrypted (the desktop app's rule, in `origin.rs`).
 */
export function runtimeAddress(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error(
      "Enter an address such as https://raphie.your-tailnet.ts.net.",
    );
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["", "/"].includes(url.pathname)
  )
    throw new Error(
      "Enter only the address, without a path, query or user name.",
    );
  if (url.protocol === "http:" && !LOOPBACK.includes(url.hostname))
    throw new Error(
      "Use https://, or http:// only for 127.0.0.1 or localhost.",
    );
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error(
      "Enter an address such as https://raphie.your-tailnet.ts.net.",
    );
  return url.origin;
}

/** A name fit to show: one line, bounded. */
function cleanName(name: string, fallback: string) {
  const clean = name
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .trim()
    .slice(0, NAME_LIMIT);
  return clean || fallback;
}

export function openPairedRuntimes(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, "paired-runtimes.sqlite");
  const database = new Database(path, { create: true });
  // Tokens grant the paired runtime's bots: readable by the owner alone.
  chmodSync(path, 0o600);
  database.run(`create table if not exists paired_runtime (
    id text primary key,
    name text not null,
    address text not null unique,
    token text not null,
    paired integer not null default 1,
    paired_at integer not null
  )`);

  type Row = {
    id: string;
    name: string;
    address: string;
    token: string;
    paired: number;
    paired_at: number;
  };

  const view = (row: Row): StoredRuntime => ({
    id: row.id,
    name: row.name,
    address: row.address,
    token: row.token,
    paired: row.paired === 1,
    pairedAt: row.paired_at,
  });
  const visible = ({
    token: _token,
    ...runtime
  }: StoredRuntime): PairedRuntime => runtime;
  return {
    /** Every paired runtime, without its token. */
    list(): PairedRuntime[] {
      return database
        .query<Row, []>("select * from paired_runtime order by paired_at")
        .all()
        .map((row) => visible(view(row)));
    },
    /** One paired runtime with its token, for forwarding. */
    get(id: string): StoredRuntime | undefined {
      const row = database
        .query<Row, [string]>("select * from paired_runtime where id = ?")
        .get(id);
      return row ? view(row) : undefined;
    },
    /**
     * Keeps a fresh pairing. Pairing the same runtime again at its address,
     * or another runtime at the same address, replaces the old one. A
     * runtime already paired at another address is refused: one host must
     * not take over another's identity.
     */
    save(runtime: Omit<StoredRuntime, "paired" | "pairedAt">): PairedRuntime {
      if (!isRuntimeId(runtime.id))
        throw new Error(`${runtime.address} did not answer like Raphie.`);
      const name = cleanName(runtime.name, new URL(runtime.address).hostname);
      const pairedAt = Date.now();
      database.transaction(() => {
        const existing = database
          .query<Pick<Row, "address">, [string]>(
            "select address from paired_runtime where id = ?",
          )
          .get(runtime.id);
        if (existing && existing.address !== runtime.address)
          throw new Error(
            `That runtime is already paired at ${existing.address}. Forget it there first.`,
          );
        database.run("delete from paired_runtime where id = ? or address = ?", [
          runtime.id,
          runtime.address,
        ]);
        database.run(
          "insert into paired_runtime (id, name, address, token, paired, paired_at) values (?, ?, ?, ?, 1, ?)",
          [runtime.id, name, runtime.address, runtime.token, pairedAt],
        );
      })();
      return {
        id: runtime.id,
        name,
        address: runtime.address,
        paired: true,
        pairedAt,
      };
    },
    /** The runtime answered with a new name. */
    rename(id: string, name: string) {
      const row = database
        .query<Pick<Row, "address">, [string]>(
          "select address from paired_runtime where id = ?",
        )
        .get(id);
      if (!row) return;
      database.run("update paired_runtime set name = ? where id = ?", [
        cleanName(name, new URL(row.address).hostname),
        id,
      ]);
    },
    /**
     * The runtime refused this token, as after it disconnected this host.
     * Only that token: a request still answering for a token replaced by a
     * fresh pairing must not unpair the new one.
     */
    unpaired(id: string, token: string) {
      database.run(
        "update paired_runtime set paired = 0 where id = ? and token = ?",
        [id, token],
      );
    },
    /** Forgets the runtime and its token. The other runtime keeps listing
     * this host as a device until it is disconnected there. */
    remove(id: string): boolean {
      return (
        database.run("delete from paired_runtime where id = ?", [id]).changes >
        0
      );
    },
    close() {
      database.close();
    },
  };
}

export type PairedRuntimes = ReturnType<typeof openPairedRuntimes>;

/** A device code from the other web host, and how to approve it there. */
export type PairingStart = {
  deviceCode: string;
  userCode: string;
  /** The other host's approval page with the code filled in. */
  verificationUrl: string;
  /** Seconds between polls. */
  interval: number;
  /** Seconds until the code expires. */
  expiresIn: number;
};

export type PairingPoll =
  | { status: "pending" | "slow_down" | "denied" | "expired" }
  | { status: "approved"; token: string };

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

async function post(
  fetcher: Fetch,
  address: string,
  path: string,
  body: object,
) {
  return fetcher(`${address}${path}`, {
    method: "POST",
    redirect: "error",
    // No browser headers: the other host admits devices only without them.
    headers: {
      "content-type": "application/json",
      "user-agent": WEB_HOST_AGENT,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(PAIRING_TIMEOUT_MS),
  });
}

const bounded = (value: number, max: number) =>
  Math.min(Math.max(Math.round(value), 1), max);

/** Asks the other web host for a device code, as the desktop app does. */
export async function startPairing(
  address: string,
  fetcher: Fetch = fetch,
): Promise<PairingStart> {
  let response: Response;
  try {
    response = await post(fetcher, address, "/api/auth/device/code", {
      client_id: CLIENT_ID,
    });
  } catch {
    throw new Error(`Nothing answered at ${address}.`);
  }
  if (response.status === 503)
    throw new Error(
      `Raphie at ${address} is locked: create its administrator first.`,
    );
  if (!response.ok)
    throw new Error(
      `Raphie at ${address} refused to pair (${response.status}).`,
    );
  const code = (await response.json().catch(() => null)) as {
    device_code?: unknown;
    user_code?: unknown;
    verification_uri_complete?: unknown;
    interval?: unknown;
    expires_in?: unknown;
  } | null;
  if (
    typeof code?.device_code !== "string" ||
    typeof code.user_code !== "string" ||
    typeof code.verification_uri_complete !== "string" ||
    typeof code.interval !== "number" ||
    typeof code.expires_in !== "number" ||
    !Number.isFinite(code.interval) ||
    !Number.isFinite(code.expires_in)
  )
    throw new Error(`${address} did not answer like Raphie.`);
  // Only ever send the owner to the host being paired.
  const verification = new URL(code.verification_uri_complete, address);
  if (verification.origin !== address)
    throw new Error(`${address} did not answer like Raphie.`);
  return {
    deviceCode: code.device_code,
    userCode: code.user_code.slice(0, 32),
    verificationUrl: verification.href,
    interval: bounded(code.interval, MAX_INTERVAL_SECONDS),
    expiresIn: bounded(code.expires_in, MAX_EXPIRY_SECONDS),
  };
}

/** Asks once whether the owner has approved the code on the other host. */
export async function pollPairing(
  address: string,
  deviceCode: string,
  fetcher: Fetch = fetch,
): Promise<PairingPoll> {
  let response: Response;
  try {
    response = await post(fetcher, address, "/api/auth/device/token", {
      client_id: CLIENT_ID,
      device_code: deviceCode,
      grant_type: DEVICE_GRANT,
    });
  } catch {
    throw new Error(`Nothing answered at ${address}.`);
  }
  // OAuth says "not yet" with a 400 and an error code.
  const answer = (await response.json().catch(() => null)) as {
    access_token?: unknown;
    error?: unknown;
  } | null;
  if (response.ok && typeof answer?.access_token === "string")
    return { status: "approved", token: answer.access_token };
  switch (answer?.error) {
    case "authorization_pending":
      return { status: "pending" };
    case "slow_down":
      return { status: "slow_down" };
    case "access_denied":
      return { status: "denied" };
    case "expired_token":
      return { status: "expired" };
    default:
      throw new Error(
        `Raphie at ${address} refused to pair (${response.status}).`,
      );
  }
}

/** What the paired runtime says about itself, asked with its token. */
export async function pairedRuntimeInfo(
  address: string,
  token: string,
  fetcher: Fetch = fetch,
): Promise<{ id: string; name: string }> {
  const response = await fetcher(`${address}/api/runtime`, {
    redirect: "error",
    headers: {
      authorization: `Bearer ${token}`,
      "user-agent": WEB_HOST_AGENT,
    },
    signal: AbortSignal.timeout(PAIRING_TIMEOUT_MS),
  });
  if (!response.ok)
    throw new Error(
      `Raphie at ${address} did not answer (${response.status}).`,
    );
  const info = (await response.json().catch(() => null)) as {
    identity?: { id?: unknown };
    name?: unknown;
  } | null;
  const id = info?.identity?.id;
  if (typeof id !== "string" || !isRuntimeId(id))
    throw new Error(`${address} did not answer like Raphie.`);
  return {
    id,
    name: cleanName(
      typeof info?.name === "string" ? info.name : "",
      new URL(address).hostname,
    ),
  };
}

const REGISTRY = Symbol.for("raphie.paired-runtimes");

/**
 * Makes the host's paired runtimes reachable from its routes. The server
 * entry and the development gateway open the store once, beside the
 * authentication store; the application bundle has its own copy of this
 * module, so the store is kept on `globalThis` rather than in a module
 * variable.
 */
export function providePairedRuntimes(runtimes: PairedRuntimes | undefined) {
  (globalThis as Record<symbol, unknown>)[REGISTRY] = runtimes;
}

export function pairedRuntimes(): PairedRuntimes {
  const runtimes = (globalThis as Record<symbol, unknown>)[REGISTRY] as
    PairedRuntimes | undefined;
  if (!runtimes) throw new Error("Paired runtimes are unavailable.");
  return runtimes;
}
