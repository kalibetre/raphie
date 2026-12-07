import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Gateway } from "../src/bootstrap/agent-runtime.ts";
import { BotHost } from "../src/bootstrap/bot-host.ts";
import { startServer } from "../src/bootstrap/http-server.ts";
import {
  InstallSettingsStore,
  machineName,
} from "../src/domains/settings/infrastructure/install-settings.ts";
import { chatModel } from "./chat-model.ts";

test("a runtime is named after its machine, without the network's suffix", () => {
  expect(machineName("Kalis-MacBook-Pro.local")).toBe("Kalis-MacBook-Pro");
  expect(machineName("homelab.tail1234.ts.net")).toBe("homelab");
  expect(machineName("homelab")).toBe("homelab");
  expect(machineName("")).toBe("Raphie");
  expect(machineName(".local")).toBe("Raphie");
});

test("the owner renames a runtime, and every client asking it hears the new name", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-name-"));
  const path = join(directory, "install.sqlite");
  let install = new InstallSettingsStore(path, "homelab.local");
  const host = await BotHost.open(directory, async (botId, path) => {
    const gateway = await Gateway.open({
      directory: path,
      botId,
      deferResume: true,
      ...chatModel(),
    });
    return { gateway, close: () => gateway.close() };
  });
  let server = await startServer(host, { port: 0, install });
  const rename = (name: unknown) =>
    fetch(`${server.url}/api/install`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Raphie-Client": "web",
      },
      body: JSON.stringify({ name }),
    });
  const runtimeName = async () =>
    (
      (await (await fetch(`${server.url}/api/runtime`)).json()) as {
        name?: string;
      }
    ).name;
  try {
    expect(await runtimeName()).toBe("homelab");
    const renamed = await rename("  Home lab  ");
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ name: "Home lab" });
    expect(await runtimeName()).toBe("Home lab");
    // A blank or overlong name is refused, and the last one kept.
    expect((await rename("   ")).status).toBe(400);
    expect((await rename("x".repeat(41))).status).toBe(400);
    expect(await runtimeName()).toBe("Home lab");
    // The name is kept with the install, whatever the machine is called.
    await server.close();
    install.close();
    install = new InstallSettingsStore(path, "renamed-machine");
    server = await startServer(host, { port: 0, install });
    expect(await runtimeName()).toBe("Home lab");
  } finally {
    await server.close();
    await host.close();
    install.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 20_000);
