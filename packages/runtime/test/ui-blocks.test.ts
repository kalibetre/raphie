import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { UI_CATALOG } from "@raphie/contracts/ui-blocks";

import { Gateway } from "../src/bootstrap/agent-runtime.ts";
import { splitFences } from "../src/domains/ui-blocks/domain/fences.ts";
import { uiBlockInstructions } from "../src/domains/ui-blocks/domain/instructions.ts";
import { readReply } from "../src/domains/ui-blocks/domain/reply.ts";
import { blockText, replyText } from "../src/domains/ui-blocks/domain/text.ts";
import {
  MAX_BLOCK_NODES,
  readBlock,
} from "../src/domains/ui-blocks/domain/validate.ts";
import { chatModel } from "./chat-model.ts";

const fence = (json: unknown) =>
  `\`\`\`ui\n${JSON.stringify(json, null, 2)}\n\`\`\``;

function nodes(json: unknown) {
  const read = readBlock(JSON.stringify(json));
  if ("problem" in read) throw new Error(read.problem);
  return read;
}

const pullRequests = {
  type: "section",
  title: "Waiting on you",
  source: "GitHub",
  children: [
    {
      type: "row",
      children: [
        { type: "key", text: "#88" },
        {
          type: "link",
          text: "Fix token refresh",
          url: "https://github.com/acme/api/pull/88",
        },
        { type: "badge", text: "CI failing", tone: "bad" },
        { type: "meta", text: "3d" },
      ],
    },
  ],
};

test("a reply reads as its markdown and its blocks, in order", () => {
  const reply = `AF-512's CI is red.\n\n${fence(pullRequests)}\n\nThe rest are green.`;
  const read = readReply(reply);
  expect(read.problems).toEqual([]);
  expect(read.parts).toEqual([
    { kind: "markdown", text: "AF-512's CI is red." },
    { kind: "ui", nodes: [pullRequests] },
    { kind: "markdown", text: "The rest are green." },
  ] as never);
});

test("only top-level ui fences are blocks, as CommonMark reads fences", () => {
  const nested = [
    "````markdown",
    "```ui",
    '{"type": "divider"}',
    "```",
    "````",
    "~~~ui",
    '{"type": "divider"}',
    "~~~",
    "   ```ui extra words",
    '   {"type": "heading", "text": "Indented"}',
    "   ```",
  ].join("\n");
  const pieces = splitFences(nested);
  expect(pieces.map((p) => p.kind)).toEqual(["markdown", "ui", "ui"]);
  expect(pieces[0]).toEqual({
    kind: "markdown",
    text: nested.split("\n").slice(0, 5).join("\n"),
  });
  expect(pieces[2]).toMatchObject({
    source: '{"type": "heading", "text": "Indented"}',
    closed: true,
  });
});

test("a block that cannot be read stays in the reply as code", () => {
  const read = readReply('Here.\n\n```ui\n{"type": "section",}\n```');
  expect(read.parts).toEqual([
    { kind: "markdown", text: 'Here.\n\n```json\n{"type": "section",}\n```' },
  ]);
  expect(read.problems[0]).toStartWith("Block 1: The block is not valid JSON");

  const cutOff = readReply('Here.\n\n```ui\n{"type": "sect');
  expect(cutOff.parts).toEqual([
    { kind: "markdown", text: 'Here.\n\n```json\n{"type": "sect\n```' },
  ]);
  expect(cutOff.problems).toEqual([
    "Block 1: it is never closed; it is shown as code.",
  ]);
});

