import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { JsonObject } from "@earendil-works/pi-durable";
import type { WorkItem } from "@raphie/contracts";

import { Gateway } from "../src/bootstrap/agent-runtime.ts";
import { createMcpTools } from "../src/domains/approvals/infrastructure/mcp-approval-gate.ts";
import {
  asksToMessage,
  linkedAppFor,
  reportKey,
  settledBrief,
  T3_CODE,
} from "../src/domains/work/domain/linked-apps.ts";
import { linkedCard } from "../src/domains/work/domain/linked-card.ts";
import { workLine } from "../src/domains/work/domain/work-item.ts";
import { applyStatus } from "../src/domains/work/infrastructure/linked-work.ts";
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
      text: JSON.stringify({ ...launched, link: "[x](javascript://alert(1))" }),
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

/** What `t3_thread_read` answers about the launched thread. */
const thread = (status: string, extra: Record<string, unknown> = {}) => ({
  thread: {
    threadId: "731252dd",
    title: "Reproduce the login bug",
    status,
    latestRunId: "run:1",
    pendingRequestCount: 0,
    branch: "fix/login-timeout",
    pullRequests: [
      {
        repository: "acme/shop",
        number: 42,
        url: "https://github.com/acme/shop/pull/42",
        state: "open",
      },
    ],
    ...extra,
  },
  items: [
    { type: "assistant_message", text: "Reproduced it: a test now fails." },
    { type: "user_message", text: "Investigate" },
  ],
});

/**
 * A connected T3 Code server that answers every launch with `answer`, and
 * every read with what `reading` holds at the time.
 */
