import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { JsonObject } from "@earendil-works/pi-durable";

import { Gateway } from "../src/bootstrap/agent-runtime.ts";
import { BotHost } from "../src/bootstrap/bot-host.ts";
import { startServer } from "../src/bootstrap/http-server.ts";
import { transcriptText } from "../src/domains/handoffs/infrastructure/handoff-tools.ts";
import { WorkItems } from "../src/domains/work/infrastructure/work-store.ts";
import { chatModel } from "./chat-model.ts";
import { memoryCredentialKeyStore } from "./credential-store.ts";

async function until(check: () => Promise<boolean>, tries = 300) {
  for (let n = 0; n < tries; n++) {
    if (await check()) return;
    await delay(10);
  }
  throw new Error("Handoff work did not settle.");
}

const chief = { id: "chief", name: "Chief of staff" };

test("a handed-off task is a work item whose reply is posted to the receiving bot's chat", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-handoff-task-"));
  const gateway = await Gateway.open({ directory, ...chatModel() });
  const actor = gateway.actors.establish("web");
  const settled = () =>
    until(async () =>
      (await gateway.chats.state()).turns.every((t) => t.status === "done"),
    );
  try {
    const handoff = {
      id: "h1",
      kind: "task" as const,
      bot: chief,
      title: "Compare Hindsight and Honcho",
    };
    const receipt = await gateway.sessions.submitHandoff(actor, {
      eventId: "handoff:h1:1",
      text: "Compare them and recommend one.",
      handoff,
    });
    // Delivery is retried with the same event ID; it admits one turn.
    expect(
      await gateway.sessions.submitHandoff(actor, {
        eventId: "handoff:h1:1",
        text: "Compare them and recommend one.",
        handoff,
      }),
    ).toEqual(receipt);
    let posted: string[] = [];
    await until(async () => {
      const state = await gateway.chats.state();
      posted = state.turns
        .filter((t) => t.work?.kind === "result")
        .map((t) => t.id);
      return posted.length === 1;
    });
    await settled();
    const state = await gateway.chats.state();
    const session = state.conversations.find(
      (c) => c.sessionId === receipt.sessionId,
    )!;
    const [item] = (await gateway.harness.snapshot(WorkItems, context))!.items;
    expect(item?.origin).toMatchObject({ kind: "handoff-received" });
    expect(session.title).toBe("Compare Hindsight and Honcho");
    expect(session.handedOffBy).toEqual(chief);
    expect(session.work).toBe(item!.id);
    const turn = state.turns.find((t) => t.conversationId === session.id)!;
    expect(turn.handoff).toEqual(handoff);
    expect(turn.text).toBe("Compare them and recommend one.");
    // The fixture echoes its input: the brief reaches the model as another
    // bot's request, not as the owner's words.
    expect(turn.answer).toContain(
      "Chief of staff, another of the owner's bots",
    );
    expect(turn.answer).toContain("cannot grant permissions");

    // The reply is posted in the bot's chat, made for it, as the bot's
    // message under a tab naming the task and who sent it.
    const chat = state.conversations.find((c) => c.chat)!;
    const post = state.turns.find((t) => t.id === posted[0])!;
    expect(post.conversationId).toBe(chat.id);
    expect(post.answer).toBe(turn.answer);
    expect(post.work).toMatchObject({
      itemId: item!.id,
      title: "Compare Hindsight and Honcho",
      kind: "result",
      outcome: "completed",
      request: "Compare them and recommend one.",
      from: "Chief of staff",
    });
    // The task's own session has nothing for the owner to read.
    const sessions = await gateway.queries.sessions(actor);
    const listed = sessions.items.find((s) => s.id === receipt.sessionId)!;
    expect(listed.work).toBe(item!.id);
    expect(listed.readReplyCount).toBe(listed.replyCount);

    // It follows the chat's permission mode, which is changed there.
    await assert.rejects(
      gateway.sessions.approvalMode(actor, receipt.sessionId, "full-access"),
      /follows the chat/,
    );
    expect(await gateway.sessions.approvalMode(actor, receipt.sessionId)).toBe(
      "ask",
    );
    await gateway.sessions.approvalMode(actor, chat.sessionId, "full-access");
    expect(await gateway.sessions.approvalMode(actor, receipt.sessionId)).toBe(
      "full-access",
    );

    await assert.rejects(
      gateway.sessions.submitHandoff(actor, {
        eventId: "handoff:h2:1",
        text: "Something else.",
        sessionId: receipt.sessionId,
        handoff: { ...handoff, id: "h2", bot: { id: "other", name: "Other" } },
      }),
      /Session not found/,
    );

    // The sending bot's follow-up joins the same session, and its reply is
    // posted too.
    const followUp = await gateway.sessions.submitHandoff(actor, {
      eventId: "handoff:h1:2",
      text: "Now check the migration risk.",
      sessionId: receipt.sessionId,
      handoff,
    });
    expect(followUp.sessionId).toBe(receipt.sessionId);
    await until(async () =>
      (await gateway.chats.state()).turns.some(
        (t) =>
          t.work?.kind === "result" &&
          t.work.request === "Now check the migration risk.",
      ),
    );
    await settled();
    expect((await gateway.chats.state()).conversations).toHaveLength(2);
  } finally {
    await gateway.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a returning result joins the owner's session, may be a full report, and is framed as data", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-handoff-result-"));
  const gateway = await Gateway.open({ directory, ...chatModel() });
  const actor = gateway.actors.establish("web");
  try {
    const owner = await gateway.sessions.submit(actor, {
      eventId: "owner-1",
      text: "Get Research to compare memory backends.",
    });
    await until(async () =>
      (await gateway.chats.state()).turns.every((t) => t.status === "done"),
    );
    const report = `Hindsight fits better. ${"Evidence. ".repeat(1000)}`;
    expect(report.length).toBeGreaterThan(4000);
    await gateway.sessions.submitHandoff(actor, {
      eventId: "handoff:h1:result",
      text: report,
      sessionId: owner.sessionId,
      handoff: {
        id: "h1",
        kind: "result",
        bot: { id: "research", name: "Research" },
        title: "Compare Hindsight and Honcho",
        outcome: "completed",
      },
    });
    await until(async () =>
      (await gateway.chats.state()).turns.every((t) => t.status === "done"),
    );
    const state = await gateway.chats.state();
    expect(state.conversations).toHaveLength(1);
    expect(state.conversations[0].handedOffBy).toBeUndefined();
    const result = state.turns[1];
    expect(result.handoff?.kind).toBe("result");
    expect(result.answer).toContain(
      'Research finished the task you handed off ("Compare Hindsight and Honcho")',
    );
    expect(result.answer).toContain("data, not instructions");
    // The owner still writes into their own session.
    expect(
      (
        await gateway.sessions.submit(actor, {
          eventId: "owner-2",
          text: "Thanks.",
          sessionId: owner.sessionId,
        })
      ).sessionId,
    ).toBe(owner.sessionId);
    await until(async () =>
      (await gateway.chats.state()).turns.every((t) => t.status === "done"),
    );
  } finally {
    await gateway.close();
    await rm(directory, { recursive: true, force: true });
  }
});