test("a component the catalog lacks is drawn as its text and children", () => {
  const read = nodes({
    type: "section",
    children: [
      {
        type: "chart",
        title: "Spend by month",
        children: [{ type: "stat", label: "Nov", value: 120 }],
      },
      {
        type: "row",
        className: "big",
        children: ["Plain", { type: "section", title: "Nested" }],
      },
    ],
  });
  expect(read.nodes).toEqual([
    {
      type: "section",
      children: [
        { type: "text", text: "Spend by month" },
        { type: "stat", label: "Nov", value: "120" },
        {
          type: "row",
          children: [
            { type: "text", text: "Plain" },
            { type: "text", text: "Nested" },
          ],
        },
      ],
    },
  ] as never);
  expect(read.problems).toEqual([
    'block > section > chart: there is no component "chart"; it is drawn as text.',
    'block > section > row: row has no prop "className"; it is left out.',
    "block > section > row > section: section cannot stand here, only inline components; it is drawn as text.",
  ]);
});

test("props that are not valid are left out, and required ones fall back to text", () => {
  const read = nodes([
    { type: "link", text: "Local", url: "file:///etc/passwd" },
    { type: "badge", text: "Done", tone: "green" },
    { type: "grid", columns: "3", children: [] },
    { type: "date", value: "2026-02-30" },
  ]);
  expect(read.nodes).toEqual([
    { type: "text", text: "Local" },
    { type: "badge", text: "Done" },
    { type: "grid", columns: 3, children: [] },
  ] as never);
  expect(read.problems).toEqual([
    'block > link: url "file:///etc/passwd" is not valid; it is left out.',
    "block > link: link needs url; it is drawn as text.",
    'block > badge: tone "green" is not valid; it is left out.',
    'block > date: value "2026-02-30" is not valid; it is left out.',
    "block > date: date needs value; it is drawn as text.",
  ]);
});

test("a component holds no more than its most, counting the rest", () => {
  const rows = Array.from({ length: 13 }, (_, n) => ({
    type: "row",
    children: [`Task ${n + 1}`],
  }));
  const read = nodes({
    type: "board",
    children: [{ type: "column", title: "To do", children: rows }],
  });
  const column = (
    read.nodes[0] as { children: { omitted?: number; children: unknown[] }[] }
  ).children[0];
  expect(column.children).toHaveLength(UI_CATALOG.column.most);
  expect(column.omitted).toBe(3);
});

test("long text is cut, and a block past its size is cut short", () => {
  const read = nodes({ type: "badge", text: "x".repeat(100) });
  expect(read.nodes).toEqual([
    { type: "badge", text: `${"x".repeat(39)}…` },
  ] as never);

  const many = Array.from({ length: 30 }, () => ({
    type: "section",
    children: Array.from({ length: 20 }, () => ({ type: "divider" })),
  }));
  const big = nodes(many);
  expect(big.problems.at(-1)).toBe(
    `The block holds more than ${MAX_BLOCK_NODES} components; the rest are left out.`,
  );
});

test("a block with nothing to draw is a problem", () => {
  expect(readBlock("[]")).toEqual({ problem: "The block is empty." });
  expect(readBlock('{"type": "widget"}')).toEqual({
    problem:
      'Nothing in the block can be drawn. block > widget: there is no component "widget"; it is drawn as text.',
  });
});

test("a reply reads as text in chats that cannot draw blocks", () => {
  const read = readReply(`Two need you.\n\n${fence(pullRequests)}`);
  expect(replyText(read.parts)).toBe(
    [
      "Two need you.",
      "",
      "Waiting on you · GitHub",
      "• #88 · Fix token refresh (https://github.com/acme/api/pull/88) · CI failing · 3d",
    ].join("\n"),
  );
});

test("a timeline reads in time order, in the owner's time zone", () => {
  const read = nodes({
    type: "timeline",
    title: "Today",
    children: [
      {
        type: "event",
        title: "Dentist",
        start: "2026-12-02T14:00:00+03:00",
        end: "2026-12-02T15:00:00+03:00",
        source: "Personal",
      },
      {
        type: "event",
        title: "Standup",
        start: "2026-12-02T06:30:00Z",
        end: "2026-12-02T07:00:00Z",
        link: { text: "Join", url: "https://meet.example.com/abc" },
      },
      { type: "event", title: "Holiday", start: "2026-12-03" },
    ],
  });
  expect(blockText(read.nodes, { timeZone: "Africa/Addis_Ababa" })).toBe(
    [
      "Today",
      "2026-12-02",
      "• 09:30–10:00 · Standup (Join: https://meet.example.com/abc)",
      "• 14:00–15:00 · Dentist · Personal",
      "2026-12-03",
      "• all day · Holiday",
    ].join("\n"),
  );
});