function t3(
  calls: string[],
  answer: unknown = launched,
  reading: { now: unknown } = { now: thread("running") },
) {
  const client: McpClient = {
    server: { name: "t3", version: "1" },
    tools: [...T3_TOOLS, "t3_thread_send"].map((name) => ({
      name,
      description: name,
      inputSchema: { type: "object", properties: {} },
    })),
    call: async (name) => {
      calls.push(name);
      const said = name === "t3_thread_read" ? reading.now : answer;
      return { content: [{ type: "text", text: JSON.stringify(said) }] };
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
  reading?: { now: unknown },
) {
  const directory = await mkdtemp(join(tmpdir(), "raphie-linked-"));
  const sent: string[] = [];
  const app = await Gateway.open({
    directory,
    linkedWorkEveryMs: 0,
    mcp: t3(sent, answer, reading),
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

test("T3 Code's thread read becomes a status", () => {
  const read = (answer: unknown) =>
    T3_CODE.follow.read({ text: JSON.stringify(answer) });
  assert.deepEqual(read(thread("completed")), {
    state: "completed",
    needsOwner: false,
    settled: true,
    run: "run:1",
    branch: "fix/login-timeout",
    pullRequests: [
      {
        label: "acme/shop#42",
        url: "https://github.com/acme/shop/pull/42",
        state: "open",
      },
    ],
    latest: "Reproduced it: a test now fails.",
  });
  assert.equal(read(thread("running"))?.settled, false);
  // A pending question settles a running thread: it waits on the owner.
  const asking = read(thread("running", { pendingRequestCount: 1 }));
  assert.equal(asking?.needsOwner, true);
  assert.equal(asking?.settled, true);
  assert.equal(read(thread("waiting"))?.needsOwner, true);
  // Pull requests without a web address are left out.
  assert.equal(
    read(thread("completed", { pullRequests: [{ url: "javascript:x" }] }))
      ?.pullRequests,
    undefined,
  );
  assert.equal(read({ items: [] }), undefined);
  assert.deepEqual(
    T3_CODE.follow.args({ app: "T3 Code", ref: "abc", title: "x" }),
    {
      threadId: "abc",
      view: "messages",
      limit: 5,
      maxCharsPerItem: 4000,
    },
  );
});

test("a launch is described in words for its approval", () => {
  assert.equal(
    T3_CODE.describe("t3_thread_launch", {
      title: "Reproduce the login bug",
      modelSelection: {
        provider: "claudeAgent",
        model: "claude-opus-5-5",
        options: { effort: "medium" },
      },
      workspaceStrategy: { type: "worktree", baseRef: "origin/main" },
    }),
    "Start a T3 Code thread “Reproduce the login bug” (Opus, medium effort; a new worktree from origin/main)",
  );
  assert.equal(
    T3_CODE.describe("t3_thread_launch", { title: "Plain" }),
    "Start a T3 Code thread “Plain”",
  );
  assert.equal(T3_CODE.describe("t3_thread_read", {}), undefined);
});

test("a settled status is reported once per run, and only when the item is free", () => {
  const linked = (patch: Partial<WorkItem> = {}): WorkItem => ({
    id: "w-1",
    title: "Login bug",
    status: "waiting",
    waitingOn: "T3 Code",
    notes: "",
    opened: { at: 1, by: "bot" },
    updatedAt: 1,
    link: {
      app: "T3 Code",
      ref: "731252dd",
      title: "Reproduce",
      state: "running",
    },
    ...patch,
  });
  const done = T3_CODE.follow.read({
    text: JSON.stringify(thread("completed")),
  })!;
  const item = linked();
  const first = applyStatus(item, done);
  assert.match(first.brief!, /"Reproduce" \(731252dd\) finished\./);
  assert.match(
    first.brief!,
    /<latest>\nReproduced it: a test now fails\.\n<\/latest>/,
  );
  assert.match(first.brief!, /acme\/shop#42 \(open\)/);
  assert.equal(item.link?.reported, reportKey(done));
  assert.equal(item.link?.branch, "fix/login-timeout");
  // The same finish again reports nothing; a new run's finish does.
  assert.equal(applyStatus(item, done).brief, undefined);
  assert.ok(applyStatus(item, { ...done, run: "run:2" }).brief);
  // A busy or parked item waits for its next check.
  assert.equal(
    applyStatus(linked({ run: { startedAt: 1 } }), done).brief,
    undefined,
  );
  assert.equal(
    applyStatus(linked({ status: "deferred" }), done).brief,
    undefined,
  );
  // Running again puts an active item back to waiting on the app.
  const again = linked({ status: "active" });
  delete again.waitingOn;
  const running = applyStatus(again, {
    state: "running",
    needsOwner: false,
    settled: false,
  });
  assert.equal(running.brief, undefined);
  assert.equal(again.status, "waiting");
  assert.equal(again.waitingOn, "T3 Code");
  assert.match(
    settledBrief(again.link!, {
      state: "waiting",
      needsOwner: true,
      settled: true,
    }),
    /is waiting on the owner/,
  );
});

test("finished linked work comes back through the item's run, once", async () => {
  const reading = { now: thread("running") as unknown };
  const t = await bot({ launch }, undefined, reading);
  try {
    await t.say("launch a thread for the login bug");
    await t.app.linkedWork.check();
    let item = await t.app.work.get("w-1");
    assert.equal(item?.status, "waiting");
    assert.equal(item?.link?.state, "running");
    assert.equal(item?.link?.branch, "fix/login-timeout");
    assert.equal(item?.run, undefined);

    reading.now = thread("completed");
    await t.app.linkedWork.check();
    item = await t.app.work.get("w-1");
    assert.equal(item?.link?.state, "completed");
    assert.ok(item?.run, "a report run started");
    for (let n = 0; n < 300 && (await t.app.work.get("w-1"))?.run; n++)
      await delay(10);
    await t.app.harness.waitForIdle(context);
    item = await t.app.work.get("w-1");
    assert.equal(item?.run, undefined);
    assert.ok(item?.result, "the run's result came back");
    const reports = (await t.app.chats.state()).turns.filter(
      (turn) => turn.work?.itemId === "w-1" && turn.work.kind === "result",
    );
    assert.equal(reports.length, 1);

    // Checked again with nothing new: no second report.
    await t.app.linkedWork.check();
    assert.equal((await t.app.work.get("w-1"))?.run, undefined);
    // Only reads were sent after the launch, never another launch.
    assert.deepEqual(
      [...new Set(t.sent)],
      ["t3_thread_launch", "t3_thread_read"],
    );
  } finally {
    await t.done();
  }
});

test("linked work is not checked once its item is closed", async () => {
  const t = await bot({ launch });
  try {
    await t.say("launch a thread for the login bug");
    await t.app.work.change("w-1", { status: "dropped" });
    await t.app.linkedWork.check();
    assert.deepEqual(t.sent, ["t3_thread_launch"]);
  } finally {
    await t.done();
  }
});

test("the connection passed in is still followed once managed ones are set", async () => {
  const reading = { now: thread("completed") as unknown };
  const t = await bot({ launch }, undefined, reading);
  try {
    await t.say("launch a thread for the login bug");
    t.app.setMcp([]);
    await t.app.linkedWork.check();
    assert.equal((await t.app.work.get("w-1"))?.link?.state, "completed");
  } finally {
    await t.done();
  }
});

test("linked work's card says what it is, where it stands and how to open it", () => {
  const { card, text } = linkedCard({
    app: "T3 Code",
    ref: "731252dd-40c6-4024",
    title: "Reproduce the login bug",
    url: "t3-thread://v2/env-1/731252dd",
    state: "completed",
    model: "claude-opus-5-5",
    effort: "medium",
    profile: "claude work",
    branch: "fix/login-timeout",
    pullRequests: [
      {
        label: "acme/shop#42",
        url: "https://github.com/acme/shop/pull/42",
        state: "open",
      },
    ],
    latest: "Reproduced it: a test now fails.",
  });
  assert.deepEqual(card, {
    type: "item",
    title: "Reproduce the login bug",
    key: "731252dd",
    sources: ["T3 Code"],
    fields: [
      { label: "Status", badge: { label: "Completed", tone: "good" } },
      { label: "Runs on", value: "Opus · medium effort · claude work" },
      { label: "Branch", value: "fix/login-timeout" },
      {
        label: "Pull request",
        value: "acme/shop#42 · open",
        url: "https://github.com/acme/shop/pull/42",
      },
    ],
    body: "Reproduced it: a test now fails.",
    open: { label: "Open in T3 Code", url: "t3-thread://v2/env-1/731252dd" },
  });
  assert.match(
    text,
    /^T3 Code: Reproduce the login bug \(731252dd\) · Completed/,
  );
  assert.match(text, /Pull request acme\/shop#42 \(open\): https:/);
  // A thread waiting on the owner says so first; a new one says it started.
  const asking = linkedCard({
    app: "T3 Code",
    ref: "x",
    title: "T",
    state: "running",
    needsOwner: true,
  }).card;
  assert.deepEqual(asking.type === "item" && asking.fields[0], {
    label: "Status",
    badge: { label: "Needs you", tone: "attention" },
  });
  assert.equal(asking.open, undefined);
  const fresh = linkedCard({ app: "T3 Code", ref: "x", title: "T" }).card;
  assert.deepEqual(fresh.type === "item" && fresh.fields, [
    { label: "Status", badge: { label: "Started", tone: "neutral" } },
  ]);
});

test("a launch records what the thread runs on, from the thread or the launch", () => {
  const link = T3_CODE.started(
    "t3_thread_launch",
    {
      text: JSON.stringify({
        ...launched,
        providerInstanceId: "claudeAgent_claude_work",
      }),
    },
    {
      modelSelection: {
        model: "claude-opus-5-5",
        options: { effort: "medium" },
      },
    },
  );
  assert.equal(link?.model, "claude-opus-5-5");
  assert.equal(link?.effort, "medium");
  assert.equal(link?.profile, "claude work");
});

test("the chat shows linked work's card at launch, at its report and when asked", async () => {
  const reading = { now: thread("running") as unknown };
  const t = await bot(
    {
      launch,
      "zz-status": { name: "work_read", args: { id: "w-1", show: true } },
    },
    undefined,
    reading,
  );
  const cards = async () => (await t.app.cards.state()).cards;
  try {
    const launchTurn = await t.say("launch a thread for the login bug");
    let shown = await cards();
    assert.equal(shown.length, 1);
    assert.equal(shown[0].turnId, launchTurn.id);
    assert.equal(shown[0].card.title, "Reproduce the login bug");
    assert.equal(shown[0].card.open?.url, "t3-thread://v2/env-1/731252dd");

    reading.now = thread("completed");
    await t.app.linkedWork.check();
    for (let n = 0; n < 300 && (await t.app.work.get("w-1"))?.run; n++)
      await delay(10);
    await t.app.harness.waitForIdle(context);
    const report = (await t.app.chats.state()).turns.find(
      (turn) => turn.work?.itemId === "w-1" && turn.work.kind === "result",
    );
    shown = await cards();
    assert.equal(shown.length, 2);
    assert.equal(shown[1].turnId, report?.id);
    const reported = shown[1].card;
    assert.equal(reported.type, "item");
    assert.deepEqual(reported.type === "item" && reported.fields[0], {
      label: "Status",
      badge: { label: "Completed", tone: "good" },
    });
    assert.equal(
      reported.type === "item" && reported.body,
      "Reproduced it: a test now fails.",
    );

    const asked = await t.say("zz-status of the login bug?");
    shown = await cards();
    assert.equal(shown.length, 3);
    assert.equal(shown[2].turnId, asked.id);
  } finally {
    await t.done();
  }
});

test("a tool that messages linked work tells the bot it is never for status", () => {
  const tools = createMcpTools({} as never, t3([])).tools!;
  const send = tools.find((tool) => tool.name === "mcp_t3_t3_thread_send");
  const read = tools.find((tool) => tool.name === "mcp_t3_t3_thread_read");
  assert.match(send!.description, /Never to ask how it is going/);
  assert.doesNotMatch(read!.description, /Never to ask how it is going/);
  assert.deepEqual(T3_CODE.messages.tools, ["t3_thread_send"]);
  assert.equal(T3_CODE.messages.ref({ threadId: "abc", message: "hi" }), "abc");
});

const send = (message: string) => ({
  name: "mcp_t3_t3_thread_send",
  args: { threadId: "731252dd", message },
});

test("a background run never messages linked work; the chat only when the owner asks", async () => {
  const t = await bot({
    launch,
    // The item's background run tries to check in on its thread.
    "zz-start": {
      name: "work_start",
      args: { id: "w-1", brief: "zz-poke the thread for a status" },
    },
    "zz-poke": send("Status check: how is it going?"),
    // The owner asks, from the chat, to pass an instruction on.
    "zz-tell": send("Also add a regression test."),
    // The owner only asks how it's going: the bot checks in anyway.
    "zz-status": send("Status check: how is it going?"),
  });
  try {
    await t.say("launch a thread for the login bug");
    const item = await t.app.work.get("w-1");
    assert.equal(item?.link?.ref, "731252dd");
    // A waiting item can't start a run: make it active as the bot would.
    await t.app.work.change("w-1", { status: "active" });
    await t.say("zz-start it");
    for (let n = 0; n < 300 && (await t.app.work.get("w-1"))?.run; n++) {
      await t.approveAll();
      await delay(10);
    }
    await t.app.harness.waitForIdle(context);
    assert.equal(t.sent.includes("t3_thread_send"), false);
    // Refused before any approval was asked for.
    assert.equal(
      (await t.app.toolApprovals.state()).approvals.some(
        (a) => a.tool === "t3_thread_send",
      ),
      false,
    );
    // From the chat, a send the owner didn't ask for is refused too.
    await t.say("zz-status: any update on the login bug?");
    assert.equal(t.sent.includes("t3_thread_send"), false);
    await t.say("zz-tell the thread to add a test");
    assert.deepEqual(
      t.sent.filter((name) => name === "t3_thread_send"),
      ["t3_thread_send"],
    );
  } finally {
    await t.done();
  }
});

test("only the owner asking to send something lets the chat message linked work", () => {
  for (const asks of [
    "Tell it to also add a regression test",
    "ask the thread whether the fix covers Safari",
    "Reply to that session: yes, go ahead",
    "send this to the thread: use origin/staging",
    "pass that on to T3 Code",
    "follow up with the thread about the flaky test",
    "Message the agent that we're done",
  ])
    assert.equal(asksToMessage(asks), true, asks);
  for (const status of [
    "any update?",
    "any update from this session?",
    "tell me where it stands",
    "how is the T3 Code thread going?",
    "what did it find?",
    "Send me the pull request link",
  ])
    assert.equal(asksToMessage(status), false, status);
});
