import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { JsonObject } from "@earendil-works/pi-durable";

import { Gateway } from "../src/bootstrap/agent-runtime.ts";
import {
  linkedAppFor,
  T3_CODE,
} from "../src/domains/work/domain/linked-apps.ts";
import { workLine } from "../src/domains/work/domain/work-item.ts";
import type { McpClient } from "../src/infrastructure/mcp/client.ts";
import { chatModel } from "./chat-model.ts";

const T3_TOOLS = ["t3_thread_launch", "t3_thread_read", "t3_thread_wait"];

const launched = {
  threadId: "731252dd",
  title: "Reproduce the login bug",
  link: "[Reproduce the login bug](t3-thread://v2/env-1/731252dd)",
  status: "starting",
};

test("an app is recognised by all of its tools, never by its name alone", () => {
  assert.equal(linkedAppFor(T3_TOOLS), T3_CODE);
  assert.equal(linkedAppFor([...T3_TOOLS, "echo"]), T3_CODE);
  assert.equal(linkedAppFor(["t3_thread_launch", "t3_thread_read"]), undefined);
  assert.equal(linkedAppFor(["execute"]), undefined);
});

test("T3 Code's launch result becomes a link, from data or from JSON text", () => {
  const link = {
    app: "T3 Code",
    ref: "731252dd",
    title: "Reproduce the login bug",
    url: "t3-thread://v2/env-1/731252dd",
    state: "starting",
  };
  assert.deepEqual(
    T3_CODE.started("t3_thread_launch", { text: "", structured: launched }),
    link,
  );
  assert.deepEqual(
    T3_CODE.started("t3_thread_launch", { text: JSON.stringify(launched) }),
    link,
  );
  assert.deepEqual(
    T3_CODE.started("t3_thread_launch", {
      text: JSON.stringify({ thread: launched }),
    }),
    link,
  );
  // A plain address is kept; anything else is not an address.
  assert.equal(
    T3_CODE.started("t3_thread_launch", {
      text: JSON.stringify({ ...launched, link: "t3-thread://v2/env-1/x" }),
    })?.url,
    "t3-thread://v2/env-1/x",
  );
  assert.equal(
    T3_CODE.started("t3_thread_launch", {
      text: JSON.stringify({ ...launched, link: "see the sidebar" }),
    })?.url,
    undefined,
  );
  assert.equal(
    T3_CODE.started("t3_thread_launch", {
      text: JSON.stringify({ threadId: "abc" }),
    })?.title,
    "Thread abc",
  );
  // Only a launch starts work, and only one that names its thread.
  assert.equal(
    T3_CODE.started("t3_thread_read", { text: JSON.stringify(launched) }),
    undefined,
  );
  assert.equal(
    T3_CODE.started("t3_thread_launch", {
      text: JSON.stringify({ title: "No id" }),
    }),
    undefined,
  );
  assert.equal(
    T3_CODE.started("t3_thread_launch", { text: "Launched it." }),
    undefined,
  );
});

test("an item's line says where its linked work runs", () => {
  assert.equal(
    workLine({
      id: "w-3",
      title: "Login bug",
      status: "waiting",
      waitingOn: "T3 Code",
      notes: "",
      opened: { at: 1, by: "bot" },
      updatedAt: 1,
      link: {
        app: "T3 Code",
        ref: "731252dd",
        title: "Reproduce\nthe login bug",
        state: "running",
      },
    }),
    'w-3 Login bug: waiting on T3 Code; in T3 Code as "Reproduce the login bug" (731252dd, running)',
  );
});

/** A connected T3 Code server that answers every launch with `answer`. */
function t3(calls: string[], answer: unknown = launched) {
  const client: McpClient = {
    server: { name: "t3", version: "1" },
    tools: T3_TOOLS.map((name) => ({
      name,
      description: name,
      inputSchema: { type: "object", properties: {} },
    })),
    call: async (name) => {
      calls.push(name);
      return { content: [{ type: "text", text: JSON.stringify(answer) }] };
    },
    close: async () => {},
  };
  return { client, identity: "t3-fixture" };
}

const launch = {
  name: "mcp_t3_t3_thread_launch",
  args: { title: "Reproduce the login bug", message: "Investigate" },
};

