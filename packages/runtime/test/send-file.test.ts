import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { Gateway } from "../src/bootstrap/agent-runtime.ts";
import { chatModel } from "./chat-model.ts";

async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 500; i++) {
    if (await check()) return;
    await delay(10);
  }
  throw new Error("Timed out waiting for state.");
}

/** The smallest valid PNG header: enough for its bytes to say "image". */
const PNG = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
]);

/** The bot calls `send_file` with this path for every message. */
const sending = (path: string) =>
  chatModel({ tool: { name: "send_file", args: { path } } });

async function replied(app: Gateway, id: string) {
  await until(
    async () =>
      (await app.chats.state()).turns.find((t) => t.id === id)?.status ===
      "done",
  );
  return (await app.chats.state()).turns.find((t) => t.id === id)!;
}

test("a file the bot sends is archived with its reply and survives a restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-send-file-"));
  let app = await Gateway.open({
    directory,
    ...sending("/workspace/out/chart.png"),
  });
  try {
    await app.workspace.putFile("/workspace/out/chart.png", PNG);
    const turn = await app.chats.send({
      source: "web",
      actor: "owner",
      eventId: "1",
      text: "Draw me the chart.",
    });
    const done = await replied(app, turn.id);
    expect(done.answer).toMatch(
      /^Attached chart\.png \(16 B\) to your reply as an image, shown in the reply\./,
    );
    expect(done.replyFiles).toEqual([
      expect.objectContaining({
        name: "chart.png",
        size: PNG.byteLength,
        path: "/workspace/out/chart.png",
        mimeType: "image/png",
      }),
    ]);
    const [file] = done.replyFiles!;

    // The owner's copy is archived outside the workspace, as it was sent.
    expect(new Uint8Array(await app.files.read(file!.id))).toEqual(PNG);
    expect(await app.files.describe(file!.id)).toMatchObject({
      name: "chart.png",
      mimeType: "image/png",
    });

    await app.close();
    app = await Gateway.open({
      directory,
      ...sending("/workspace/out/chart.png"),
    });
    const owner = app.actors.establish("web");
    const seen = await app.queries.session(owner, turn.sessionId);
    expect(seen.turns.find((t) => t.id === turn.id)?.replyFiles).toEqual([
      file,
    ]);
    expect(seen.activity.some((e) => e.type === "file.sent")).toBe(true);
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 20_000);

test("a reply in a chat channel carries its files to the channel", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-send-file-chat-"));
  const app = await Gateway.open({
    directory,
    ...sending("/workspace/report.pdf"),
  });
  try {
    await app.workspace.putFile(
      "/workspace/report.pdf",
      new TextEncoder().encode("%PDF-1.7 fixture"),
    );
    const turn = await app.chats.send({
      source: "discord",
      actor: "owner",
      eventId: "1",
      text: "Send me the report.",
      discordThreadId: "discord:guild:channel:thread",
      discordUserId: "initiator",
    });
    const done = await replied(app, turn.id);
    expect(done.answer).toMatch(/as a download\./);
    const delivery = (await app.chats.state()).deliveries.find(
      (d) => d.turnId === turn.id,
    )!;
    expect(delivery.files).toEqual(done.replyFiles);
    expect(delivery.files?.[0]).toMatchObject({
      name: "report.pdf",
      mimeType: "application/pdf",
    });
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 20_000);

test("a file outside the workspace, or missing, is refused and nothing is attached", async () => {
  for (const path of ["/etc/passwd", "/workspace/nothing-here.png"]) {
    const directory = await mkdtemp(join(tmpdir(), "raphie-send-file-bad-"));
    const app = await Gateway.open({ directory, ...sending(path) });
    try {
      const turn = await app.chats.send({
        source: "web",
        actor: "owner",
        eventId: "1",
        text: "Send it.",
      });
      const done = await replied(app, turn.id);
      expect(done.answer).not.toMatch(/^Attached/);
      expect(done.replyFiles).toBeUndefined();
    } finally {
      await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  }
}, 20_000);

test("in a task another bot handed off, a file is refused so it stays in the workspace", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-send-file-handoff-"));
  const app = await Gateway.open({ directory, ...sending("/workspace/a.png") });
  try {
    await app.workspace.putFile("/workspace/a.png", PNG);
    await app.sessions.submitHandoff(app.actors.establish("web"), {
      eventId: "handoff:h1:1",
      text: "Make the chart.",
      handoff: {
        id: "h1",
        kind: "task",
        bot: { id: "chief", name: "Chief of staff" },
        title: "Chart",
      },
    });
    await until(
      async () => (await app.chats.state()).turns[0]?.status === "done",
    );
    const [turn] = (await app.chats.state()).turns;
    expect(turn!.answer).toMatch(/only your reply's text goes back to it/);
    expect(turn!.replyFiles).toBeUndefined();
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 20_000);
