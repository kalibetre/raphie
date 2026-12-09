import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Gateway } from "../src/bootstrap/agent-runtime.ts";
import { BotHost } from "../src/bootstrap/bot-host.ts";
import { startServer } from "../src/bootstrap/http-server.ts";
import { releaseVersion } from "../src/shared/infrastructure/release-version.ts";
import { chatModel } from "./chat-model.ts";

test("a runtime tells every client which release it runs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-version-"));
  const host = await BotHost.open(directory, async (botId, path) => {
    const gateway = await Gateway.open({
      directory: path,
      botId,
      deferResume: true,
      ...chatModel(),
    });
    return { gateway, close: () => gateway.close() };
  });
  const own = await startServer(host, { port: 0 });
  const stamped = await startServer(host, { port: 0, version: "v0.5.0" });
  const version = async (url: string) =>
    ((await (await fetch(`${url}/api/runtime`)).json()) as { version?: string })
      .version;
  try {
    // A source checkout is no release, so no client takes it for one.
    expect(releaseVersion()).toBe("development");
    expect(await version(own.url)).toBe("development");
    expect(await version(stamped.url)).toBe("v0.5.0");
  } finally {
    await own.close();
    await stamped.close();
    await host.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 20_000);
