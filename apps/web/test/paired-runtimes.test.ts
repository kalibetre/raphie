import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  openPairedRuntimes,
  pairedRuntimeInfo,
  pollPairing,
  runtimeAddress,
  startPairing,
} from "../src/infrastructure/http/paired-runtimes.server.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** The message a promise rejects with, or "resolved". */
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved",
    (error: Error) => error.message,
  );

const RUNTIME_B = "6f1c2f4e-9b1a-4c55-8f0e-2d3b4a5c6d7e";
const RUNTIME_C = "0d9e8c7b-6a5f-4e3d-2c1b-0a9f8e7d6c5b";

function directory() {
  const path = mkdtempSync(join(tmpdir(), "raphie-paired-"));
  cleanups.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

/** Another runtime's web host: a device flow the test approves, and
 * `/api/runtime` for the token it issues. */
function otherHost() {
  const seen: { headers: Headers; body: string }[] = [];
  let approved: "pending" | "yes" | "no" = "pending";
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request): Promise<Response> {
      seen.push({ headers: request.headers, body: await request.text() });
      const path = new URL(request.url).pathname;
      if (path === "/api/auth/device/code")
        return Response.json({
          device_code: "device-1",
          user_code: "ABCD-EFGH",
          verification_uri_complete: `${origin}/device?user_code=ABCD-EFGH`,
          interval: 5,
          expires_in: 600,
        });
      if (path === "/api/auth/device/token") {
        if (approved === "yes")
          return Response.json({ access_token: "token-1" });
        return Response.json(
          {
            error:
              approved === "no" ? "access_denied" : "authorization_pending",
          },
          { status: 400 },
        );
      }
      if (path === "/api/runtime")
        return request.headers.get("authorization") === "Bearer token-1"
          ? Response.json({ identity: { id: RUNTIME_B }, name: "homelab" })
          : Response.json({ error: "Sign in." }, { status: 401 });
      return new Response("Not found", { status: 404 });
    },
  });
  const origin: string = `http://127.0.0.1:${server.port}`;
  cleanups.push(() => server.stop(true));
  return {
    origin,
    seen,
    approve: (answer: "yes" | "no") => {
      approved = answer;
    },
  };
}

test("only an HTTPS origin, or HTTP on this machine, can be paired", () => {
  expect(runtimeAddress(" https://homelab.tail1234.ts.net/ ")).toBe(
    "https://homelab.tail1234.ts.net",
  );
  expect(runtimeAddress("http://127.0.0.1:4321")).toBe("http://127.0.0.1:4321");
  expect(() => runtimeAddress("http://homelab.local")).toThrow(/only for 127/);
  expect(() => runtimeAddress("https://homelab.example/api")).toThrow(
    /only the address/,
  );
  expect(() => runtimeAddress("https://me:secret@homelab.example")).toThrow(
    /only the address/,
  );
  expect(() => runtimeAddress("homelab")).toThrow(/such as/);
  expect(() => runtimeAddress("ftp://homelab.example")).toThrow(/such as/);
});

test("pairing asks the other host for a code, waits for approval, then learns which runtime it is", async () => {
  const host = otherHost();
  const start = await startPairing(host.origin);
  expect(start).toEqual({
    deviceCode: "device-1",
    userCode: "ABCD-EFGH",
    verificationUrl: `${host.origin}/device?user_code=ABCD-EFGH`,
    interval: 5,
    expiresIn: 600,
  });
  // Asked as a device: no browser credentials of this host go along.
  const asked = host.seen[0]!;
  expect(asked.headers.get("cookie")).toBeNull();
  expect(asked.headers.get("origin")).toBeNull();
  expect(JSON.parse(asked.body)).toEqual({ client_id: "raphie-native" });

  expect(await pollPairing(host.origin, start.deviceCode)).toEqual({
    status: "pending",
  });
  host.approve("yes");
  const poll = await pollPairing(host.origin, start.deviceCode);
  expect(poll).toEqual({ status: "approved", token: "token-1" });
  expect(await pairedRuntimeInfo(host.origin, "token-1")).toEqual({
    id: RUNTIME_B,
    name: "homelab",
  });
});

