import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { JsonObject } from "@earendil-works/pi-durable";

import { Gateway } from "../src/bootstrap/agent-runtime.ts";
import { chatModel } from "./chat-model.ts";

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 500; i++) {
    if (await check()) return;
    await delay(10);
  }
  throw new Error("Timed out waiting for state.");
}

/** A message starting "send:" calls `send_to_channel` with the JSON after it. */
const sending = () =>
  chatModel({
    toolFor: (text) =>
      text.startsWith("send:")
        ? {
            name: "send_to_channel",
            args: JSON.parse(text.slice(5)) as JsonObject,
          }
        : undefined,
  });

async function replied(app: Gateway, id: string) {
  await until(
    async () =>
      (await app.chats.state()).turns.find((t) => t.id === id)?.status ===
      "done",
  );
  return (await app.chats.state()).turns.find((t) => t.id === id)!;
}

let events = 0;
const fromWeb = (app: Gateway, text: string) =>
  app.chats.send({
    source: "web",
    actor: "owner",
    eventId: `web-${++events}`,
    text,
  });

/** The owner writes to the bot in a Slack DM thread. */
const fromSlackDm = (app: Gateway) =>
  app.chats.send({
    source: "slack",
    actor: "owner",
    eventId: `slack-${++events}`,
    text: "hello from Slack",
    connectionId: "slack:T0TEAM:U0BOT",
    discordThreadId: "slack:D0OWNER:1700000000.000001",
    discordUserId: "U0OWNER",
  });

test("the owner's message reaches their own Slack DM, at its top level, with its files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-send-channel-"));
  const app = await Gateway.open({ directory, ...sending() });
  app.home.available = (address) =>
    address.provider === "slack" && address.userId === "U0OWNER";
  try {
    // Not known yet: the bot is told how to fix it, and nothing is queued.
    const early = await fromWeb(
      app,
      `send:${JSON.stringify({ platform: "slack", text: "Too soon" })}`,
    );
    expect((await replied(app, early.id)).answer).toMatch(
      /send the bot a direct message on Slack once/,
    );
    expect((await app.chats.state()).deliveries).toEqual([]);

    // Writing from a Slack DM teaches Raphie where the owner's DM is.
    await replied(app, (await fromSlackDm(app)).id);
    await app.workspace.putFile(
      "/workspace/notes.txt",
      new TextEncoder().encode("notes"),
    );
    const turn = await fromWeb(
      app,
      `send:${JSON.stringify({
        platform: "slack",
        text: "The plan for Monday:\n\n1. Ship it.",
        paths: ["/workspace/notes.txt"],
      })}`,
    );
    const done = await replied(app, turn.id);
    expect(done.answer).toMatch(
      /^Sent to the owner's private chat on Slack, with 1 file\./,
    );
    const sent = (await app.chats.state()).deliveries.filter((d) =>
      d.id.startsWith("send:"),
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      turnId: turn.id,
      // The DM itself, not the thread the owner last wrote in.
      threadId: "slack:D0OWNER:",
      connectionId: "slack:T0TEAM:U0BOT",
      text: "The plan for Monday:\n\n1. Ship it.",
      files: [expect.objectContaining({ name: "notes.txt" })],
    });
    const owner = app.actors.establish("web");
    const seen = await app.queries.session(owner, turn.sessionId);
    expect(seen.activity.some((e) => e.type === "channel.sent")).toBe(true);
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 20_000);

test("a chat that is no longer usable, or another platform, is refused", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-send-channel-off-"));
  const app = await Gateway.open({ directory, ...sending() });
  let connected = true;
  app.home.available = () => connected;
  try {
    await replied(app, (await fromSlackDm(app)).id);
    connected = false;
    const off = await fromWeb(
      app,
      `send:${JSON.stringify({ platform: "slack", text: "Hi" })}`,
    );
    expect((await replied(app, off.id)).answer).toMatch(
      /Slack isn't connected for the owner right now/,
    );
    connected = true;
    const telegram = await fromWeb(
      app,
      `send:${JSON.stringify({ platform: "telegram", text: "Hi" })}`,
    );
    expect((await replied(app, telegram.id)).answer).toMatch(
      /private chat on Telegram yet/,
    );
    expect(
      (await app.chats.state()).deliveries.filter((d) =>
        d.id.startsWith("send:"),
      ),
    ).toEqual([]);
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 20_000);
