import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { Gateway } from "../src/bootstrap/agent-runtime.ts";
import { BotHost, type BotRuntime } from "../src/bootstrap/bot-host.ts";
import { startServer } from "../src/bootstrap/http-server.ts";
import { BUILT_IN_INSTRUCTIONS } from "../src/domains/bots/domain/instructions.ts";
import { BotProfileStore } from "../src/domains/bots/infrastructure/bot-profiles.ts";
import {
  DEFAULT_REPLY_STYLE,
  replyInstructions,
} from "../src/domains/conversations/domain/reply-style.ts";
import { RuntimeMemory } from "../src/domains/memory/infrastructure/runtime-memory.ts";
import { InstallSettingsStore } from "../src/domains/settings/infrastructure/install-settings.ts";
import { BackendSettings } from "../src/domains/settings/infrastructure/runtime-settings.ts";
import { chatModel } from "./chat-model.ts";
import { memoryCredentialKeyStore } from "./credential-store.ts";

const detailed = {
  length: "detailed",
  warmth: "warm",
  formatting: "structured",
  emoji: true,
} as const;

const profile = {
  name: "Research",
  description: "Study sources carefully.",
  personality: "Explain evidence and uncertainty. Speak precisely.",
  color: "#83bcb4",
};

test("bot deletion confirms identity, removes only owned data and remains deleted after restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-delete-bot-"));
  const open = async (botId: string, path: string) => {
    const gateway = await Gateway.open({
      directory: path,
      botId,
      deferResume: true,
      ...chatModel(),
    });
    return { gateway, close: () => gateway.close() };
  };
  let host = await BotHost.open(directory, open);
  const server = await startServer(host, { port: 0 });
  const first = host.list()[0]!;
  try {
    const original = host.runtime(first.id);
    const bot = await host.create(profile);
    const sibling = await host.create({ ...profile, name: "Keep" });
    const privateDirectory = join(directory, "bots", bot.id);
    const siblingDirectory = join(directory, "bots", sibling.id);
    await mkdir(join(privateDirectory, "workspace", "files"), {
      recursive: true,
    });
    await Bun.write(
      join(privateDirectory, "workspace", "files", "artifact.txt"),
      "owned workspace artifact",
    );
    await Bun.write(join(siblingDirectory, "preserved.txt"), "sibling data");
    await symlink(
      siblingDirectory,
      join(privateDirectory, "workspace", "files", "sibling-link"),
    );
    const file = await host
      .runtime(bot.id)
      .gateway.files.put("owned.txt", new TextEncoder().encode("owned"));
    const keep = await original.gateway.files.put(
      "keep.txt",
      new TextEncoder().encode("keep"),
    );
    const remove = (id: string, input: unknown) =>
      fetch(`${server.url}/api/bots/${id}`, {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          "X-Raphie-Client": "web",
        },
        body: JSON.stringify(input),
      });
    expect((await remove(bot.id, { name: "wrong", revision: 1 })).status).toBe(
      409,
    );
    expect((await remove(bot.id, { name: bot.name, revision: 2 })).status).toBe(
      409,
    );
    expect((await remove(bot.id, { name: bot.name, revision: 1 })).status).toBe(
      204,
    );
    expect(
      await Bun.file(
        join(directory, "bots", bot.id, "gateway.sqlite"),
      ).exists(),
    ).toBe(false);
    const removedDirectory = await lstat(privateDirectory).catch(
      (error: NodeJS.ErrnoException) => error,
    );
    expect(removedDirectory).toMatchObject({ code: "ENOENT" });
    expect(await Bun.file(join(siblingDirectory, "preserved.txt")).text()).toBe(
      "sibling data",
    );
    const registry = new Database(join(directory, "bots.sqlite"), {
      readonly: true,
    });
    try {
      for (const table of ["bot_profiles", "bot_revisions", "bot_deletions"])
        expect(
          registry
            .query<{ count: number }, [string]>(
              `SELECT count(*) AS count FROM ${table} WHERE id=?`,
            )
            .get(bot.id)?.count,
        ).toBe(0);
    } finally {
      registry.close();
    }
    expect(
      (await fetch(`${server.url}/api/bots/${bot.id}/files/${file.id}`)).status,
    ).toBe(404);
    expect(
      (await fetch(`${server.url}/api/bots/${bot.id}/history`)).status,
    ).toBe(404);
    expect((await remove(bot.id, { name: bot.name, revision: 1 })).status).toBe(
      404,
    );
    expect(
      new TextDecoder().decode(await original.gateway.files.read(keep.id)),
    ).toBe("keep");
    expect(host.read(sibling.id).name).toBe("Keep");
    await host.close();
    host = await BotHost.open(directory, open);
    expect(host.list().map((item) => item.id)).toEqual([first.id, sibling.id]);
  } finally {
    await server.close();
    await host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("deletion recovery never reopens a marked bot", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-delete-recovery-"));
  const opened: string[] = [];
  const open = async (botId: string, path: string) => {
    opened.push(botId);
    const gateway = await Gateway.open({
      directory: path,
      botId,
      deferResume: true,
      ...chatModel(),
    });
    return { gateway, close: () => gateway.close() };
  };
  let host = await BotHost.open(directory, open);
  const first = host.list()[0]!.id;
  try {
    const bot = await host.create(profile);
    await host.close();
    const store = new BotProfileStore(join(directory, "bots.sqlite"));
    store.markDeleting(bot.id);
    store.close();
    opened.length = 0;
    host = await BotHost.open(directory, open);
    expect(opened).toEqual([first]);
    expect(host.list().map((item) => item.id)).toEqual([first]);
    expect(
      await Bun.file(
        join(directory, "bots", bot.id, "gateway.sqlite"),
      ).exists(),
    ).toBe(false);
    expect(() => host.history(bot.id)).toThrow("not found");
  } finally {
    await host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("deletion waits for the entire upload and rejects late writes through retained references", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-delete-upload-"));
  const uploading = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const open = async (botId: string, path: string) => {
    const gateway = await Gateway.open({
      directory: path,
      botId,
      deferResume: true,
      ...chatModel(),
    });
    return { gateway, close: () => gateway.close() };
  };
  const host = await BotHost.open(directory, open);
  try {
    const bot = await host.create(profile);
    const gateway = host.runtime(bot.id).gateway;
    const publish = gateway.workspace.putFile.bind(gateway.workspace);
    gateway.workspace.putFile = async (...args) => {
      uploading.resolve();
      await release.promise;
      return publish(...args);
    };
    const upload = gateway.files.upload(
      "paused.txt",
      new TextEncoder().encode("fixture"),
    );
    await uploading.promise;
    // Archival bytes exist, but workspace admission has not started yet.
    expect((await gateway.workspace.info()).executions.admitted).toBe(0);
    const deletion = host.delete(bot.id, { name: bot.name, revision: 1 });
    await delay(0);
    expect(host.read(bot.id).id).toBe(bot.id);
    release.resolve();
    const file = await upload;
    await deletion;
    expect(gateway.files.upload("late.txt", new Uint8Array())).rejects.toThrow(
      "being deleted",
    );
    expect(gateway.files.put("late.txt", new Uint8Array())).rejects.toThrow(
      "being deleted",
    );
    expect(
      await Bun.file(
        join(directory, "bots", bot.id, "files", file.id),
      ).exists(),
    ).toBe(false);
  } finally {
    release.resolve();
    await host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("failed shutdown preserves the deletion marker and retries cleanup on restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-delete-failure-"));
  let failClose = true;
  const open = async (botId: string, path: string) => {
    const gateway = await Gateway.open({
      directory: path,
      botId,
      deferResume: true,
      ...chatModel(),
    });
    return {
      gateway,
      close: async () => {
        if (failClose) {
          failClose = false;
          throw new Error("fixture shutdown failure");
        }
        await gateway.close();
      },
    };
  };
  let host = await BotHost.open(directory, open);
  try {
    const bot = await host.create(profile);
    const gateway = host.runtime(bot.id).gateway;
    const failure = await host
      .delete(bot.id, { name: bot.name, revision: 1 })
      .catch((error: Error) => error);
    expect(failure).toMatchObject({
      message: expect.stringContaining("pending cleanup"),
    });
    expect(gateway.configurationGate.run(async () => {})).rejects.toThrow(
      "being deleted",
    );
    expect(() => host.runtime(bot.id)).toThrow("not found");
    expect(
      await Bun.file(
        join(directory, "bots", bot.id, "workspace", "checkpoint.sqlite"),
      ).exists(),
    ).toBe(true);
    await host.close();
    host = await BotHost.open(directory, open);
    expect(host.list()).toHaveLength(1);
    expect(
      await Bun.file(
        join(directory, "bots", bot.id, "workspace", "checkpoint.sqlite"),
      ).exists(),
    ).toBe(false);
  } finally {
    failClose = false;
    await host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("deletion rejects pending turns and approvals and fences queued admission", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-delete-busy-"));
  const generation = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const open = async (botId: string, path: string) => {
    const gateway = await Gateway.open({
      directory: path,
      botId,
      deferResume: true,
      ...chatModel({
        pause: generation.promise,
        started: () => started.resolve(),
      }),
    });
    return { gateway, close: () => gateway.close() };
  };
  const host = await BotHost.open(directory, open);
  try {
    const bot = await host.create(profile);
    const gateway = host.runtime(bot.id).gateway;
    const input = { name: bot.name, revision: bot.revision };
    const file = await gateway.files.put(
      "approval.txt",
      new TextEncoder().encode("fixture"),
    );
    const approval = await gateway.sessions.copy(
      gateway.actors.establish("web"),
      { eventId: "copy", text: "copy", files: [file] },
    );
    expect(host.delete(bot.id, input)).rejects.toThrow("pending approvals");
    await gateway.sessions.decideFile(
      gateway.actors.establish("web"),
      approval,
      "rejected",
    );
    await gateway.chats.send({
      source: "web",
      actor: "owner",
      eventId: "busy",
      text: "wait",
    });
    await started.promise;
    expect(host.delete(bot.id, input)).rejects.toThrow("active turns");
    generation.resolve();
    for (
      let n = 0;
      n < 200 &&
      (await gateway.chats.state()).turns.some(
        (turn) => turn.status === "pending",
      );
      n++
    )
      await delay(10);
    const deletion = host.delete(bot.id, input);
    // This admission arrives behind the delete operation on the shared gate.
    expect(
      gateway.chats.send({
        source: "web",
        actor: "owner",
        eventId: "late",
        text: "too late",
      }),
    ).rejects.toThrow("Bot is being deleted");
    await deletion;
    expect(
      gateway.sessions.copy(gateway.actors.establish("web"), {
        eventId: "late-copy",
        text: "too late",
        files: [],
      }),
    ).rejects.toThrow("Bot is being deleted");
    expect(host.list()).toHaveLength(1);
  } finally {
    generation.resolve();
    await host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("bot containers isolate APIs, actors, credentials, memory and personality, and keep each bot's data across restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-bots-"));
  const keyStore = memoryCredentialKeyStore();
  const prompts: string[] = [];
  const open = async (botId: string, path: string): Promise<BotRuntime> => {
    const fixture = chatModel({ systemPrompt: (text) => prompts.push(text) });
    const provider = fixture.models.getProvider("fixture")!;
    fixture.models.setProvider({
      ...provider,
      id: "openrouter",
      getModels: () =>
        provider.getModels().map((m) => ({ ...m, provider: "openrouter" })),
    });
    const settings = await BackendSettings.open(join(path, "settings.sqlite"), {
      models: fixture.models,
      defaultModel: "history",
      credentialKeyStore: keyStore,
      verifyKey: async () => {},
    });
    const memory = new RuntimeMemory(
      join(path, "memory.sqlite"),
      settings,
      settings.connectionGate,
      botId,
    );
    const gateway = await Gateway.open({
      directory: path,
      botId,
      models: fixture.models,
      model: settings.model,
      modelConnectionGate: settings.connectionGate,
      memory,
    });
    settings.onChange = () => {
      gateway.chats.model = settings.model;
    };
    memory.isBusy = settings.isBusy = async () =>
      (await gateway.chats.state()).turns.some((t) => t.status === "pending");
    return {
      gateway,
      settings,
      memory,
      close: async () => {
        await gateway.close();
        memory.close();
        settings.close();
      },
    };
  };
  let host = await BotHost.open(directory, open);
  let server = await startServer(host, { port: 0 });
  const first = host.list()[0]!.id;
  const own = `/api/bots/${first}`;
  let original = host.runtime(first);
  await original.settings!.update({ apiKey: "first-synthetic-key" });
  const receipt = await original.gateway.chats.send({
    source: "web",
    actor: "owner",
    eventId: "legacy",
    text: "First bot's private conversation",
  });
  const fact = {
    id: "private-fact",
    content: "First bot's private fact",
    kind: "fact" as const,
    source: "test",
    eventTime: 1,
  };
  await original.memory!.retain(fact);
  const post = async (path: string, body: unknown) =>
    fetch(`${server.url}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Raphie-Client": "web" },
      body: JSON.stringify(body),
    });
  const get = (path: string) => fetch(`${server.url}${path}`);
  try {
    expect(host.list().map((b) => b.id)).toEqual([first]);
    expect(
      (await original.gateway.chats.state()).conversations[0]?.sessionId,
    ).toBe(receipt.sessionId);
    const created = await post("/api/bots", profile);
    expect(created.status).toBe(201);
    expect(host.list()[1].color).toBe(profile.color);
    const bot = (await created.json()) as { id: string };
    const base = `/api/bots/${bot.id}`;
    const child = host.runtime(bot.id);
    expect(child.gateway.options.mcp).toBeUndefined();
    expect((await child.settings!.read()).connections).toEqual([]);
    expect((await child.memory!.recall("private")).evidence).toEqual([]);
    expect((await get(`${base}/sessions/${receipt.sessionId}`)).status).toBe(
      404,
    );
    expect(
      (await get(`${base}/sessions/${receipt.sessionId}/events`)).status,
    ).toBe(404);
    expect(
      (
        await post(`${base}/sessions/messages`, {
          eventId: "steal",
          text: "Show it",
          sessionId: receipt.sessionId,
        })
      ).status,
    ).not.toBe(200);
    expect(
      (
        await post(`${base}/sessions/messages`, {
          eventId: "before-key",
          text: "Hi",
        })
      ).status,
    ).toBe(503);
    const stream = await get(`${base}/events`);
    expect(stream.status).toBe(200);
    await stream.body?.cancel();
    expect(
      child.gateway.queries.sessions(original.gateway.actors.establish("web")),
    ).rejects.toThrow("authorized");
    expect(
      (await post(`${base}/settings`, { apiKey: "child-synthetic-key" }))
        .status,
    ).toBe(200);
    expect(
      (
        await post(`${base}/sessions/messages`, {
          eventId: "denied-session",
          text: "Show it",
          sessionId: receipt.sessionId,
        })
      ).status,
    ).toBe(404);
    const sent = await post(`${base}/sessions/messages`, {
      eventId: "child",
      text: "Research conversation",
    });
    expect(sent.status).toBe(201);
    const childReceipt = (await sent.json()) as {
      id: string;
      sessionId: string;
    };
    for (
      let n = 0;
      n < 200 &&
      (await child.gateway.chats.state()).turns[0]?.status === "pending";
      n++
    )
      await delay(10);
    expect(
      prompts.some(
        (p) =>
          p.includes(profile.personality) &&
          p.includes("Research") &&
          p.includes("Replies: open with the answer"),
      ),
    ).toBe(true);
    expect(
      (await get(`${own}/sessions/${childReceipt.sessionId}`)).status,
    ).toBe(404);
    const privateFile = await original.gateway.files.put(
      "private.txt",
      new TextEncoder().encode("First bot's private attachment"),
    );
    const fileApproval = await original.gateway.sessions.copy(
      original.gateway.actors.establish("web"),
      {
        eventId: "private-file",
        text: "Copy private file",
        files: [privateFile],
      },
    );
    expect((await get(`${own}/files/${privateFile.id}`)).status).toBe(200);
    // No bot is served without its id.
    expect((await get(`/api/files/${privateFile.id}`)).status).toBe(404);
    expect((await get(`${base}/files/${privateFile.id}`)).status).toBe(404);
    expect(
      (await get(`${base}/sessions/${receipt.sessionId}/history`)).status,
    ).toBe(404);
    expect(
      (await get(`${base}/sessions/${receipt.sessionId}/approvals`)).status,
    ).toBe(404);
    expect(
      child.gateway.sessions.decideFile(
        child.gateway.actors.establish("web"),
        fileApproval,
        "approved",
      ),
    ).rejects.toThrow("not found");
    expect((await get(`${base}/sessions`)).status).toBe(200);
    expect(await (await get(`${base}/sessions`)).json()).toMatchObject({
      items: [{ sessionId: childReceipt.sessionId }],
    });
    const revised = await post(`${base}/profile`, {
      ...profile,
      personality: "Use a calm, direct voice.",
      color: "#DDA6B5",
      replyStyle: detailed,
      revision: 1,
    });
    expect(revised.status).toBe(200);
    expect(host.read(bot.id).color).toBe("#dda6b5");
    expect(host.read(bot.id).replyStyle).toEqual(detailed);
    expect(host.history(bot.id)[1]!.replyStyle).toEqual(DEFAULT_REPLY_STYLE);
    expect(
      (await post(`${base}/profile`, { ...profile, revision: 1 })).status,
    ).toBe(409);
    expect(host.history(bot.id).map((b) => b.revision)).toEqual([2, 1]);
    await child.memory!.retain({ ...fact, content: "Child private fact" });
    expect(
      (await original.memory!.recall("private")).evidence[0]?.content,
    ).toBe(fact.content);
    await server.close();
    await host.close();
    host = await BotHost.open(directory, open);
    server = await startServer(host, { port: 0 });
    original = host.runtime(first);
    expect(host.list()).toHaveLength(2);
    expect(host.read(bot.id).revision).toBe(2);
    expect(host.read(bot.id).color).toBe("#dda6b5");
    expect(host.read(first).color).toBeUndefined();
    expect(host.history(bot.id).map((b) => b.color)).toEqual([
      "#dda6b5",
      profile.color,
    ]);
    expect(
      (await post(`${base}/profile`, { ...profile, color: "red", revision: 2 }))
        .status,
    ).toBe(400);
    expect(
      (await post(`${base}/profile`, { ...profile, color: null, revision: 2 }))
        .status,
    ).toBe(200);
    expect(host.read(bot.id).color).toBeNull();
    // A save that leaves the style out keeps it.
    expect(host.read(bot.id).replyStyle).toEqual(detailed);
    expect(
      (
        await post(`${base}/profile`, {
          ...profile,
          replyStyle: { ...detailed, length: "endless" },
          revision: 3,
        })
      ).status,
    ).toBe(400);
    expect(
      (await original.gateway.chats.state()).conversations[0]?.sessionId,
    ).toBe(receipt.sessionId);
    expect(
      (await host.runtime(bot.id).memory!.recall("private")).evidence[0]
        ?.content,
    ).toBe("Child private fact");
    expect(
      (await get(`${base}/personality.md`)).headers.get("content-type"),
    ).toContain("text/plain");
    expect(
      (await post("/api/bots", { ...profile, id: "../default" })).status,
    ).toBe(400);
    expect((await get("/api/bots/unknown/sessions")).status).toBe(404);
  } finally {
    await server.close();
    await host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("personality edits serialize with admission and cannot change a pending turn", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-bot-personality-"));
  const generation = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const host = await BotHost.open(directory, async (botId, path) => {
    const gateway = await Gateway.open({
      directory: path,
      botId,
      deferResume: true,
      ...chatModel({
        pause: generation.promise,
        started: () => started.resolve(),
      }),
    });
    return { gateway, close: () => gateway.close() };
  });
  const first = host.list()[0]!.id;
  const app = host.runtime(first).gateway;
  try {
    const turn = await app.chats.send({
      source: "web",
      actor: "owner",
      eventId: "pending",
      text: "Wait",
    });
    await started.promise;
    expect(host.update(first, { ...profile, revision: 1 })).rejects.toThrow(
      "active turns",
    );
    expect(host.read(first).revision).toBe(1);
    generation.resolve();
    for (
      let n = 0;
      n < 200 &&
      (await app.chats.state()).turns.find((t) => t.id === turn.id)?.status ===
        "pending";
      n++
    )
      await delay(10);
    expect(
      (await host.update(first, { ...profile, revision: 1 })).revision,
    ).toBe(2);
  } finally {
    generation.resolve();
    await host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("external memory requests use separate bot namespaces even with the same user-selected scope and bank", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-bot-memory-scope-"));
  const requests: { tags: string[] }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      requests.push((await request.json()) as { tags: string[] });
      return Response.json({ results: [] });
    },
  });
  const secrets = { sealMemoryKey: () => null, openMemoryKey: () => null };
  const a = new RuntimeMemory(
    join(directory, "a.sqlite"),
    secrets,
    undefined,
    "research",
  );
  const b = new RuntimeMemory(
    join(directory, "b.sqlite"),
    secrets,
    undefined,
    "personal",
  );
  try {
    const configuration = {
      enabled: true,
      provider: "hindsight" as const,
      scope: "owner",
      endpoint: `http://127.0.0.1:${server.port}`,
      bankId: "shared",
    };
    await a.configure(configuration);
    await b.configure(configuration);
    await a.recall("tea");
    await b.recall("tea");
    expect(requests.map((request) => request.tags)).toEqual([
      ["raphie:bot_research_owner"],
      ["raphie:bot_personal_owner"],
    ]);
  } finally {
    a.close();
    b.close();
    await server.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
});

test("profiles saved with a `soul` keep their personality after the rename", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-personality-"));
  const path = join(directory, "bots.sqlite");
  try {
    const old = new Database(path, { create: true, strict: true });
    old.exec(
      "CREATE TABLE bot_profiles (id TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE bot_revisions (id TEXT NOT NULL, revision INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY(id,revision))",
    );
    for (const revision of [1, 2]) {
      const value = JSON.stringify({
        id: "default",
        name: "Raphie",
        description: "",
        soul: `Be brief. (${revision})`,
        revision,
        createdAt: 1,
        updatedAt: revision,
      });
      old
        .query("INSERT INTO bot_revisions(id,revision,value) VALUES(?,?,?)")
        .run("default", revision, value);
      if (revision === 2)
        old
          .query("INSERT INTO bot_profiles(id,value) VALUES(?,?)")
          .run("default", value);
    }
    old.close();

    const store = new BotProfileStore(path);
    expect(store.read("default")).toMatchObject({
      personality: "Be brief. (2)",
    });
    expect(store.read("default")).not.toHaveProperty("soul");
    expect(store.history("default").map((p) => p.personality)).toEqual([
      "Be brief. (2)",
      "Be brief. (1)",
    ]);
    store.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a bot's reply style changes how it is told to write, and the defaults keep replies short", () => {
  expect(replyInstructions()).toBe(
    "Replies: open with the answer, or the one question you need answered, in one or two sentences as their own paragraph. Add only what the owner needs to act on it, as a short list rather than paragraphs. Items you read with a tool go in a UI block, never in a markdown list or table. No preamble, no restating the request, no closing summary or offers of more help. Most replies fit in under 80 words; go longer only when the owner asks for detail or the work itself is long, such as code or a draft they asked for. If the personality the owner wrote asks for a different length or format, follow it.\n",
  );
  const text = replyInstructions(detailed);
  expect(text).toContain("Explain fully when it helps");
  expect(text).toContain("short headings and lists");
  expect(text).toContain("go in UI blocks");
  expect(text).toContain("Write warmly");
  expect(text).toContain("emoji");
  expect(text).not.toContain("under 80 words");
  expect(
    replyInstructions({
      ...DEFAULT_REPLY_STYLE,
      warmth: "plain",
      formatting: "prose",
    }),
  ).toMatch(/plain and matter-of-fact.*|short plain paragraphs/);
});

/** Opens each bot with the fixture model and its own memory. */
const openPlain = async (botId: string, path: string): Promise<BotRuntime> => {
  const gateway = await Gateway.open({
    directory: path,
    botId,
    deferResume: true,
    ...chatModel(),
  });
  const memory = new RuntimeMemory(
    join(path, "memory.sqlite"),
    { sealMemoryKey: () => null, openMemoryKey: () => null },
    undefined,
    botId,
  );
  return {
    gateway,
    memory,
    close: async () => {
      await gateway.close();
      memory.close();
    },
  };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test("a fresh install starts with one bot, Raphie, which alone may update the owner's profile", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-first-bot-"));
  let host = await BotHost.open(directory, openPlain);
  try {
    const [first, ...rest] = host.list();
    expect(rest).toEqual([]);
    expect(first!.id).toMatch(UUID);
    expect(first!.name).toBe("Raphie");
    expect(first!.selfUpdates.owner).toBe(true);
    expect(
      await Bun.file(
        join(directory, "bots", first!.id, "gateway.sqlite"),
      ).exists(),
    ).toBe(true);
    const second = await host.create(profile);
    expect(second.id).toMatch(UUID);
    // Each bot knows the owner its own way, so each may keep that up.
    expect(second.selfUpdates.owner).toBe(true);
    await host.close();
    // A restart seeds nothing more.
    host = await BotHost.open(directory, openPlain);
    expect(host.list().map((bot) => bot.id)).toEqual([first!.id, second.id]);
  } finally {
    await host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

/**
 * The data directory as a runtime that had a `default` bot left it: its
 * profile with two revisions, and its stores, files and workspace at the top.
 */
async function legacyLayout(directory: string) {
  const store = new BotProfileStore(join(directory, "bots.sqlite"));
  store.close();
  const db = new Database(join(directory, "bots.sqlite"), { strict: true });
  for (const revision of [1, 2]) {
    const value = JSON.stringify({
      id: "default",
      name: "Raphie",
      description: "",
      personality: `Be brief. (${revision})`,
      revision,
      createdAt: 1,
      updatedAt: revision,
    });
    db.query("INSERT INTO bot_revisions(id,revision,value) VALUES(?,?,?)").run(
      "default",
      revision,
      value,
    );
    if (revision === 2)
      db.query("INSERT INTO bot_profiles(id,value) VALUES(?,?)").run(
        "default",
        value,
      );
  }
  // The one owner profile every bot shared then.
  db.exec(
    "CREATE TABLE owner_profile (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL)",
  );
  db.query("INSERT INTO owner_profile(id,value) VALUES(1,?)").run(
    JSON.stringify({
      name: "Hana Girma",
      callMe: "Hana",
      timeZone: "",
      about: "",
      updatedAt: 1,
    }),
  );
  db.close();
  const gateway = await Gateway.open({ directory, ...chatModel() });
  let sessionId: string;
  try {
    const turn = await gateway.chats.send({
      source: "web",
      actor: "owner",
      eventId: "before-move",
      text: "Remember this conversation",
    });
    sessionId = turn.sessionId;
    for (
      let n = 0;
      n < 200 &&
      (await gateway.chats.state()).turns.some((t) => t.status === "pending");
      n++
    )
      await delay(10);
    await gateway.files.put("kept.txt", new TextEncoder().encode("kept"));
  } finally {
    await gateway.close();
  }
  // Memory kept before every bot had an id, under its plain scope.
  const memory = new RuntimeMemory(join(directory, "memory.sqlite"), {
    sealMemoryKey: () => null,
    openMemoryKey: () => null,
  });
  await memory.retain({
    id: "first-fact",
    content: "The owner drinks jasmine tea",
    kind: "fact",
    source: "test",
    eventTime: 1,
  });
  memory.close();
  // The telemetry switch, as the first bot's settings kept it.
  const settings = new Database(join(directory, "settings.sqlite"), {
    create: true,
  });
  settings.exec("CREATE TABLE settings (id INTEGER PRIMARY KEY, value TEXT)");
  settings
    .query("INSERT INTO settings VALUES (1, ?)")
    .run(JSON.stringify({ version: 3, telemetryEnabled: false }));
  settings.close();
  // Its connections and channels, each with something to keep.
  for (const name of MARKED_STORES) {
    const store = new Database(join(directory, name), { create: true });
    store.exec("CREATE TABLE marker (value TEXT)");
    store.query("INSERT INTO marker VALUES (?)").run(name);
    store.close();
  }
  await mkdir(join(directory, "backups"));
  await Bun.write(join(directory, "backups", "gateway.sqlite.bak"), "backup");
  const identity = join(directory, "workspace-identity.json");
  if (!(await Bun.file(identity).exists()))
    await Bun.write(identity, JSON.stringify({ id: crypto.randomUUID() }));
  return { sessionId, identity: await Bun.file(identity).text() };
}

/** Stores the first bot kept that no plain test bot opens. */
const MARKED_STORES = [
  "mcp.sqlite",
  "channels.sqlite",
  "slack.sqlite",
  "telegram.sqlite",
];

const LEGACY_STORES = ["gateway.sqlite", "settings.sqlite", "memory.sqlite"];

test("the bot that was called default moves into its own folder with a UUID, once", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-default-move-"));
  const { sessionId, identity } = await legacyLayout(directory);
  const install = new InstallSettingsStore(join(directory, "install.sqlite"));
  const adopted: boolean[] = [];
  const settings = {
    adoptTelemetry: (enabled: boolean) => {
      adopted.push(enabled);
      install.adoptTelemetry(enabled);
    },
  };
  let host = await BotHost.open(directory, openPlain, undefined, { settings });
  try {
    const [bot, ...rest] = host.list();
    expect(rest).toEqual([]);
    expect(bot!.id).toMatch(UUID);
    expect(bot!.selfUpdates.owner).toBe(true);
    expect(bot!.personality).toBe("Be brief. (2)");
    expect(host.history(bot!.id).map((r) => r.revision)).toEqual([2, 1]);
    expect(host.history(bot!.id).every((r) => r.id === bot!.id)).toBe(true);
    expect(() => host.read("default")).toThrow("not found");
    // What it knew of the owner moves with it.
    expect(host.owner(bot!.id).callMe).toBe("Hana");
    const folder = join(directory, "bots", bot!.id);
    for (const name of LEGACY_STORES) {
      expect(await Bun.file(join(folder, name)).exists()).toBe(true);
      expect(await Bun.file(join(directory, name)).exists()).toBe(false);
    }
    for (const name of MARKED_STORES) {
      expect(await Bun.file(join(directory, name)).exists()).toBe(false);
      const store = new Database(join(folder, name), { readonly: true });
      expect(store.query("SELECT value FROM marker").get()).toEqual({
        value: name,
      });
      store.close();
    }
    expect(
      await Bun.file(join(folder, "backups", "gateway.sqlite.bak")).text(),
    ).toBe("backup");
    for (const name of ["files", "workspace", "backups"])
      expect(
        await lstat(join(directory, name)).catch(
          (error: NodeJS.ErrnoException) => error.code,
        ),
      ).toBe("ENOENT");
    expect(await Bun.file(join(folder, "workspace-identity.json")).text()).toBe(
      identity,
    );
    const runtime = host.runtime(bot!.id);
    expect(
      (await runtime.gateway.chats.state()).conversations.map(
        (c) => c.sessionId,
      ),
    ).toEqual([sessionId]);
    // Its memory is found where it was kept.
    expect((await runtime.memory!.recall("jasmine")).evidence[0]?.content).toBe(
      "The owner drinks jasmine tea",
    );
    expect(runtime.memory!.read().configuration).not.toHaveProperty(
      "plainScope",
    );
    expect(adopted).toEqual([false]);
    expect(install.telemetryEnabled).toBe(false);
    await host.close();
    host = await BotHost.open(directory, openPlain, undefined, { settings });
    expect(host.list().map((b) => b.id)).toEqual([bot!.id]);
    expect(adopted).toEqual([false]);
    expect(
      await Bun.file(
        join(directory, "bots", bot!.id, "gateway.sqlite"),
      ).exists(),
    ).toBe(true);
  } finally {
    await host.close();
    install.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("the move goes ahead while the container runtime is unavailable", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-default-docker-"));
  const { identity } = await legacyLayout(directory);
  // The first bot once leased a container; the daemon is gone now.
  const lease = new Database(join(directory, "workspace", "container.sqlite"), {
    create: true,
  });
  lease.exec(
    "CREATE TABLE lease (id INTEGER PRIMARY KEY CHECK(id=1), epoch INTEGER NOT NULL, scope TEXT NOT NULL, workspace_id TEXT NOT NULL, container TEXT)",
  );
  lease
    .query("INSERT INTO lease VALUES (1, 3, ?, ?, NULL)")
    .run(crypto.randomUUID(), JSON.parse(identity).id);
  lease.close();
  const binary = process.env.RAPHIE_CONTAINER_BINARY;
  process.env.RAPHIE_CONTAINER_BINARY = join(directory, "missing-docker");
  let host: BotHost | undefined;
  try {
    host = await BotHost.open(directory, openPlain);
    const [bot] = host.list();
    expect(bot!.id).toMatch(UUID);
    expect(
      await Bun.file(
        join(directory, "bots", bot!.id, "workspace", "container.sqlite"),
      ).exists(),
    ).toBe(true);
    expect(
      await Bun.file(join(directory, "workspace", "container.sqlite")).exists(),
    ).toBe(false);
  } finally {
    if (binary === undefined) delete process.env.RAPHIE_CONTAINER_BINARY;
    else process.env.RAPHIE_CONTAINER_BINARY = binary;
    await host?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a move cut short finishes on the next start with the same id", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-default-resume-"));
  const { sessionId } = await legacyLayout(directory);
  const store = new BotProfileStore(join(directory, "bots.sqlite"));
  const id = store.planMove("default");
  store.close();
  // Only the gateway's store moved before the crash.
  const folder = join(directory, "bots", id);
  await mkdir(folder, { recursive: true });
  for (const suffix of ["", "-wal", "-shm"])
    if (await Bun.file(join(directory, `gateway.sqlite${suffix}`)).exists())
      await rename(
        join(directory, `gateway.sqlite${suffix}`),
        join(folder, `gateway.sqlite${suffix}`),
      );
  const host = await BotHost.open(directory, openPlain);
  try {
    expect(host.list().map((bot) => bot.id)).toEqual([id]);
    for (const name of LEGACY_STORES) {
      expect(await Bun.file(join(folder, name)).exists()).toBe(true);
      expect(await Bun.file(join(directory, name)).exists()).toBe(false);
    }
    expect(
      (await host.runtime(id).gateway.chats.state()).conversations.map(
        (c) => c.sessionId,
      ),
    ).toEqual([sessionId]);
  } finally {
    await host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("any bot can be deleted, the last one too, and a restart seeds no other", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-last-bot-"));
  let host = await BotHost.open(directory, openPlain);
  let server = await startServer(host, { port: 0 });
  const remove = (id: string, input: unknown) =>
    fetch(`${server.url}/api/bots/${id}`, {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        "X-Raphie-Client": "web",
      },
      body: JSON.stringify(input),
    });
  try {
    const first = host.list()[0]!;
    const second = await host.create(profile);
    expect(
      (await remove(first.id, { name: first.name, revision: first.revision }))
        .status,
    ).toBe(204);
    expect(host.list().map((bot) => bot.id)).toEqual([second.id]);
    expect(
      (await remove(second.id, { name: second.name, revision: 1 })).status,
    ).toBe(204);
    expect(host.list()).toEqual([]);
    expect(
      await lstat(join(directory, "bots", second.id)).catch(() => undefined),
    ).toBeUndefined();
    await server.close();
    await host.close();
    // The install starts again from onboarding, not from a seeded bot.
    host = await BotHost.open(directory, openPlain);
    server = await startServer(host, { port: 0 });
    expect(host.list()).toEqual([]);
    const items = (await (
      await fetch(`${server.url}/api/bots`, {
        headers: { "X-Raphie-Client": "web" },
      })
    ).json()) as { items: unknown[] };
    expect(items.items).toEqual([]);
    const next = await host.create(profile);
    expect(host.list().map((bot) => bot.id)).toEqual([next.id]);
  } finally {
    await server.close();
    await host.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("the install's own settings are served apart from every bot's", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-install-"));
  const install = new InstallSettingsStore(
    join(directory, "install.sqlite"),
    "homelab",
  );
  const host = await BotHost.open(directory, openPlain);
  const identity = { id: crypto.randomUUID(), directory };
  const server = await startServer(host, { port: 0, install, identity });
  const post = (body: unknown) =>
    fetch(`${server.url}/api/install`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Raphie-Client": "web",
      },
      body: JSON.stringify(body),
    });
  try {
    expect(await (await fetch(`${server.url}/api/install`)).json()).toEqual({
      telemetryEnabled: true,
      name: "homelab",
    });
    // Another site, or a request without the client header, changes nothing.
    const crossSite = await fetch(`${server.url}/api/install`, {
      method: "POST",
      headers: { "Content-Type": "text/plain", Origin: "https://evil.example" },
      body: JSON.stringify({ telemetryEnabled: false }),
    });
    expect(crossSite.status).toBe(403);
    const unmarked = await fetch(`${server.url}/api/install`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ telemetryEnabled: false }),
    });
    expect(unmarked.status).toBe(403);
    expect(install.telemetryEnabled).toBe(true);
    const saved = await post({ telemetryEnabled: false });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({
      telemetryEnabled: false,
      name: "homelab",
    });
    expect(install.telemetryEnabled).toBe(false);
    expect((await post({ telemetryEnabled: "no" })).status).toBe(400);
    expect((await post({ apiKey: "x" })).status).toBe(400);
    expect(await (await fetch(`${server.url}/api/install`)).json()).toEqual({
      telemetryEnabled: false,
      name: "homelab",
    });
    // Whether the runtime answers, and for which install, is asked without
    // naming a bot.
    const runtime = await fetch(`${server.url}/api/runtime`);
    expect(runtime.status).toBe(200);
    expect(await runtime.json()).toEqual({
      identity,
      name: "homelab",
      builtInInstructions: BUILT_IN_INSTRUCTIONS,
      version: "development",
    });
    expect(
      (await fetch(`${server.url}/api/bots/${host.list()[0]!.id}/runtime`))
        .status,
    ).toBe(200);
    // A switch saved here is not replaced by one found later.
    install.adoptTelemetry(true);
    expect(install.telemetryEnabled).toBe(false);
  } finally {
    await server.close();
    await host.close();
    install.close();
    await rm(directory, { recursive: true, force: true });
  }
});