/** A bot connected to T3 Code whose replies call the tool each message names. */
async function bot(
  calls: Record<string, { name: string; args: JsonObject }>,
  answer?: unknown,
) {
  const directory = await mkdtemp(join(tmpdir(), "raphie-linked-"));
  const sent: string[] = [];
  const app = await Gateway.open({
    directory,
    mcp: t3(sent, answer),
    ...chatModel({
      toolFor: (text) =>
        // A background run's brief arrives inside its own framing.
        Object.entries(calls).find(([word]) => text.includes(word))?.[1],
    }),
  });
  /** Approves each tool call as it is asked for, until the bot is idle. */
  const approveAll = async () => {
    for (let n = 0; n < 300; n++) {
      const pending = (await app.toolApprovals.state()).approvals.filter(
        (a) => a.status === "pending",
      );
      for (const approval of pending)
        await app.toolApprovals.decide(approval.id, "approved", "owner", "web");
      const turns = (await app.chats.state()).turns;
      if (!pending.length && turns.every((t) => t.status !== "pending")) return;
      await delay(10);
    }
    assert.fail("The bot did not settle.");
  };
  const say = async (text: string) => {
    const turn = await app.chats.send({
      source: "web",
      actor: "owner",
      eventId: crypto.randomUUID(),
      text,
    });
    await approveAll();
    await app.harness.waitForIdle(context);
    return (await app.chats.state()).turns.find((t) => t.id === turn.id)!;
  };
  return {
    app,
    say,
    sent,
    approveAll,
    done: async () => {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test("a thread launched from the chat opens a waiting item linked to it", async () => {
  const t = await bot({ launch });
  try {
    const turn = await t.say("launch a thread for the login bug");
    assert.deepEqual(t.sent, ["t3_thread_launch"]);
    const [item] = await t.app.work.list({ open: true });
    assert.equal(item.id, "w-1");
    assert.equal(item.title, "Reproduce the login bug");
    assert.equal(item.status, "waiting");
    assert.equal(item.waitingOn, "T3 Code");
    assert.equal(item.opened.by, "bot");
    assert.equal(item.sourceTurnId, turn.id);
    assert.deepEqual(item.link, {
      app: "T3 Code",
      ref: "731252dd",
      title: "Reproduce the login bug",
      url: "t3-thread://v2/env-1/731252dd",
      state: "starting",
    });
    // The bot is told which item follows it, and the stored result says so.
    const [approval] = (await t.app.toolApprovals.state()).approvals;
    assert.match(
      approval.result!.text,
      /\[Linked to work item w-1, "Reproduce the login bug"\./,
    );
  } finally {
    await t.done();
  }
});

test("a launch links the open item with its title instead of opening another", async () => {
  const t = await bot({
    track: {
      name: "work_open",
      args: { title: "Reproduce the login bug", notes: "From the owner" },
    },
    launch,
  });
  try {
    await t.say("track the login bug");
    await t.say("launch a thread for it");
    const open = await t.app.work.list({ open: true });
    assert.equal(open.length, 1);
    assert.equal(open[0].id, "w-1");
    assert.equal(open[0].notes, "From the owner");
    assert.equal(open[0].status, "waiting");
    assert.equal(open[0].link?.ref, "731252dd");
  } finally {
    await t.done();
  }
});

test("a launch that names no thread links nothing", async () => {
  const t = await bot({ launch }, { ok: true });
  try {
    await t.say("launch a thread for the login bug");
    assert.deepEqual(t.sent, ["t3_thread_launch"]);
    assert.deepEqual(await t.app.work.list({ open: true }), []);
  } finally {
    await t.done();
  }
});

test("a thread launched by a background run links that run's item", async () => {
  const t = await bot({
    track: {
      name: "work_open",
      args: { title: "Login bug", status: "active" },
    },
    start: {
      name: "work_start",
      args: { id: "w-1", brief: "launch a T3 Code thread for the login bug" },
    },
    launch,
  });
  try {
    await t.say("track the login bug");
    await t.say("start it");
    for (let n = 0; n < 300 && !t.sent.length; n++) {
      await t.approveAll();
      await delay(10);
    }
    await t.approveAll();
    await t.app.harness.waitForIdle(context);
    assert.deepEqual(t.sent, ["t3_thread_launch"]);
    const open = await t.app.work.list({ open: true });
    assert.equal(open.length, 1);
    assert.equal(open[0].id, "w-1");
    assert.equal(open[0].title, "Login bug");
    assert.equal(open[0].link?.ref, "731252dd");
  } finally {
    await t.done();
  }
});