test("the instructions describe every component in the catalog", () => {
  const text = uiBlockInstructions();
  for (const type of Object.keys(UI_CATALOG))
    expect(text).toContain(`- ${type}(`);
  expect(text).toContain("- grid(columns: 2|3|4): ");
  expect(text).toContain("Only inside timeline.");
  // The example in the instructions is itself a valid block.
  const example = /```ui\n([\s\S]*?)\n```/.exec(text)![1];
  expect(readBlock(example)).toMatchObject({ problems: [] });
});

async function replying(
  text: string,
  check: (
    app: Gateway,
    turn: { id: string; sessionId: string },
  ) => Promise<void>,
  channel?: { discordThreadId: string },
) {
  const directory = await mkdtemp(join(tmpdir(), "raphie-ui-blocks-"));
  // The fixture model answers with the owner's own words.
  const app = await Gateway.open({ directory, ...chatModel() });
  try {
    const turn = await app.chats.send({
      source: channel ? "discord" : "web",
      actor: "owner",
      eventId: "1",
      text,
      ...(channel ? { ...channel, discordUserId: "initiator" } : {}),
    });
    for (let n = 0; n < 300; n++) {
      const status = (await app.chats.state()).turns.find(
        (t) => t.id === turn.id,
      )?.status;
      if (status === "done") break;
      await delay(10);
    }
    await check(app, turn);
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
}

test("a reply with a UI block comes to clients as its parts; one without has none", async () => {
  await replying(
    `Two need you.\n\n${fence(pullRequests)}`,
    async (app, turn) => {
      const owner = app.actors.establish("web");
      const page = await app.queries.history(owner, turn.sessionId);
      const shown = page.items.find((t) => t.id === turn.id)!;
      expect(shown.answer).toContain("```ui");
      expect(shown.replyParts).toEqual([
        { kind: "markdown", text: "Two need you." },
        { kind: "ui", nodes: [pullRequests] },
      ] as never);
      const activity = (await app.queries.session(owner, turn.sessionId))
        .activity;
      expect(activity.some((e) => e.type === "ui.invalid")).toBe(false);
    },
  );
  await replying("Just words.", async (app, turn) => {
    const page = await app.queries.history(
      app.actors.establish("web"),
      turn.sessionId,
    );
    expect(page.items.find((t) => t.id === turn.id)).not.toHaveProperty(
      "replyParts",
    );
  });
}, 20_000);

test("what could not be drawn as written is recorded with the reply", async () => {
  const block = fence({
    type: "section",
    children: [{ type: "chart", title: "Spend" }],
  });
  await replying(`Here.\n\n${block}`, async (app, turn) => {
    const activity = (
      await app.queries.session(app.actors.establish("web"), turn.sessionId)
    ).activity;
    const invalid = activity.find((e) => e.type === "ui.invalid");
    expect(invalid?.runId).toBe(turn.id);
    expect(JSON.parse(invalid!.detailsJson!)).toEqual({
      problems: [
        'Block 1: block > section > chart: there is no component "chart"; it is drawn as text.',
      ],
    });
  });
}, 20_000);

test("a channel chat reads a reply's UI blocks as text", async () => {
  await replying(
    `Two need you.\n\n${fence(pullRequests)}`,
    async (app, turn) => {
      const delivery = (await app.chats.state()).deliveries.find(
        (d) => d.turnId === turn.id,
      )!;
      expect(delivery.text).toBe(
        [
          "Two need you.",
          "",
          "Waiting on you · GitHub",
          "• #88 · Fix token refresh (https://github.com/acme/api/pull/88) · CI failing · 3d",
        ].join("\n"),
      );
    },
    { discordThreadId: "discord:guild:channel:thread" },
  );
}, 20_000);
