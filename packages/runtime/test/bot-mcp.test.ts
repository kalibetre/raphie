import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BotMcp } from "../src/domains/settings/infrastructure/bot-mcp.ts";
import { CredentialCipher } from "../src/domains/settings/infrastructure/credential-cipher.ts";
import { ModelConnectionGate } from "../src/shared/infrastructure/model-connection-gate.ts";
import { memoryCredentialKeyStore } from "./credential-store.ts";

test("MCP settings encrypt credentials, restore connections and keep bot inventories independent", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-bot-mcp-"));
  const keyStore = memoryCredentialKeyStore();
  let busy = false;
  const published: string[][] = [];
  const options = {
    keyStore,
    gate: new ModelConnectionGate(),
    busy: async () => busy,
    publish: (tools: { namespace?: string }[]) => {
      published.push(tools.map((t) => t.namespace!));
    },
    connect: async () => ({
      server: { name: "fixture", version: "1" },
      tools: [],
      call: async () => ({ content: [] }),
      close: async () => {},
    }),
  };
  let a = await BotMcp.open(join(directory, "a.sqlite"), options);
  const b = await BotMcp.open(join(directory, "b.sqlite"), options);
  try {
    const [entry] = await a.add({
      name: "Private tools",
      transport: "http",
      url: "http://localhost/mcp",
      token: "synthetic-private-mcp-token",
    });
    expect(entry.connected).toBe(true);
    expect(b.read()).toEqual([]);
    expect(JSON.stringify(a.read())).not.toContain(
      "synthetic-private-mcp-token",
    );
    expect(
      (await readFile(join(directory, "a.sqlite"))).includes(
        Buffer.from("synthetic-private-mcp-token"),
      ),
    ).toBe(false);
    busy = true;
    expect(a.change(entry.id, "remove")).rejects.toThrow("active turns");
    busy = false;
    await a.close();
    a = await BotMcp.open(join(directory, "a.sqlite"), options);
    expect(a.read()[0].id).toBe(entry.id);
    expect(a.read()[0].connected).toBe(true);
    await a.change(entry.id, "disable");
    expect(published.at(-1)).toEqual([]);
    expect(a.read()[0].enabled).toBe(false);
    expect(b.change(entry.id, "remove")).rejects.toThrow("not found");
    await a.change(entry.id, "remove");
    expect(a.read()).toEqual([]);
  } finally {
    await a.close();
    await b.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a saved connection once imported from the environment keeps its unprefixed tool names", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-legacy-mcp-"));
  const path = join(directory, "mcp.sqlite");
  const keyStore = memoryCredentialKeyStore();
  const inventories: { namespace?: string; identity: string }[][] = [];
  const options = {
    keyStore,
    gate: new ModelConnectionGate(),
    busy: async () => false,
    publish: (tools: { namespace?: string; identity: string }[]) =>
      inventories.push(tools),
    connect: async () => ({
      server: { name: "fixture", version: "1" },
      tools: [],
      call: async () => ({ content: [] }),
      close: async () => {},
    }),
  };
  let service = await BotMcp.open(path, options);
  try {
    await service.close();
    // As an earlier runtime saved an environment connection it imported.
    const db = new Database(path, { strict: true });
    const { key_id } = db
      .query<{ key_id: string }, []>("SELECT key_id FROM mcp WHERE id=1")
      .get()!;
    const cipher = await CredentialCipher.open(keyStore, key_id);
    db.query("UPDATE mcp SET value=? WHERE id=1").run(
      JSON.stringify(
        cipher.encrypt(
          JSON.stringify([
            {
              id: "legacy-environment",
              name: "Legacy environment MCP",
              enabled: true,
              config: {
                transport: "http",
                url: "http://localhost/mcp",
                token: "synthetic-legacy-token",
              },
              legacy: true,
            },
          ]),
          "connections",
          "mcp",
        ),
      ),
    );
    db.close();
    service = await BotMcp.open(path, options);
    expect(service.read().map((e) => e.id)).toEqual(["legacy-environment"]);
    expect(JSON.stringify(service.read())).not.toContain(
      "synthetic-legacy-token",
    );
    const identity = inventories.at(-1)![0]!;
    expect(identity.namespace).toBeUndefined();
    await service.add({
      name: "Other",
      transport: "http",
      url: "http://localhost/other",
    });
    expect(inventories.at(-1)!.map((t) => t.namespace)).toEqual([
      undefined,
      expect.stringMatching(/^c_/),
    ]);
    await service.close();
    service = await BotMcp.open(path, options);
    expect(
      inventories.at(-1)!.find((entry) => entry.namespace === undefined)
        ?.identity,
    ).toBe(identity.identity);
    await service.change("legacy-environment", "remove");
    await service.close();
    service = await BotMcp.open(path, options);
    expect(service.read().some((e) => e.id === "legacy-environment")).toBe(
      false,
    );
  } finally {
    await service.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a connection that was down at start or stops answering comes back on its own", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-mcp-reconnect-"));
  const path = join(directory, "mcp.sqlite");
  const keyStore = memoryCredentialKeyStore();
  let up = true;
  let busy = false;
  let connects = 0;
  const published: number[] = [];
  const options = {
    keyStore,
    gate: new ModelConnectionGate(),
    busy: async () => busy,
    publish: (tools: unknown[]) => published.push(tools.length),
    connect: async () => {
      if (!up) throw new Error("Server is down.");
      connects++;
      return {
        server: { name: "fixture", version: "1" },
        tools: [],
        call: async () => ({ content: [] }),
        ping: async () => {
          if (!up) throw new Error("Server is down.");
        },
        close: async () => {},
      };
    },
  };
  let service = await BotMcp.open(path, options);
  try {
    await service.add({
      name: "Gateway",
      transport: "http",
      url: "http://localhost/mcp",
      token: "synthetic-token",
    });
    await service.close();
    up = false;
    service = await BotMcp.open(path, options);
    expect(service.read()[0].connected).toBe(false);
    expect(published.at(-1)).toBe(0);

    up = true;
    busy = true;
    await service.reconnect();
    expect(service.read()[0].connected).toBe(false); // Not while working.
    busy = false;
    await service.reconnect();
    expect(service.read()[0].connected).toBe(true);
    expect(published.at(-1)).toBe(1);

    const before = connects;
    await service.reconnect();
    expect(connects).toBe(before); // A server that answers is left alone.

    up = false;
    await service.reconnect();
    expect(service.read()[0].connected).toBe(false);
    expect(published.at(-1)).toBe(0);
    up = true;
    await service.reconnect();
    expect(service.read()[0].connected).toBe(true);

    await service.change(service.read()[0].id, "disable");
    up = false;
    await service.reconnect();
    up = true;
    await service.reconnect();
    expect(service.read()[0].connected).toBe(false); // Paused stays paused.
  } finally {
    await service.close();
    await rm(directory, { recursive: true, force: true });
  }
});
