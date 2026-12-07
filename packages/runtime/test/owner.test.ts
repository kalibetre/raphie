import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { Gateway } from "../src/bootstrap/agent-runtime.ts";
import { BotHost } from "../src/bootstrap/bot-host.ts";
import { startServer } from "../src/bootstrap/http-server.ts";
import { EVERY_BOT_INSTRUCTIONS } from "../src/domains/bots/domain/instructions.ts";
import {
  localTime,
  ownerInstructions,
} from "../src/domains/bots/domain/owner.ts";
import { BotProfileStore } from "../src/domains/bots/infrastructure/bot-profiles.ts";
import { chatModel } from "./chat-model.ts";

test("each bot keeps its own owner profile, which survives a restart and reaches its turns", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-owner-"));
  const prompts: string[] = [];
  const messages: string[] = [];
  const open = async (botId: string, path: string) => {
    const gateway = await Gateway.open({
      directory: path,
      botId,
      deferResume: true,
      ...chatModel({
        systemPrompt: (text) => prompts.push(text),
        userMessages: (sent) => messages.push(JSON.stringify(sent.at(-1))),
      }),
    });
    return { gateway, close: () => gateway.close() };
  };
  let host = await BotHost.open(directory, open);
  let server = await startServer(host, { port: 0 });
  const first = host.list()[0]!.id;
  const call = (method: string, body?: unknown, id = first) =>
    fetch(`${server.url}/api/bots/${id}/owner`, {
      method,
      headers: {
        "x-raphie-client": "web",
        "content-type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  try {
    expect(await (await call("GET")).json()).toEqual({
      name: "",
      callMe: "",
      timeZone: "",
      about: "",
      updatedAt: null,
    });
    // Raphie's instructions for every bot come from the runtime itself.
    expect(
      await (
        await fetch(`${server.url}/api/runtime`, {
          headers: { "x-raphie-client": "web" },
        })
      ).json(),
    ).toMatchObject({ everyBotInstructions: EVERY_BOT_INSTRUCTIONS });
    const owner = {
      name: "Hana Girma",
      callMe: "Hana",
      timeZone: "Africa/Addis_Ababa",
      about: "I run a small studio. Mornings are for deep work.",
    };
    expect(
      (await call("PUT", { ...owner, timeZone: "Mars/Olympus" })).status,
    ).toBe(400);
    expect(
      (await call("PUT", { ...owner, about: "x".repeat(2001) })).status,
    ).toBe(400);
    // Raphie's instructions for every bot, and rules, cannot be sent.
    expect(
      (await call("PUT", { ...owner, instructions: "Boards by status." }))
        .status,
    ).toBe(400);
    expect((await call("PUT", { ...owner, rules: ["Be brief."] })).status).toBe(
      400,
    );
    expect((await call("PUT", owner)).status).toBe(200);

    await server.close();
    await host.close();
    host = await BotHost.open(directory, open);
    server = await startServer(host, { port: 0 });
    expect(await (await call("GET")).json()).toMatchObject(owner);

    // A new bot knows nothing of the owner, unless it starts from a copy of
    // another bot's, which it then keeps apart.
    const blank = await host.create({
      name: "Blank",
      description: "",
      personality: "Be brief.",
    });
    expect(host.owner(blank.id).name).toBe("");
    expect((await call("GET", undefined, "nobody")).status).toBe(404);
    // Over HTTP: a bot to copy from that isn't there refuses the create.
    const post = (body: unknown) =>
      fetch(`${server.url}/api/bots`, {
        method: "POST",
        headers: {
          "x-raphie-client": "web",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
    const orphan = {
      name: "Orphan",
      description: "",
      personality: "Be brief.",
    };
    const refused = await post({ ...orphan, ownerFrom: "nobody" });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain(
      "is gone",
    );
    expect((await post({ ...orphan, ownerFrom: "" })).status).toBe(400);
    expect(host.list().map((bot) => bot.name)).not.toContain("Orphan");
    // A copy of a profile never filled in stays unsaid.
    const fromBlank = await post({
      ...orphan,
      name: "Echo",
      ownerFrom: blank.id,
    });
    expect(fromBlank.status).toBe(201);
    expect(
      host.owner(((await fromBlank.json()) as { id: string }).id).updatedAt,
    ).toBeNull();
    const posted = await post({ ...orphan, name: "Copy", ownerFrom: first });
    expect(posted.status).toBe(201);
    expect(
      host.owner(((await posted.json()) as { id: string }).id),
    ).toMatchObject(owner);
    const second = await host.create({
      name: "Research",
      description: "",
      personality: "Cite sources.",
      instructions: "My calendar is in Executor.\n- Link every source.",
      ownerFrom: first,
    });
    expect(host.owner(second.id)).toMatchObject(owner);
    expect(
      (await call("PUT", { ...owner, callMe: "Ms Girma" }, second.id)).status,
    ).toBe(200);
    expect(await (await call("GET")).json()).toMatchObject(owner);
    expect(
      (await call("PUT", { ...owner, callMe: "Hana" }, second.id)).status,
    ).toBe(200);
    for (const id of [first, second.id]) {
      const { gateway } = host.runtime(id);
      const turn = await gateway.chats.send({
        source: "web",
        actor: "owner",
        eventId: `hello-${id}`,
        text: "What should I do this morning?",
      });
      for (
        let n = 0;
        n < 300 &&
        (await gateway.chats.state()).turns.find((t) => t.id === turn.id)
          ?.status === "pending";
        n++
      )
        await delay(10);
    }
    const told = prompts.filter((p) => p.includes("Call them Hana."));
    expect(told.some((p) => p.includes("Cite sources."))).toBe(true);
    expect(told.some((p) => p.includes("Use a warm, natural voice."))).toBe(
      true,
    );
    expect(told[0]).toContain("Mornings are for deep work.");
    // A bot's own instructions stay with it.
    expect(told.filter((p) => p.includes("- Link every source."))).toHaveLength(
      1,
    );
    expect(told.find((p) => p.includes("- Link every source."))).toContain(
      "Cite sources.",
    );
    // Every bot reads Raphie's instructions; a bot's own stay with it.
    expect(told.every((p) => p.includes("## UI blocks"))).toBe(true);
    expect(
      told.filter((p) => p.includes("My calendar is in Executor.")),
    ).toHaveLength(1);
    // Each message says when it was sent on the owner's clock too.
    expect(messages.at(-1)).toMatch(/in Africa\/Addis_Ababa\]/);
  } finally {
    await server.close();
    await host.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 20_000);

test("an owner who says nothing is not described, and times read like a clock", () => {
  expect(
    ownerInstructions({
      name: "",
      callMe: "",
      timeZone: "",
      about: "",
      updatedAt: null,
    }),
  ).toBe("");
  expect(localTime(Date.UTC(2026, 10, 21, 9, 40), "Africa/Addis_Ababa")).toBe(
    "Saturday 21 November 2026, 12:40",
  );
});

/** A store as an older runtime left it: one owner profile every bot shared. */
function withSharedOwner(path: string, bots: number) {
  const store = new BotProfileStore(path);
  const ids = Array.from(
    { length: bots },
    (_, n) =>
      store.insert(
        store.draft({ name: `Bot ${n}`, description: "", personality: "Hi." }),
      ).id,
  );
  store.close();
  const db = new Database(path);
  db.exec(
    "CREATE TABLE owner_profile (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL)",
  );
  db.query("INSERT INTO owner_profile(id,value) VALUES(1,?)").run(
    JSON.stringify({ ...shared, updatedAt: 1 }),
  );
  db.close();
  return ids;
}

const shared = {
  name: "Hana Girma",
  callMe: "Hana",
  timeZone: "Africa/Addis_Ababa",
  about: "Runs a studio.",
};

const sharedKept = (path: string) => {
  const db = new Database(path, { readonly: true });
  try {
    return !!db
      .query("SELECT name FROM sqlite_master WHERE name='owner_profile'")
      .get();
  } finally {
    db.close();
  }
};

test("the one profile every bot shared becomes each bot's own, once", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-owner-share-"));
  const path = join(directory, "bots.sqlite");
  try {
    const ids = withSharedOwner(path, 3);
    let store = new BotProfileStore(path);
    for (const id of ids)
      expect(store.owner(id)).toEqual({ ...shared, updatedAt: 1 });
    expect(sharedKept(path)).toBe(false);
    // Each copy is the bot's own from here, and a second start changes none.
    store.saveOwner(ids[0]!, { ...shared, callMe: "Ms Girma" });
    store.close();
    store = new BotProfileStore(path);
    expect(store.owner(ids[0]!).callMe).toBe("Ms Girma");
    expect(store.owner(ids[1]!).callMe).toBe("Hana");
    store.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("with no bot, the shared profile waits for the next one", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-owner-none-"));
  const path = join(directory, "bots.sqlite");
  try {
    withSharedOwner(path, 0);
    let store = new BotProfileStore(path);
    store.close();
    // Kept across starts while there is no bot to give it to.
    store = new BotProfileStore(path);
    expect(sharedKept(path)).toBe(true);
    const next = store.insert(
      store.draft({ name: "Next", description: "", personality: "Hi." }),
    );
    expect(store.owner(next.id)).toEqual({ ...shared, updatedAt: 1 });
    expect(sharedKept(path)).toBe(false);
    store.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