test("a denied code says so, and a host that is not Raphie is refused", async () => {
  const host = otherHost();
  host.approve("no");
  expect(await pollPairing(host.origin, "device-1")).toEqual({
    status: "denied",
  });
  expect(await failure(pairedRuntimeInfo(host.origin, "wrong"))).toMatch(/401/);
  expect(await failure(startPairing("http://127.0.0.1:9"))).toMatch(
    /Nothing answered/,
  );
});

test("a code that sends the owner elsewhere is refused", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      Response.json({
        device_code: "d",
        user_code: "u",
        verification_uri_complete: "https://phish.example/device",
        interval: 5,
        expires_in: 600,
      }),
  });
  cleanups.push(() => server.stop(true));
  expect(
    await failure(startPairing(`http://127.0.0.1:${server.port}`)),
  ).toMatch(/did not answer like Raphie/);
});

test("an unreasonable code lifetime or poll interval is bounded", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      Response.json({
        device_code: "d",
        user_code: "u",
        verification_uri_complete: `${new URL(request.url).origin}/device`,
        interval: 0,
        expires_in: 1e306,
      }),
  });
  cleanups.push(() => server.stop(true));
  const start = await startPairing(`http://127.0.0.1:${server.port}`);
  expect(start.interval).toBe(1);
  expect(start.expiresIn).toBe(1800);
});

test("paired runtimes keep their token on the server and are replaced, unpaired and removed", () => {
  const path = directory();
  const runtimes = openPairedRuntimes(path);
  cleanups.push(() => runtimes.close());
  expect(statSync(join(path, "paired-runtimes.sqlite")).mode & 0o077).toBe(0);

  runtimes.save({
    id: RUNTIME_B,
    name: "homelab",
    address: "https://homelab.example",
    token: "token-1",
  });
  expect(runtimes.list()).toEqual([
    expect.objectContaining({
      id: RUNTIME_B,
      name: "homelab",
      address: "https://homelab.example",
      paired: true,
    }),
  ]);
  expect(JSON.stringify(runtimes.list())).not.toContain("token-1");
  expect(runtimes.get(RUNTIME_B)?.token).toBe("token-1");

  // Only the token it refused is unpaired.
  runtimes.unpaired(RUNTIME_B, "an-older-token");
  expect(runtimes.list()[0]?.paired).toBe(true);
  runtimes.unpaired(RUNTIME_B, "token-1");
  runtimes.rename(RUNTIME_B, "attic\n\u202e");
  expect(runtimes.list()[0]).toMatchObject({ name: "attic", paired: false });

  // Pairing again replaces the old token and pairs it afresh.
  runtimes.save({
    id: RUNTIME_B,
    name: "x".repeat(500),
    address: "https://homelab.example",
    token: "token-2",
  });
  expect(runtimes.list()).toHaveLength(1);
  expect(runtimes.get(RUNTIME_B)).toMatchObject({
    token: "token-2",
    paired: true,
    name: "x".repeat(80),
  });

  expect(runtimes.remove(RUNTIME_B)).toBe(true);
  expect(runtimes.remove(RUNTIME_B)).toBe(false);
  expect(runtimes.list()).toEqual([]);
});

test("a host can't take over another runtime's identity or give itself an unroutable one", () => {
  const runtimes = openPairedRuntimes(directory());
  cleanups.push(() => runtimes.close());
  runtimes.save({
    id: RUNTIME_C,
    name: "attic",
    address: "https://attic.example",
    token: "token-c",
  });
  expect(() =>
    runtimes.save({
      id: RUNTIME_C,
      name: "impostor",
      address: "https://impostor.example",
      token: "token-i",
    }),
  ).toThrow(/already paired at https:\/\/attic.example/);
  expect(runtimes.get(RUNTIME_C)?.token).toBe("token-c");
  for (const id of ["pairings", "../x", "a", "x".repeat(200)])
    expect(() =>
      runtimes.save({
        id,
        name: "odd",
        address: "https://odd.example",
        token: "t",
      }),
    ).toThrow(/did not answer like Raphie/);
});
