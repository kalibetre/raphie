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
  // An address is kept whole; a long name is cut by character.
  expect(machineName("192.168.1.20")).toBe("192.168.1.20");
  expect(machineName(`${"x".repeat(39)}🏠🏠`)).toBe(`${"x".repeat(39)}🏠`);
});

test("an install never renamed follows its machine, whatever else is saved", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-name-"));
  const path = join(directory, "install.sqlite");
  try {
    const first = new InstallSettingsStore(path, "old-box");
    first.update({ telemetryEnabled: false });
    first.close();
    const moved = new InstallSettingsStore(path, "new-box.local");
    expect(moved.read()).toEqual({ telemetryEnabled: false, name: "new-box" });
    moved.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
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
    for (const refused of ["   ", "x".repeat(41)]) {
      const response = await rename(refused);
      expect(response.status).toBe(400);
      // The words both clients show, as their fake hosts send them.
      expect(await response.json()).toEqual({
        error: "Name the runtime in 1 to 40 characters.",
      });
    }
    // Forty characters are forty, emoji included.
    expect((await rename("🏠".repeat(40))).status).toBe(200);
    expect(await runtimeName()).toBe("🏠".repeat(40));
    expect((await rename("Home lab")).status).toBe(200);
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