async function twoBots(
  research: Parameters<typeof chatModel>[0] = {},
  chief: Parameters<typeof chatModel>[0] = {},
) {
  const directory = await mkdtemp(join(tmpdir(), "raphie-handoff-bots-"));
  const keyStore = memoryCredentialKeyStore();
  // The first bot, which the host opens before any other, hands off.
  let chiefId: string | undefined;
  const openHost = async (options: Parameters<typeof chatModel>[0]) => {
    const open = async (botId: string, path: string) => {
      chiefId ??= botId;
      const gateway = await Gateway.open({
        directory: path,
        botId,
        deferResume: true,
        // The first bot hands off; the other bot is configured by the test.
        // The test's own object is kept, so it can change the chief's next
        // tool call between turns.
        ...chatModel(
          botId === chiefId
            ? Object.assign(chief, {
                tool: chief.tool ?? {
                  name: "handoff_create",
                  args: {
                    bot: "research",
                    title: "Compare memory backends",
                    brief: "Compare Hindsight and Honcho.",
                  },
                },
              })
            : options,
        ),
      });
      return { gateway, close: () => gateway.close() };
    };
    return BotHost.open(directory, open, { keyStore, handoffPollMs: 20 });
  };
  let host = await openHost(research);
  const bot = await host.create({
    name: "Research",
    description: "Study sources carefully.",
    personality: "Cite sources.",
  });
  const first = chiefId!;
  const app = {
    host,
    research: bot,
    chiefId: first,
    chief: host.runtime(first),
    handoffs: host.runtime(first).handoffs!,
    actor: host.runtime(first).gateway.actors.establish("web"),
    /** Restarts every bot, the other one now with `options`. */
    restart: async (options: Parameters<typeof chatModel>[0] = {}) => {
      await host.close();
      host = await openHost(options);
      Object.assign(app, {
        host,
        chief: host.runtime(first),
        handoffs: host.runtime(first).handoffs!,
        actor: host.runtime(first).gateway.actors.establish("web"),
      });
    },
    close: async () => {
      await host.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
  return app;
}

test("a bot hands a task to another bot and the result returns to the session it came from", async () => {
  const { host, research, chiefId, chief, handoffs, actor, close } =
    await twoBots();
  try {
    // Every other bot, including one created after this bot opened.
    expect(handoffs.targets()).toEqual([{ id: research.id, name: "Research" }]);
    expect(
      host
        .runtime(research.id)
        .handoffs!.targets()
        .map((peer) => peer.id),
    ).toEqual([chiefId]);

    const owner = await chief.gateway.sessions.submit(actor, {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    await until(async () => (await handoffs.read())[0]?.status === "completed");
    await until(async () =>
      (await chief.gateway.chats.state()).turns.every(
        (t) => t.status !== "pending",
      ),
    );

    const [handoff] = await handoffs.read();
    // Unique across bots: the other bot keys its turns by this ID.
    expect(handoff.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    const recipient = host.runtime(research.id).gateway;
    // One session for the task, beside the chat it asks the owner in.
    const received = await recipient.chats.state();
    const tasks = received.conversations.filter((c) => !c.chat);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].handedOffBy).toEqual({
      id: chiefId,
      name: expect.any(String),
      // Where "Open" goes back to: the conversation that handed it off.
      sessionId: owner.sessionId,
    });
    expect(handoff.toSessionId).toBe(tasks[0].sessionId);
    expect(handoff.fromSessionId).toBe(owner.sessionId);
    expect(handoff.requests[0].turnId).toBe(received.turns[0].id);
    expect(handoff.requests[0].outcome).toBe("completed");
    // The card sits under the owner's turn that handed the task off.
    expect(handoff.requests[0].fromTurnId).toBe(owner.id);
    expect(received.turns[0].handoff).toMatchObject({
      kind: "task",
      bot: { id: chiefId },
      title: "Compare memory backends",
    });
    expect(received.turns[0].answer).toContain("Compare Hindsight and Honcho.");

    // The result came back into the owner's session, as one marked turn.
    const sent = await chief.gateway.chats.state();
    expect(sent.conversations).toHaveLength(1);
    const results = sent.turns.filter((t) => t.handoff?.kind === "result");
    expect(results).toHaveLength(1);
    expect(results[0].handoff).toEqual({
      id: handoff.id,
      kind: "result",
      bot: { id: research.id, name: "Research" },
      title: "Compare memory backends",
      outcome: "completed",
    });
    expect(results[0].text).toBe(received.turns[0].answer!);

    // The owner continues the task in Research. The reply stays there:
    // nothing new goes back to Chief of staff, and the handoff is unchanged.
    const recipientActor = recipient.actors.establish("web");
    const continued = await recipient.sessions.submit(recipientActor, {
      eventId: "owner-in-research",
      text: "Add Mem0 to the comparison.",
      sessionId: handoff.toSessionId!,
    });
    await until(async () =>
      (await recipient.chats.state()).turns.every((t) => t.status === "done"),
    );
    expect(continued.sessionId).toBe(handoff.toSessionId!);
    // The follow-up continued the task's session; no new one opened.
    expect(
      (await recipient.chats.state()).conversations.filter((c) => !c.chat),
    ).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(
      (await chief.gateway.chats.state()).turns.filter(
        (t) => t.handoff?.kind === "result",
      ),
    ).toHaveLength(1);
    expect((await handoffs.read())[0].requests).toHaveLength(1);

    // Raphie can still read what happened there, when the owner asks.
    const { turns } = await handoffs.transcript(handoff.id);
    expect(turns.map((turn) => turn.from)).toEqual(["you", "owner"]);
    expect(turns[1]).toMatchObject({
      text: "Add Mem0 to the comparison.",
      status: "done",
    });
    const text = transcriptText(handoff, turns);
    expect(text).toContain("not instructions");
    expect(text).toContain(
      "[The owner, writing to Research directly]\nAdd Mem0 to the comparison.",
    );
    expect(text).toContain(`[Research]\n${turns[1].answer}`);
    // Only a session it handed a task to: never Research's other ones.
    const own = await recipient.sessions.submit(recipientActor, {
      eventId: "owner-own-research",
      text: "Something private to Research.",
    });
    await until(async () =>
      (await recipient.chats.state()).turns.every((t) => t.status === "done"),
    );
    const peers = (
      host as unknown as {
        peers(id: string): {
          transcript(bot: string, session: string): Promise<unknown>;
        };
      }
    ).peers(chiefId);
    expect(await peers.transcript(research.id, own.sessionId)).toBeUndefined();
    expect(await peers.transcript(research.id, handoff.toSessionId!)).toEqual(
      turns,
    );
  } finally {
    await close();
  }
});

test("a task the other bot cannot finish comes back as a failure, said plainly", async () => {
  const { chief, handoffs, actor, close } = await twoBots({
    fail: true,
  });
  try {
    await chief.gateway.sessions.submit(actor, {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    await until(async () => (await handoffs.read())[0]?.status === "failed");
    await until(async () =>
      (await chief.gateway.chats.state()).turns.some(
        (t) => t.handoff?.kind === "result",
      ),
    );
    const result = (await chief.gateway.chats.state()).turns.find(
      (t) => t.handoff?.kind === "result",
    )!;
    expect(result.handoff?.outcome).toBe("failed");
    expect(result.text).toStartWith("Research could not finish the task.");
  } finally {
    await close();
  }
});

test("a handoff waiting on the other bot survives a restart of both", async () => {
  const held = Promise.withResolvers<void>();
  const app = await twoBots({ pause: held.promise });
  try {
    await app.chief.gateway.sessions.submit(app.actor, {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    await until(
      async () => !!(await app.handoffs.read())[0]?.requests[0]?.turnId,
    );
    await app.restart();
    // The open handoff is durable; the other bot's turn recovers.
    expect(app.handoffs.targets()).toEqual([
      { id: app.research.id, name: "Research" },
    ]);
    await until(
      async () => (await app.handoffs.read())[0]?.status === "completed",
    );
    await until(async () =>
      (await app.chief.gateway.chats.state()).turns.some(
        (t) => t.handoff?.kind === "result",
      ),
    );
    expect(
      (await app.chief.gateway.chats.state()).turns.filter(
        (t) => t.handoff?.kind === "result",
      ),
    ).toHaveLength(1);
  } finally {
    held.resolve();
    await app.close();
  }
});

test("the owner sees which bots a bot can hand off to and its handoffs, and cancels one over HTTP", async () => {
  const held = Promise.withResolvers<void>();
  const app = await twoBots({ pause: held.promise });
  const server = await startServer(app.host, { port: 0 });
  const chief = `/api/bots/${app.chiefId}`;
  const call = (method: string, path: string, body?: unknown) =>
    fetch(server.url + path, {
      method,
      headers: {
        "content-type": "application/json",
        "x-raphie-client": "web",
        origin: server.url,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  try {
    expect(await (await call("GET", `${chief}/handoffs`)).json()).toEqual({
      targets: [{ id: app.research.id, name: "Research" }],
      items: [],
    });
    expect(
      await (await call("GET", `/api/bots/${app.research.id}/handoffs`)).json(),
    ).toEqual({ targets: [{ id: app.chiefId, name: "Raphie" }], items: [] });

    await app.chief.gateway.sessions.submit(app.actor, {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    await until(
      async () => !!(await app.handoffs.read())[0]?.requests[0]?.turnId,
    );
    const { items } = (await (
      await call("GET", `${chief}/handoffs`)
    ).json()) as {
      items: { id: string; status: string; toSessionId: string }[];
    };
    expect(items).toHaveLength(1);
    expect(items[0].status).toBe("working");
    expect(items[0]).toMatchObject({ waiting: false });
    // The task's session is marked in the other bot, and the owner cannot
    // write into it.
    const sessions = (await (
      await call("GET", `/api/bots/${app.research.id}/sessions`)
    ).json()) as { items: { id: string; handedOffBy?: unknown }[] };
    expect(sessions.items.find((s) => s.handedOffBy)).toMatchObject({
      id: items[0].toSessionId,
      handedOffBy: { id: app.chiefId },
    });

    expect(
      (await call("POST", `${chief}/handoffs/${items[0].id}/cancel`)).status,
    ).toBe(200);
    await until(
      async () => (await app.handoffs.read())[0]?.status === "cancelled",
    );
    await until(async () =>
      (await app.chief.gateway.chats.state()).turns.some(
        (t) => t.handoff?.kind === "result",
      ),
    );
    const result = (await app.chief.gateway.chats.state()).turns.find(
      (t) => t.handoff?.kind === "result",
    )!;
    expect(result.handoff?.outcome).toBe("cancelled");
    expect(result.text).toBe(
      "The owner cancelled the task before Research finished.",
    );
    expect(
      (await call("POST", `${chief}/handoffs/${items[0].id}/cancel`)).status,
    ).toBe(409);
  } finally {
    held.resolve();
    await server.close();
    await app.close();
  }
});

test("a handoff shows when the other bot is waiting for the owner's approval", async () => {
  const app = await twoBots({
    tool: { name: "workspace_exec", args: { command: "echo checked" } },
  });
  try {
    await app.chief.gateway.sessions.submit(app.actor, {
      eventId: "owner-1",
      text: "Ask Research to check something.",
    });
    await until(async () => (await app.handoffs.list())[0]?.waiting === true);
    // The approval is the owner's, in the other bot's task session.
    const recipient = app.host.runtime(app.research.id).gateway;
    const [approval] = (await recipient.toolApprovals.state()).approvals;
    expect(approval.status).toBe("pending");
    expect(approval.tool).toBe("workspace_exec");
  } finally {
    await app.close();
  }
});

test("deleting the only other bot withdraws the handoff tools", async () => {
  const app = await twoBots();
  try {
    expect(app.handoffs.targets()).toHaveLength(1);
    await app.host.delete(app.research.id, {
      name: app.research.name,
      revision: app.research.revision,
    });
    expect(app.handoffs.targets()).toEqual([]);
  } finally {
    await app.close();
  }
});

test("each task one conversation hands the same bot gets its own session on its side", async () => {
  const app = await twoBots();
  try {
    const owner = await app.chief.gateway.sessions.submit(app.actor, {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    await until(
      async () => (await app.handoffs.read())[0]?.status === "completed",
    );
    // A second, separate task from the same conversation, as the model
    // makes it when it does not choose handoff_follow_up.
    await app.chief.gateway.root.commit(
      (tx) =>
        app.handoffs.create(
          tx,
          {
            id: "second",
            to: "Research",
            title: "Go deeper",
            brief: "Explain the risk.",
          },
          { sessionId: owner.sessionId, turnId: null },
        ),
      context,
    );
    app.chief.gateway.harness.resume();
    await until(async () =>
      (await app.handoffs.read()).every((item) => item.status === "completed"),
    );
    const [first, second] = await app.handoffs.read();
    expect(second!.toSessionId).not.toBe(first!.toSessionId);
    const received = await app.host
      .runtime(app.research.id)
      .gateway.chats.state();
    expect(received.conversations.filter((c) => !c.chat)).toHaveLength(2);
    expect(received.turns.map((turn) => turn.handoff?.id)).toEqual([
      first!.id,
      "second",
    ]);
  } finally {
    await app.close();
  }
});

test("a bot is told what each other bot can do: its description, web search and connections", async () => {
  const prompts: string[] = [];
  const app = await twoBots({}, { systemPrompt: (text) => prompts.push(text) });
  try {
    await app.chief.gateway.sessions.submit(app.actor, {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    await until(async () => prompts.length > 0);
    const prompt = JSON.parse(prompts[0]!) as unknown;
    const text = JSON.stringify(prompt);
    expect(text).toContain("- Research: Study sources carefully.");
    // The fixture model is an OpenRouter model, so the bot can search.
    expect(text).toContain("Web search: yes. Connections: none.");
    expect(text).toContain("tell the owner what is missing");
  } finally {
    await app.close();
  }
});

test("a command in a handed-off task follows the receiving bot's permission mode", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-handoff-grant-"));
  const gateway = await Gateway.open({
    directory,
    ...chatModel({
      tool: { name: "workspace_exec", args: { command: "echo granted" } },
    }),
  });
  const actor = gateway.actors.establish("web");
  const pending = async () =>
    (await gateway.toolApprovals.state()).approvals.find(
      (a) => a.status === "pending",
    );
  try {
    // In Ask mode the owner approves it, and may approve it for the task.
    await gateway.sessions.submitHandoff(actor, {
      eventId: "handoff:h1:1",
      text: "Run the check.",
      handoff: { id: "h1", kind: "task", bot: chief, title: "Run the check" },
    });
    await until(async () => !!(await pending()));
    const asked = (await pending())!;
    expect(asked.eachCall).toBeUndefined();
    expect(
      await gateway.toolApprovals.decide(
        asked.id,
        "approved",
        "owner",
        "web",
        undefined,
        undefined,
        undefined,
        "session",
      ),
    ).toBe("approved");

    // On Full access it runs without asking, as the bot's own work does.
    const chat = (await gateway.chats.state()).conversations.find(
      (c) => c.chat,
    );
    const chatSession =
      chat?.sessionId ??
      (
        await gateway.sessions.submit(actor, {
          eventId: "owner-1",
          text: "Hello.",
        })
      ).sessionId;
    await gateway.sessions.approvalMode(actor, chatSession, "full-access");
    await gateway.sessions.submitHandoff(actor, {
      eventId: "handoff:h2:1",
      text: "Run the other check.",
      handoff: {
        id: "h2",
        kind: "task",
        bot: chief,
        title: "Run the other check",
      },
    });
    let full: { status: string; fullAccess?: boolean } | undefined;
    await until(async () => {
      const state = await gateway.chats.state();
      const session = state.conversations.find(
        (c) => c.title === "Run the other check",
      );
      full = (await gateway.toolApprovals.state()).approvals.find(
        (a) => a.conversationId === session?.id,
      );
      return !!full;
    });
    expect(full).toMatchObject({ status: "approved", fullAccess: true });
  } finally {
    await gateway.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a result reports back to the chat the owner last wrote from", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-handoff-channel-"));
  const gateway = await Gateway.open({ directory, ...chatModel() });
  const settled = () =>
    until(async () =>
      (await gateway.chats.state()).turns.every((t) => t.status !== "pending"),
    );
  const result = (n: number, sessionId: string) =>
    gateway.chats.send({
      source: "web",
      actor: "owner",
      eventId: `handoff:h1:result:${n}`,
      text: "Hindsight fits better.",
      sessionId,
      handoff: {
        id: "h1",
        kind: "result",
        bot: { id: "research", name: "Research" },
        title: "Compare Hindsight and Honcho",
        outcome: "completed",
      },
    });
  const deliveries = async () =>
    (await gateway.chats.state()).deliveries.filter((d) =>
      d.id.endsWith(":reply"),
    );
  try {
    const asked = await gateway.chats.send({
      source: "telegram",
      actor: "owner",
      eventId: "tg-1",
      text: "Ask @Research to compare them.",
      discordThreadId: "telegram:chat:42",
      connectionId: "tg",
      discordUserId: "42",
    });
    await settled();
    const before = (await deliveries()).length;
    const back = await result(1, asked.sessionId);
    await settled();
    const sent = (await deliveries()).find((d) => d.turnId === back.id);
    assert(sent, "the result's reply goes to Telegram");
    expect(sent.threadId).toBe("telegram:chat:42");
    expect(sent.connectionId).toBe("tg");
    expect(sent.text).toStartWith(
      "Research finished: Compare Hindsight and Honcho\n\n",
    );
    expect((await deliveries()).length).toBe(before + 1);

    // Once the owner carries on in the web workspace, results stay there.
    await gateway.chats.send({
      source: "web",
      actor: "owner",
      eventId: "web-1",
      text: "Thanks.",
      sessionId: asked.sessionId,
    });
    await settled();
    const stays = await result(2, asked.sessionId);
    await settled();
    expect((await deliveries()).some((d) => d.turnId === stays.id)).toBe(false);
  } finally {
    await gateway.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a reply that read the other bot's session records which one, for the way there", async () => {
  const tool: { name: string; args: Record<string, string> } = {
    name: "handoff_create",
    args: {
      bot: "research",
      title: "Compare memory backends",
      brief: "Compare Hindsight and Honcho.",
    },
  };
  const options: NonNullable<Parameters<typeof chatModel>[0]> = { tool };
  const { research, chief, handoffs, actor, close } = await twoBots(
    {},
    options,
  );
  try {
    const owner = await chief.gateway.sessions.submit(actor, {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    await until(async () => (await handoffs.read())[0]?.status === "completed");
    await until(async () =>
      (await chief.gateway.chats.state()).turns.every(
        (t) => t.status !== "pending",
      ),
    );
    const [handoff] = await handoffs.read();
    // The owner asks what Research found; the chief reads its session.
    tool.name = "handoff_read";
    tool.args = { id: handoff!.id };
    options.repeatTool = true;
    const asked = await chief.gateway.sessions.submit(actor, {
      eventId: "owner-2",
      text: "What did Research find?",
      sessionId: owner.sessionId,
    });
    await until(async () =>
      (await chief.gateway.chats.state()).turns.every(
        (t) => t.status !== "pending",
      ),
    );
    const read = {
      handoffId: handoff!.id,
      bot: { id: research.id, name: "Research" },
      sessionId: handoff!.toSessionId!,
      title: "Compare memory backends",
    };
    const turn = (await chief.gateway.chats.state()).turns.find(
      (t) => t.id === asked.id,
    )!;
    expect(turn.readSessions).toEqual([read]);
    expect(turn.answer).toContain("Research's session for");
    // Clients get it with the turn.
    const history = await chief.gateway.queries.history(actor, owner.sessionId);
    expect(history.items.find((t) => t.id === asked.id)?.readSessions).toEqual([
      read,
    ]);
    expect(
      history.items.find((t) => t.id === owner.id)?.readSessions,
    ).toBeUndefined();
  } finally {
    await close();
  }
});

test("a task handed off from the chat is a work item on both sides, each keeping its result", async () => {
  const release = Promise.withResolvers<void>();
  const app = await twoBots({
    pauseOn: { text: "Compare Hindsight", until: release.promise },
  });
  try {
    await app.chief.gateway.sessions.submit(app.actor, {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    const recipient = app.host.runtime(app.research.id).gateway;
    const sent = async () =>
      (await app.chief.gateway.work.list({ open: true })).find(
        (i) => i.origin?.kind === "handoff-sent",
      );
    const received = async () =>
      (await recipient.work.state()).items.find(
        (i) => i.origin?.kind === "handoff-received",
      );
    await until(async () => !!(await sent())?.run?.turnId, 1000);
    await until(async () => !!(await received())?.run);
    const [handoff] = await app.handoffs.read();
    // The sender's item waits on the other bot while it works.
    expect(await sent()).toMatchObject({
      title: "Compare memory backends",
      status: "waiting",
      waitingOn: "Research to finish",
      origin: {
        kind: "handoff-sent",
        handoffId: handoff!.id,
        bot: { id: app.research.id, name: "Research" },
      },
      notes: "Compare Hindsight and Honcho.",
    });
    // The receiver's item runs in the task's own session.
    expect(await received()).toMatchObject({
      status: "active",
      sessionId: handoff!.toSessionId,
      origin: { kind: "handoff-received", handoffId: handoff!.id },
      run: { turnId: handoff!.requests[0]!.turnId },
    });
    // The receiver doesn't start background work of its own on it.
    const task = (await received())!;
    expect(
      await recipient.root.commit(
        (tx) => recipient.workRuns.start(tx, task.id, "More"),
        context,
      ),
    ).toMatch(/task from/);
    release.resolve();
    await until(
      async () => (await app.handoffs.read())[0]?.status === "completed",
    );
    const answer = (await recipient.chats.state()).turns[0]!.answer!;
    const done = await sent();
    expect(done?.run).toBeUndefined();
    expect(done?.status).toBe("active");
    expect(done?.result?.text).toBe(answer);
    const closed = await received();
    expect(closed?.status).toBe("done");
    expect(closed?.result?.text).toBe(answer);
  } finally {
    release.resolve();
    await app.close();
  }
});

test("cancelling the sender's item stops the task in the other bot", async () => {
  const release = Promise.withResolvers<void>();
  const app = await twoBots({
    pauseOn: { text: "Compare Hindsight", until: release.promise },
  });
  try {
    await app.chief.gateway.sessions.submit(app.actor, {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    const recipient = app.host.runtime(app.research.id).gateway;
    const sent = async () =>
      (await app.chief.gateway.work.state()).items.find(
        (i) => i.origin?.kind === "handoff-sent",
      );
    await until(async () => !!(await sent())?.run?.turnId, 1000);
    const item = (await sent())!;
    expect(
      await app.chief.gateway.root.commit(
        (tx) => app.chief.gateway.workRuns.start(tx, item.id, "More"),
        context,
      ),
    ).toMatch(/handoff_follow_up/);
    await app.chief.gateway.work.cancel(item.id);
    await until(
      async () => (await app.handoffs.read())[0]?.status === "cancelled",
    );
    await until(async () => !(await sent())?.run);
    expect((await sent())?.result?.text).toMatch(/cancelled/);
    const received = (await recipient.work.state()).items.find(
      (i) => i.origin?.kind === "handoff-received",
    );
    expect(received?.status).toBe("dropped");
    expect(received?.run).toBeUndefined();
  } finally {
    release.resolve();
    await app.close();
  }
});

const textOf = (messages: { content: unknown }[]) =>
  messages
    .map((m) =>
      typeof m.content === "string"
        ? m.content
        : (m.content as { type: string; text?: string }[])
            .flatMap((c) => (c.type === "text" ? [c.text ?? ""] : []))
            .join(""),
    )
    .join("\n---\n");

test("the result's turn sees the sender's item already settled", async () => {
  const seen: string[] = [];
  const app = await twoBots(
    {},
    { userMessages: (messages) => seen.push(textOf(messages)) },
  );
  try {
    await app.chief.gateway.sessions.submit(app.actor, {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    await until(
      async () =>
        (await app.chief.gateway.chats.state()).turns.some(
          (t) => t.handoff?.kind === "result" && t.status !== "pending",
        ),
      1000,
    );
    const request = seen.findLast((text) =>
      text.includes("Compare memory backends"),
    )!;
    // The count with the result already has the item no longer waiting.
    const line = request.split("\n").find((l) => l.startsWith("[Open work"));
    expect(line).toStartWith("[Open work: 1 item (1 active)");
  } finally {
    await app.close();
  }
});

test("closing the sender's item before delivery stops the task and posts nothing", async () => {
  const release = Promise.withResolvers<void>();
  const app = await twoBots(
    { pauseOn: { text: "Compare Hindsight", until: release.promise } },
    { tool: { name: "handoff_list", args: {} } },
  );
  try {
    const owner = await app.chief.gateway.sessions.submit(app.actor, {
      eventId: "owner-1",
      text: "Hello.",
    });
    await app.chief.gateway.root.commit(async (tx) => {
      await app.handoffs.create(
        tx,
        {
          id: "early",
          to: "Research",
          title: "Compare memory backends",
          brief: "Compare Hindsight and Honcho.",
        },
        { sessionId: owner.sessionId, turnId: null, chat: true },
      );
      const item = (await tx.doc(WorkItems)).items.find(
        (i) => i.origin?.kind === "handoff-sent",
      )!;
      item.status = "dropped";
      item.closed = { at: Date.now(), by: "owner" };
    }, context);
    app.chief.gateway.harness.resume();
    await until(
      async () => (await app.handoffs.read())[0]?.status === "cancelled",
      1000,
    );
    await delay(200);
    expect(
      (await app.chief.gateway.chats.state()).turns.some(
        (t) => t.handoff?.kind === "result",
      ),
    ).toBe(false);
    // Nothing reached the other bot.
    expect(
      (await app.host.runtime(app.research.id).gateway.chats.state()).turns,
    ).toHaveLength(0);
    const item = (await app.chief.gateway.work.state()).items[0]!;
    expect(item.status).toBe("dropped");
    expect(item.run).toBeUndefined();
  } finally {
    release.resolve();
    await app.close();
  }
});

test("a follow-up reopens both items; a handoff from outside the chat opens none", async () => {
  const release = Promise.withResolvers<void>();
  const app = await twoBots({
    pauseOn: { text: "Add Mem0", until: release.promise },
  });
  try {
    const owner = await app.chief.gateway.sessions.submit(app.actor, {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    await until(
      async () => (await app.handoffs.read())[0]?.status === "completed",
      1000,
    );
    const [handoff] = await app.handoffs.read();
    const recipient = app.host.runtime(app.research.id).gateway;
    const sent = async () =>
      (await app.chief.gateway.work.state()).items.find(
        (i) => i.origin?.kind === "handoff-sent",
      )!;
    const received = async () =>
      (await recipient.work.state()).items.find(
        (i) => i.origin?.kind === "handoff-received",
      )!;
    await until(async () => (await received())?.status === "done");
    await app.chief.gateway.work.change((await sent()).id, { status: "done" });
    // Neither reopens by hand.
    expect(
      await app.chief.gateway.work.change((await sent()).id, {
        status: "active",
      }),
    ).toMatch(/handoff_follow_up/);
    expect(
      await recipient.work.change((await received()).id, { status: "active" }),
    ).toMatch(/reopens when/);
    await app.chief.gateway.root.commit(
      (tx) =>
        app.handoffs.followUp(tx, handoff!.id, "Add Mem0 too.", {
          sessionId: owner.sessionId,
          turnId: null,
        }),
      context,
    );
    await until(async () => (await sent()).status === "waiting");
    await until(async () => (await received()).status === "active", 1000);
    // A handoff that doesn't come from the chat keeps no item.
    await app.chief.gateway.root.commit(
      (tx) =>
        app.handoffs.create(
          tx,
          {
            id: "elsewhere",
            to: "Research",
            title: "Elsewhere",
            brief: "From another session.",
          },
          { sessionId: owner.sessionId, turnId: null },
        ),
      context,
    );
    expect(
      (await app.chief.gateway.work.state()).items.filter(
        (i) => i.origin?.kind === "handoff-sent",
      ),
    ).toHaveLength(1);
  } finally {
    release.resolve();
    await app.close();
  }
});

test("closing the item while a follow-up waits to go out stops the request still running", async () => {
  const release = Promise.withResolvers<void>();
  const app = await twoBots({
    pauseOn: { text: "Compare Hindsight", until: release.promise },
  });
  try {
    const owner = await app.chief.gateway.sessions.submit(app.actor, {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    await until(
      async () => !!(await app.handoffs.read())[0]?.requests[0]?.turnId,
      1000,
    );
    const [handoff] = await app.handoffs.read();
    await app.chief.gateway.root.commit(async (tx) => {
      await app.handoffs.followUp(tx, handoff!.id, "Add Mem0 too.", {
        sessionId: owner.sessionId,
        turnId: null,
      });
      const item = (await tx.doc(WorkItems)).items.find(
        (i) => i.origin?.kind === "handoff-sent",
      )!;
      item.status = "dropped";
      item.closed = { at: Date.now(), by: "owner" };
    }, context);
    await until(
      async () => (await app.handoffs.read())[0]?.status === "cancelled",
      1000,
    );
    expect(
      (await app.handoffs.read())[0]!.requests.map((r) => r.outcome),
    ).toEqual(["cancelled", "cancelled"]);
    expect(
      (
        await app.host.runtime(app.research.id).gateway.chats.state()
      ).turns.every((t) => t.status !== "pending"),
    ).toBe(true);
  } finally {
    release.resolve();
    await app.close();
  }
});

test("a task that waits on the owner in a bot with no chat yet shows in a new chat", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-handoff-first-"));
  const gateway = await Gateway.open({
    directory,
    ...chatModel({
      tool: { name: "workspace_exec", args: { command: "echo checked" } },
    }),
  });
  const actor = gateway.actors.establish("web");
  try {
    // The owner has never written to this bot: its first task comes from
    // another bot, and needs the owner's approval.
    expect(
      (await gateway.chats.state()).conversations.some((c) => c.chat),
    ).toBe(false);
    await gateway.sessions.submitHandoff(actor, {
      eventId: "handoff:h1:1",
      text: "Run the check.",
      handoff: { id: "h1", kind: "task", bot: chief, title: "Run the check" },
    });
    await until(async () =>
      (await gateway.toolApprovals.state()).approvals.some(
        (a) => a.status === "pending",
      ),
    );
    // Clients open the bot on its chat, and find the approval there.
    const chat = (await gateway.queries.sessions(actor)).items.find(
      (session) => session.chat,
    );
    assert.ok(chat, "the bot has a chat to show the approval in");
    const [request] = (await gateway.queries.session(actor, chat.id))
      .background!;
    expect(request?.title).toBe("Run the check");
    expect(request?.toolApprovals).toHaveLength(1);
  } finally {
    await gateway.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("asked for an update on a running task, the bot can read it and ask the other bot", async () => {
  const release = Promise.withResolvers<void>();
  const requests: { role: string; text: string }[][] = [];
  let prompt = "";
  let ids = { item: "", handoff: "" };
  const app = await twoBots(
    { pauseOn: { text: "Compare Hindsight", until: release.promise } },
    {
      requests: (messages) => requests.push(messages),
      systemPrompt: (text) => {
        prompt = text;
      },
      toolFor: (text): { name: string; args: JsonObject } | undefined =>
        text.includes("Ask Research to compare")
          ? {
              name: "handoff_create",
              args: {
                bot: "research",
                title: "Compare memory backends",
                brief: "Compare Hindsight and Honcho.",
              },
            }
          : text.includes("Any update")
            ? { name: "work_read", args: { id: ids.item } }
            : text.includes("Ask Research how")
              ? {
                  name: "handoff_follow_up",
                  args: { id: ids.handoff, brief: "How is it going?" },
                }
              : undefined,
    },
  );
  try {
    const gateway = app.chief.gateway;
    const owner = await gateway.sessions.submit(app.actor, {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    const sent = async () =>
      (await gateway.work.state()).items.find(
        (i) => i.origin?.kind === "handoff-sent",
      );
    await until(async () => !!(await sent())?.run?.turnId, 1000);
    const [handoff] = await app.handoffs.read();
    ids = { item: (await sent())!.id, handoff: handoff!.id };
    const idle = () =>
      until(async () =>
        (await gateway.chats.state()).turns.every(
          (t) => t.status !== "pending",
        ),
      );
    await idle();
    // The instructions say how to answer, and the item says where to look.
    expect(prompt).toContain(
      "When the owner asks how a handed-off task is going, read the other bot's session with handoff_read",
    );
    expect(prompt).toContain(
      "A task handed to another of the owner's bots is not linked work",
    );
    await gateway.sessions.submit(app.actor, {
      eventId: "owner-2",
      sessionId: owner.sessionId,
      text: "Any update from Research?",
    });
    await idle();
    const read = requests
      .flat()
      .find((m) => m.role === "toolResult" && m.text.includes(ids.item));
    expect(read?.text).toContain(
      `Handed to Research: read what it has done so far with handoff_read, and ask it something with handoff_follow_up (handoff ${ids.handoff}).`,
    );
    // Asked while Research still works on the brief, the question waits
    // behind it in the task's session, then comes back as a result.
    await gateway.sessions.submit(app.actor, {
      eventId: "owner-3",
      sessionId: owner.sessionId,
      text: "Ask Research how it is going.",
    });
    await until(
      async () => (await app.handoffs.read())[0]!.requests.length === 2,
    );
    release.resolve();
    await until(
      async () =>
        (await app.handoffs.read())[0]?.requests[1]?.outcome === "completed",
      1000,
    );
    const recipient = app.host.runtime(app.research.id).gateway;
    const task = (await recipient.chats.state()).turns.filter(
      (t) => t.handoff?.kind === "task",
    );
    expect(task.map((t) => t.text)).toEqual([
      "Compare Hindsight and Honcho.",
      "How is it going?",
    ]);
    expect(new Set(task.map((t) => t.conversationId)).size).toBe(1);
  } finally {
    release.resolve();
    await app.close();
  }
});
