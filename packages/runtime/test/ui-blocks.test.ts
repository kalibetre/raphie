import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { BACKGROUND_CONTEXT as durable } from "@earendil-works/chord/context";
import { UI_CATALOG } from "@raphie/contracts/ui-blocks";

import { Gateway } from "../src/bootstrap/agent-runtime.ts";
import { attachCard } from "../src/domains/cards/infrastructure/pi-cards.ts";
import { splitFences } from "../src/domains/ui-blocks/domain/fences.ts";
import { cardNodes } from "../src/domains/ui-blocks/domain/from-card.ts";
import { uiBlockInstructions } from "../src/domains/ui-blocks/domain/instructions.ts";
import {
  repairPrompt,
  spliceRepair,
} from "../src/domains/ui-blocks/domain/repair.ts";
import { NOT_SHOWN, readReply } from "../src/domains/ui-blocks/domain/reply.ts";
import { scheduled } from "../src/domains/ui-blocks/domain/schedule.ts";
import { blockText, replyText } from "../src/domains/ui-blocks/domain/text.ts";
import {
  MAX_BLOCK_NODES,
  mendJson,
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

test("a block that cannot be read is a line saying so, never its JSON", () => {
  const read = readReply(
    'Here.\n\n```ui\n{"type": "section" "title": "x"}\n```',
  );
  expect(read.parts).toEqual([
    { kind: "markdown", text: `Here.\n\n${NOT_SHOWN}` },
  ]);
  expect(read.problems[0]).toStartWith("Block 1: The block is not valid JSON");
  expect(read.broken).toEqual([
    {
      block: 1,
      problem: expect.stringMatching(/^The block is not valid JSON/),
    },
  ]);

  const cutOff = readReply('Here.\n\n```ui\n{"type": "sect');
  expect(cutOff.parts).toEqual([
    { kind: "markdown", text: `Here.\n\n${NOT_SHOWN}` },
  ]);
  expect(cutOff.problems).toEqual([
    "Block 1: It is never closed. It is not shown.",
  ]);
});

test("the JSON mistakes bots make most are mended without asking them", () => {
  expect(
    JSON.parse(mendJson('{"a": [1, 2,], // two\n "b": "x // y",}')),
  ).toEqual({
    a: [1, 2],
    b: "x // y",
  });
  expect(JSON.parse(mendJson('{"a": /* note */ {"b": "c\\"d'))).toEqual({
    a: { b: 'c"d' },
  });
  const read = readReply('```ui\n{"type": "badge", "text": "Done",}\n```');
  expect(read.parts).toEqual([
    { kind: "ui", nodes: [{ type: "badge", text: "Done" }] },
  ] as never);
  expect(read.broken).toEqual([]);
  expect(read.problems).toEqual([
    "Block 1: The block's JSON had a trailing comma, a comment or a missing closing bracket; it was mended.",
  ]);
});

test("a component the catalog lacks is worth correcting; a prop left out is not", () => {
  const unknown = readReply(fence({ type: "chart", title: "Spend" }));
  expect(unknown.broken).toEqual([
    {
      block: 1,
      problem:
        'block > chart: there is no component "chart"; it is drawn as text.',
    },
  ]);
  const prop = readReply(fence({ type: "badge", text: "Done", tone: "green" }));
  expect(prop.broken).toEqual([]);
  expect(prop.problems).toHaveLength(1);
});

test("a correction replaces only the blocks that were broken, in order", () => {
  const answer = [
    "Intro.",
    fence({ type: "badge", text: "ok" }),
    "Middle.",
    "```ui\n{bad\n```",
    "End.",
  ].join("\n\n");
  const broken = readReply(answer).broken;
  expect(broken.map((b) => b.block)).toEqual([2]);
  const fixed = spliceRepair(
    answer,
    broken,
    'Sorry.\n\n```ui\n{"type": "badge", "text": "fixed"}\n```',
  );
  expect(readReply(fixed).parts).toEqual([
    { kind: "markdown", text: "Intro." },
    { kind: "ui", nodes: [{ type: "badge", text: "ok" }] },
    { kind: "markdown", text: "Middle." },
    { kind: "ui", nodes: [{ type: "badge", text: "fixed" }] },
    { kind: "markdown", text: "End." },
  ] as never);
  // A lone block corrected without its fence still counts.
  expect(
    spliceRepair(answer, broken, '{"type": "tag", "text": "bare"}'),
  ).toContain('```ui\n{"type": "tag", "text": "bare"}\n```');
  // A correction with nothing in it leaves the reply as it was.
  expect(spliceRepair(answer, broken, "I can't.")).toBe(answer);
  expect(repairPrompt(broken)).toContain(
    "Reply with only the corrected blocks, in this order: block 2.",
  );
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
    { type: "grid", columns: "3", children: ["one"] },
    { type: "date", value: "2026-02-30" },
  ]);
  expect(read.nodes).toEqual([
    { type: "text", text: "Local" },
    { type: "badge", text: "Done" },
    { type: "grid", columns: 3, children: [{ type: "text", text: "one" }] },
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

test("a container with nothing in it is left out rather than drawn empty", () => {
  const read = nodes([
    { type: "section" },
    { type: "section", title: "Done", children: [] },
    { type: "badge", text: "kept" },
  ]);
  expect(read.nodes).toEqual([
    { type: "section", title: "Done", children: [] },
    { type: "badge", text: "kept" },
  ] as never);
  expect(read.problems).toEqual([
    "block > section: section holds nothing; it is left out.",
  ]);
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
  // Each example in the instructions is itself a valid block.
  const examples = [...text.matchAll(/```ui\n([\s\S]*?)\n```/g)].map(
    (m) => m[1]!,
  );
  expect(examples).toHaveLength(2);
  for (const example of examples)
    expect(readBlock(example)).toMatchObject({ problems: [] });
  expect(text).toContain("the block comes after them, never first");
});

async function replying(
  text: string,
  check: (
    app: Gateway,
    turn: { id: string; sessionId: string },
  ) => Promise<void>,
  channel?: { discordThreadId: string },
  model?: Parameters<typeof chatModel>[0],
) {
  const directory = await mkdtemp(join(tmpdir(), "raphie-ui-blocks-"));
  // The fixture model answers with the owner's own words, unless told otherwise.
  const app = await Gateway.open({ directory, ...chatModel(model) });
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

/** A model that writes `first`, and `correction` when asked to correct it. */
const correcting = (first: string, correction: string) => ({
  answer: (texts: string[]) =>
    texts
      .at(-1)
      ?.includes("Some UI blocks in your last reply could not be drawn")
      ? correction
      : first,
});

test("a broken block is corrected by the bot in the same turn before the owner sees it", async () => {
  const broken = `Here.\n\n${fence({ type: "section", children: [{ type: "chart", title: "Spend" }] })}`;
  const fixed = fence({
    type: "section",
    children: [{ type: "stat", label: "Spend", value: "$120" }],
  });
  await replying(
    "Show my spend",
    async (app, turn) => {
      const owner = app.actors.establish("web");
      const shown = (
        await app.queries.history(owner, turn.sessionId)
      ).items.find((t) => t.id === turn.id)!;
      expect(shown.status).toBe("done");
      expect(shown.replyParts).toEqual([
        { kind: "markdown", text: "Here." },
        {
          kind: "ui",
          nodes: [
            {
              type: "section",
              children: [{ type: "stat", label: "Spend", value: "$120" }],
            },
          ],
        },
      ] as never);
      const activity = (await app.queries.session(owner, turn.sessionId))
        .activity;
      const invalid = activity.find((e) => e.type === "ui.invalid")!;
      expect(invalid.runId).toBe(turn.id);
      expect(JSON.parse(invalid.detailsJson!)).toEqual({
        problems: [
          'Block 1: block > section > chart: there is no component "chart"; it is drawn as text.',
        ],
        corrected: true,
        remaining: [],
      });
      // The repair round's model calls belong to the turn it corrects.
      expect(
        activity.filter(
          (e) => e.type === "model.completed" && e.runId === turn.id,
        ),
      ).toHaveLength(2);
    },
    undefined,
    correcting(broken, `\n${fixed}`),
  );
}, 20_000);

test("a block still broken after its one correction is a line saying so", async () => {
  const broken = 'Here.\n\n```ui\n{"type": "section" "title": "x"}\n```';
  let rounds = 0;
  await replying(
    "Show my spend",
    async (app, turn) => {
      const owner = app.actors.establish("web");
      const shown = (
        await app.queries.history(owner, turn.sessionId)
      ).items.find((t) => t.id === turn.id)!;
      expect(shown.replyParts).toEqual([
        { kind: "markdown", text: `Here.\n\n${NOT_SHOWN}` },
      ]);
      // One correction, never a second.
      expect(rounds).toBe(2);
      const invalid = (
        await app.queries.session(owner, turn.sessionId)
      ).activity.find((e) => e.type === "ui.invalid")!;
      expect(JSON.parse(invalid.detailsJson!)).toMatchObject({
        corrected: true,
        remaining: [expect.stringMatching(/not valid JSON/)],
      });
    },
    undefined,
    {
      answer: (texts) => {
        rounds++;
        return texts.at(-1)?.includes("could not be drawn")
          ? '```ui\n{"still": broken}\n```'
          : broken;
      },
    },
  );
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

test("a timeline comes to clients laid out as a day: merged, sorted and with its overlaps", () => {
  const read = readReply(
    fence({
      type: "timeline",
      title: "Today",
      children: [
        {
          type: "event",
          title: "Dentist",
          start: "2026-12-02T14:30:00+03:00",
          end: "2026-12-02T15:15:00+03:00",
          source: "Personal",
        },
        {
          type: "event",
          title: "Planning",
          start: "2026-12-02T14:00:00+03:00",
          end: "2026-12-02T15:00:00+03:00",
          source: "Work",
        },
        {
          type: "event",
          title: "planning",
          start: "2026-12-02T14:00:00+03:00",
          end: "2026-12-02T15:00:00+03:00",
          source: "Personal",
        },
      ],
    }),
  );
  const [part] = scheduled(read.parts, "Africa/Addis_Ababa");
  const timeline = (
    part as {
      nodes: {
        schedule?: {
          sources: string[];
          items: {
            kind: string;
            title?: string;
            sources?: number[];
            badge?: unknown;
          }[];
        };
      }[];
    }
  ).nodes[0]!;
  expect(timeline.schedule?.sources).toEqual(["Work", "Personal"]);
  const events = timeline.schedule!.items.filter(
    (item) => item.kind === "event",
  );
  // The same event read from two calendars is one, in both colours.
  expect(events.map((e) => [e.title, e.sources])).toEqual([
    ["Planning", [0, 1]],
    ["Dentist", [1]],
  ]);
  expect(events.every((e) => e.badge)).toBe(true);
  // An unknown time zone still lays it out, in UTC.
  expect(scheduled(read.parts, "Mars/Olympus")).toHaveLength(1);
});

test("a card shown under a turn comes to clients as components after the reply", async () => {
  await replying("What is open?", async (app, turn) => {
    // As Raphie shows linked work, and as cards were shown before UI blocks.
    await app.root.commit(async (tx) => {
      await attachCard(
        tx,
        turn.id,
        {
          type: "item",
          title: "Reproduce the checkout timeout",
          key: "5f1c2a90",
          sources: ["T3 Code"],
          fields: [
            { label: "Status", badge: { label: "Completed", tone: "good" } },
          ],
          open: {
            label: "Open in T3 Code",
            url: "t3-thread://v2/env/5f1c2a90",
          },
        },
        "T3 Code: Reproduce the checkout timeout",
      );
    }, durable);
    const owner = app.actors.establish("web");
    const shown = (await app.queries.history(owner, turn.sessionId)).items.find(
      (t) => t.id === turn.id,
    )!;
    const parts = shown.replyParts!;
    expect(parts[0]).toEqual({ kind: "markdown", text: shown.answer! });
    expect(parts.at(-1)).toEqual({
      kind: "ui",
      nodes: [
        {
          type: "section",
          title: "5f1c2a90 · Reproduce the checkout timeout",
          source: "T3 Code",
          open: { text: "Open in T3 Code", url: "t3-thread://v2/env/5f1c2a90" },
          children: [
            {
              type: "field",
              label: "Status",
              children: [{ type: "badge", text: "Completed", tone: "good" }],
            },
          ],
        },
      ],
    });
  });
}, 20_000);

test("an event read from two calendars converts to one per calendar and merges again", () => {
  const nodes = cardNodes({
    type: "timeline",
    title: "Today",
    sources: ["Work", "Personal"],
    items: [
      {
        kind: "event",
        title: "Farewell",
        start: Date.UTC(2026, 11, 2, 14),
        end: Date.UTC(2026, 11, 2, 15),
        sources: [0, 1],
      },
    ],
  });
  const timeline = nodes[0] as { children: { source?: string }[] };
  expect(timeline.children.map((e) => e.source)).toEqual(["Work", "Personal"]);
  const [laid] = scheduled([
    { kind: "ui", nodes: [{ ...nodes[0]!, schedule: undefined } as never] },
  ]);
  const schedule = (
    laid as {
      nodes: { schedule?: { sources: string[]; items: { kind: string }[] } }[];
    }
  ).nodes[0]!.schedule!;
  expect(schedule.sources).toEqual(["Work", "Personal"]);
  expect(schedule.items.filter((item) => item.kind === "event")).toHaveLength(
    1,
  );
});
