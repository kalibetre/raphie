import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type AuthService,
  openAuthService,
} from "../src/infrastructure/auth/auth-service.ts";
import { createGateway } from "../src/infrastructure/auth/gateway.ts";
import { proxyRuntime } from "../src/infrastructure/http/runtime-proxy.server.ts";

const opened: AuthService[] = [];
const directories: string[] = [];

afterEach(async () => {
  for (const service of opened.splice(0)) service.close();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const publicOrigin = "https://raphie.example.test";

async function gateway(configured = true) {
  const directory = await mkdtemp(join(tmpdir(), "raphie-link-gateway-"));
  directories.push(directory);
  const service = await openAuthService({
    directory,
    origins: [publicOrigin],
    role: "admin",
  });
  opened.push(service);
  if (configured)
    await service.setup("admin@example.test", "a long test password");
  return createGateway({ service, origins: [publicOrigin], localPort: 4320 });
}

const link = {
  authorization: "Bearer rhl_aaaaaaaa-0000.secretsecretsecretsecret",
  "x-raphie-client": "web",
};

test("a handoff link's token reaches the handoff-link routes and nothing else", async () => {
  const check = await gateway();
  const at = (path: string, init: RequestInit = {}) =>
    check.check(new Request(`https://raphie.example.test${path}`, init));
  // Through to the runtime, which checks the token itself.
  expect(
    await at("/api/handoff-link/v1/bots", { headers: link }),
  ).not.toBeInstanceOf(Response);
  expect(
    await at("/api/handoff-link/v1/bots/b/handoffs", {
      method: "POST",
      headers: link,
    }),
  ).not.toBeInstanceOf(Response);
  // Everywhere else it is no device's session.
  for (const path of [
    "/api/runtime",
    "/api/bots",
    "/api/runtime/handoff-links",
    "/api/web/paired-runtimes",
  ])
    expect(((await at(path, { headers: link })) as Response).status).toBe(401);
  // A browser's request to the link routes carries no link, and the answer
  // says so in the code a sending runtime treats as a refused link.
  const none = (await at("/api/handoff-link/v1/bots", {
    headers: { cookie: "a=b" },
  })) as Response;
  expect(none.status).toBe(401);
  expect(((await none.json()) as { code?: string }).code).toBe(
    "link_unrecognized",
  );
});

test("a locked web host turns handoff links away", async () => {
  const check = await gateway(false);
  const response = await check.check(
    new Request("https://raphie.example.test/api/handoff-link/v1/bots", {
      headers: link,
    }),
  );
  expect(response).toBeInstanceOf(Response);
});

test("the proxy passes a link token to the runtime on the link routes only", async () => {
  const seen: (string | null)[] = [];
  const backend = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      seen.push(request.headers.get("authorization"));
      return Response.json({ ok: true });
    },
  });
  const previous = process.env.RAPHIE_RUNTIME_URL;
  process.env.RAPHIE_RUNTIME_URL = `http://127.0.0.1:${backend.port}`;
  try {
    await proxyRuntime(
      new Request("http://127.0.0.1:4320/api/handoff-link/v1/bots", {
        headers: link,
      }),
    );
    await proxyRuntime(
      new Request("http://127.0.0.1:4320/api/runtime", { headers: link }),
    );
    expect(seen).toEqual([link.authorization, null]);
  } finally {
    if (previous === undefined) delete process.env.RAPHIE_RUNTIME_URL;
    else process.env.RAPHIE_RUNTIME_URL = previous;
    await backend.stop(true);
  }
});
