import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { handlePairedRuntimes } from "../src/infrastructure/http/paired-runtime-routes.server.ts";
import { openPairedRuntimes } from "../src/infrastructure/http/paired-runtimes.server.ts";

const cleanups: (() => unknown)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const LOCAL = "http://127.0.0.1:4316";
const HOMELAB = "https://homelab.example.test";
const HOMELAB_ID = "b0b0b0b0-0000-4000-8000-000000000002";

function setup(options: { localRefuses?: boolean } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "raphie-link-setup-"));
  const runtimes = openPairedRuntimes(directory);
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  cleanups.push(() => runtimes.close());
  runtimes.save({
    id: HOMELAB_ID,
    name: "homelab",
    address: HOMELAB,
    token: "device-token",
  });
  const asked: {
    method: string;
    url: string;
    auth: string | null;
    body: unknown;
  }[] = [];
  const links: { id: string; runtime: { id: string } }[] = [];
  const fetcher = async (input: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    const method = init.method ?? "GET";
    asked.push({
      method,
      url: input,
      auth: headers.get("authorization"),
      body,
    });
    if (input === `${LOCAL}/api/runtime`)
      return Response.json({
        identity: { id: "local-runtime-id" },
        name: "laptop",
      });
    if (input === `${HOMELAB}/api/runtime/handoff-links/grants`)
      return Response.json({
        grant: {
          id: "grant-1",
          runtime: body.runtime,
          createdAt: 1,
          usedAt: null,
        },
        token: "rhl_grant-1.secret",
      });
    if (input === `${LOCAL}/api/runtime/handoff-links` && method === "POST") {
      if (options.localRefuses)
        return Response.json(
          { error: "homelab can't be reached." },
          { status: 400 },
        );
      links.push({ id: "grant-1", runtime: { id: HOMELAB_ID } });
      return Response.json({
        id: "grant-1",
        runtime: { id: HOMELAB_ID, name: "homelab" },
      });
    }
    if (input === `${LOCAL}/api/runtime/handoff-links`)
      return Response.json({ links, grants: [] });
    return Response.json({ ok: true });
  };
  const handle = (method: string, path: string) =>
    handlePairedRuntimes(
      new Request(`http://127.0.0.1:4320${path}`, { method }),
      path,
      {
        runtimes,
        origins: ["http://127.0.0.1:4320"],
        localRuntime: async () => "local-runtime-id",
        localBase: () => LOCAL,
        fetcher,
      },
    );
  return { asked, handle };
}

test("turning a link on asks the paired runtime for a grant and gives its token to this runtime", async () => {
  const { asked, handle } = setup();
  const response = await handle(
    "POST",
    `/api/web/paired-runtimes/${HOMELAB_ID}/handoff-link`,
  );
  expect(response.status).toBe(200);
  const grant = asked.find((call) => call.url.endsWith("/grants"))!;
  // The paired runtime grants it to this runtime, by its own name and id.
  expect(grant.auth).toBe("Bearer device-token");
  expect(grant.body).toEqual({
    runtime: { id: "local-runtime-id", name: "laptop" },
  });
  // This runtime uses it at the address this host pairs through.
  const use = asked.find(
    (call) =>
      call.method === "POST" &&
      call.url === `${LOCAL}/api/runtime/handoff-links`,
  )!;
  expect(use.body).toEqual({ address: HOMELAB, token: "rhl_grant-1.secret" });
  expect(use.auth).toBeNull();
  // The token never reaches the browser.
  expect(JSON.stringify(await response.json())).not.toContain("rhl_");

  // Turned off, this runtime drops the link to that runtime.
  expect(
    (
      await handle(
        "DELETE",
        `/api/web/paired-runtimes/${HOMELAB_ID}/handoff-link`,
      )
    ).status,
  ).toBe(204);
  expect(asked.at(-1)).toMatchObject({
    method: "DELETE",
    url: `${LOCAL}/api/runtime/handoff-links/grant-1`,
  });
});

test("a grant this runtime can't use is withdrawn again", async () => {
  const { asked, handle } = setup({ localRefuses: true });
  const response = await handle(
    "POST",
    `/api/web/paired-runtimes/${HOMELAB_ID}/handoff-link`,
  );
  expect(response.status).toBe(502);
  expect(asked.at(-1)).toMatchObject({
    method: "DELETE",
    url: `${HOMELAB}/api/runtime/handoff-links/grants/grant-1`,
    auth: "Bearer device-token",
  });
});
