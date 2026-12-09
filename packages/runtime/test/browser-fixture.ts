import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
// Local browser acceptance fixture: real Pi/SQLite/HTTP; no external services.
import { deflateSync } from "node:zlib";

import { BACKGROUND_CONTEXT as durableContext } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Provider } from "@earendil-works/pi-ai/models";
import { createModels } from "@earendil-works/pi-ai/models";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { JsonObject } from "@earendil-works/pi-durable";

import { Gateway } from "../src/bootstrap/agent-runtime.ts";
import { BotHost, type BotRuntime } from "../src/bootstrap/bot-host.ts";
import { startServer } from "../src/bootstrap/http-server.ts";
import {
  Activity,
  record,
} from "../src/domains/activity/infrastructure/pi-activity-journal.ts";
import {
  buildCard,
  type CardInput,
  type RowInput,
} from "../src/domains/cards/domain/card.ts";
import {
  ChannelHomes,
  rememberDirectChat,
} from "../src/domains/channels/infrastructure/pi-home.ts";
import { Chats } from "../src/domains/conversations/infrastructure/pi-conversation-service.ts";
import { newSessionId } from "../src/domains/conversations/infrastructure/session-id.ts";
import { openLocalOtlp } from "../src/domains/diagnostics/infrastructure/local-otlp.ts";
import { RuntimeMemory } from "../src/domains/memory/infrastructure/runtime-memory.ts";
import { Jobs } from "../src/domains/schedules/infrastructure/bot-jobs.ts";
import { InstallSettingsStore } from "../src/domains/settings/infrastructure/install-settings.ts";
import { BackendSettings } from "../src/domains/settings/infrastructure/runtime-settings.ts";
import { cardNodes } from "../src/domains/ui-blocks/domain/from-card.ts";
import { WorkItems } from "../src/domains/work/infrastructure/work-store.ts";
import { createTelemetry } from "../src/infrastructure/observability/effect-telemetry.ts";
import { switchableTelemetry } from "../src/infrastructure/observability/telemetry-switch.ts";
import { appDataIdentity } from "../src/infrastructure/workspace/app-data.ts";
import { botTelemetry } from "../src/shared/application/telemetry.ts";
import { memoryCredentialKeyStore } from "./credential-store.ts";
import { FakeTelegram } from "./fake-telegram.ts";
const directory = await mkdtemp(join(tmpdir(), "raphie-browser-"));
const nativeWorkspace = process.env.RAPHIE_FIXTURE_CONTAINER === "true";
const models = createModels();
const model = {
  ...openrouterProvider().getModels()[0],
  id: "acceptance",
  provider: "openrouter",
};

/** Today at `hour:minute` on this machine, with its UTC offset. */
function today(hour: number, minute = 0) {
  const at = new Date();
  at.setHours(hour, minute, 0, 0);
  const offset = -at.getTimezoneOffset();
  const two = (n: number) => String(Math.abs(n)).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(hour)}:${two(minute)}:00${offset < 0 ? "-" : "+"}${two(Math.trunc(offset / 60))}:${two(offset % 60)}`;
}

/**
 * `minutes` from now on this machine, on a quarter hour, with its UTC
 * offset; `days` moves it to another day at the same time.
 */
function fromNow(minutes: number, days = 0) {
  const at = new Date();
  at.setDate(at.getDate() + days);
  at.setMinutes(Math.round((at.getMinutes() + minutes) / 15) * 15, 0, 0);
  const offset = -at.getTimezoneOffset();
  const two = (n: number) => String(Math.abs(n)).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}:00${offset < 0 ? "-" : "+"}${two(Math.trunc(offset / 60))}:${two(offset % 60)}`;
}

/** The date `days` from today on this machine, as YYYY-MM-DD. */
function dayFromNow(days: number) {
  const at = new Date();
  at.setDate(at.getDate() + days);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/**
 * What the fixture's bot says after a tool returns: an answer to its question
 * in its own words, as a real model would, and any other result as it is.
 */
function spokenResult(result: string) {
  const chose = /^The owner chose: (.+)$/s.exec(result);
  if (chose) return `Okay, I'll go with “${chose[1]}”.`;
  const own = /^The owner answered in their own words: (.+)$/s.exec(result);
  if (own) return `Got it: “${own[1]}”. I'll do that.`;
  return result;
}

/**
 * The fixture's T3 Code thread as `t3_thread_read` reports it: running for
 * its first two checks, then finished with a branch and a pull request.
 */
let fixtureReads = 0;

function fixtureThread() {
  fixtureReads += 1;
  const done = fixtureReads > 2;
  return {
    thread: {
      threadId: "5f1c2a90",
      title: "Reproduce the checkout timeout",
      status: done ? "completed" : "running",
      latestRunId: "run:5f1c2a90:1",
      model: "claude-opus-5-5",
      providerInstanceId: "claudeAgent_claude_work",
      pendingRequestCount: 0,
      branch: "fix/checkout-timeout",
      pullRequests: done
        ? [
            {
              repository: "acme/shop",
              number: 42,
              url: "https://github.com/acme/shop/pull/42",
              state: "open",
            },
          ]
        : [],
    },
    items: done
      ? [
          {
            type: "assistant_message",
            text: "Reproduced it: checkout times out when the payment provider takes over 30 seconds. Added a failing test and a fix that retries with backoff, in acme/shop#42.",
          },
        ]
      : [],
  };
}

/** What the bot says once a thread it launched is linked to a work item. */
function launchReply(result: string) {
  const linked = /\[Linked to work item (w-\d+)/.exec(result);
  return linked
    ? `On it: I started a T3 Code thread for this and I'm tracking it as ${linked[1]}. I'll tell you when it's done.`
    : "Started a T3 Code thread for it.";
}

/**
 * A reply composed with UI blocks: "ui blocks" in a message shows every
 * component, and "ui broken" shows how a block that cannot be read degrades.
 */
function fixtureUi(input: string): string | null {
  const day = (offset: number, clock?: string) => {
    const at = new Date(Date.now() + offset * 86_400_000);
    const date = at.toISOString().slice(0, 10);
    return clock ? `${date}T${clock}:00Z` : date;
  };
  const block = (value: unknown) =>
    `\`\`\`ui\n${JSON.stringify(value, null, 2)}\n\`\`\``;
  // Raphie asks for the blocks it could not draw: the fixture corrects both.
  if (/Some UI blocks in your last reply could not be drawn/.test(input))
    return [
      block({
        type: "section",
        title: "Spend by month",
        children: [
          {
            type: "grid",
            columns: 2,
            children: [
              { type: "stat", label: "October", value: "$412" },
              { type: "stat", label: "November", value: "$388", tone: "good" },
            ],
          },
          {
            type: "row",
            children: [
              "Plain words in a row",
              { type: "badge", text: "kept", tone: "good" },
            ],
          },
        ],
      }),
      block({
        type: "section",
        title: "Fixed",
        children: ["This block was not valid JSON."],
      }),
    ].join("\n\n");
  if (/ui broken/i.test(input))
    return [
      "One block used a component that does not exist, and one is not valid JSON.",
      block({
        type: "section",
        title: "Spend by month",
        children: [
          { type: "chart", title: "A chart the catalog does not have" },
          {
            type: "row",
            children: [
              "Plain words in a row",
              { type: "badge", text: "kept", tone: "good" },
            ],
          },
        ],
      }),
      '```ui\n{"type": "section" "title": "Missing a comma"}\n```',
    ].join("\n\n");
  if (!/ui blocks/i.test(input)) return null;
  return [
    "Two pull requests need you, and **AF-512's CI is red**.",
    block({
      type: "section",
      title: "Waiting on your review",
      url: "https://github.com/pulls/review-requested",
      source: "GitHub",
      warning: "Bitbucket could not be read: its token has expired.",
      children: [
        {
          type: "row",
          children: [
            { type: "key", text: "#88" },
            {
              type: "link",
              text: "Fix token refresh after reconnect",
              url: "https://github.com/acme/api/pull/88",
            },
            { type: "badge", text: "CI failing", tone: "bad" },
            { type: "people", names: ["Mara Tesfaye"] },
            { type: "meta", text: "3d" },
          ],
        },
        {
          type: "row",
          children: [
            { type: "key", text: "#91" },
            {
              type: "link",
              text: "Cache board queries",
              url: "https://github.com/acme/api/pull/91",
            },
            { type: "badge", text: "Passing", tone: "good" },
            { type: "tag", text: "perf" },
            { type: "progress", done: 2, total: 3 },
            { type: "meta", text: "5h" },
          ],
        },
      ],
      more: { text: "and 4 more on GitHub", url: "https://github.com/pulls" },
    }),
    "This week so far:",
    block({
      type: "grid",
      columns: 3,
      children: [
        { type: "stat", label: "Merged", value: "12", tone: "good" },
        { type: "stat", label: "Open", value: "7" },
        { type: "stat", label: "Failing", value: "1", tone: "bad" },
      ],
    }),
    block({
      type: "table",
      columns: ["Check", "Result", "Took"],
      children: [
        {
          type: "table-row",
          children: [
            "lint",
            { type: "badge", text: "passing", tone: "good" },
            { type: "meta", text: "38s" },
          ],
        },
        {
          type: "table-row",
          children: [
            "unit tests",
            { type: "badge", text: "2 failed", tone: "bad" },
            { type: "meta", text: "4m 12s" },
          ],
        },
        {
          type: "table-row",
          children: [
            "build",
            { type: "badge", text: "skipped", tone: "neutral" },
            { type: "meta", text: "—" },
          ],
        },
      ],
    }),
    block({
      type: "timeline",
      title: "Your next two days",
      children: [
        {
          type: "event",
          title: "Standup",
          start: day(0, "06:30"),
          end: day(0, "06:45"),
          source: "Work",
          link: { text: "Join", url: "https://meet.example.com/abc" },
        },
        {
          type: "event",
          title: "Dentist",
          start: day(0, "11:00"),
          end: day(0, "12:00"),
          source: "Personal",
          url: "https://calendar.example.com/e/1",
        },
        { type: "event", title: "Holiday", start: day(1) },
        {
          type: "event",
          title: "Sprint review",
          start: day(1, "12:00"),
          end: day(1, "13:00"),
          source: "Work",
        },
      ],
    }),
    block({
      type: "board",
      title: "AF board",
      url: "https://example.atlassian.net/boards/7",
      children: [
        {
          type: "column",
          title: "In progress",
          color: "blue",
          children: [
            {
              type: "row",
              children: [
                { type: "key", text: "AF-512" },
                {
                  type: "link",
                  text: "Retry failed webhook deliveries",
                  url: "https://example.atlassian.net/browse/AF-512",
                },
                { type: "date", value: day(-2), due: true },
                { type: "people", names: ["Kalkidan Betre", "Mara Tesfaye"] },
              ],
            },
          ],
        },
        {
          type: "column",
          title: "Review",
          color: "purple",
          count: 4,
          children: [
            {
              type: "row",
              children: [
                { type: "key", text: "AF-498" },
                {
                  type: "link",
                  text: "Export audit log as CSV",
                  url: "https://example.atlassian.net/browse/AF-498",
                },
                { type: "tag", text: "backend" },
              ],
            },
          ],
        },
        { type: "column", title: "Done", color: "green", children: [] },
      ],
    }),
    block({
      type: "section",
      title: "AF-512 · Retry failed webhook deliveries",
      url: "https://example.atlassian.net/browse/AF-512",
      children: [
        {
          type: "field",
          label: "Status",
          children: [{ type: "badge", text: "In progress", tone: "attention" }],
        },
        {
          type: "field",
          label: "Assignee",
          children: [
            { type: "people", names: ["Kalkidan Betre"] },
            "Kalkidan Betre",
          ],
        },
        {
          type: "field",
          label: "Due",
          children: [{ type: "date", value: day(1), due: true }],
        },
        {
          type: "text",
          text: "Deliveries that fail with a 5xx are dropped. Retry them with backoff, up to five times, and record each attempt.",
        },
        {
          type: "checklist",
          children: [
            { type: "step", text: "Store failed deliveries", done: true },
            {
              type: "step",
              text: "Retry with exponential backoff",
              done: true,
            },
            { type: "step", text: "Show attempts in the admin page" },
          ],
        },
        {
          type: "code",
          language: "sh",
          text: "bun test packages/webhooks --filter retry",
        },
      ],
    }),
  ].join("\n\n");
}

/**
 * A fixture card's reply as a bot writes it now: its short reply, then the
 * card's rows, events, columns or facts as a UI block.
 */
function cardReply(card: { arguments: JsonObject; reply: string }) {
  const {
    kind,
    groups = [],
    item,
    ...shared
  } = card.arguments as unknown as Omit<CardInput, "groups"> & {
    kind: string;
    groups?: {
      label?: string;
      rows: (RowInput & { start?: string; end?: string })[];
    }[];
  };
  const input: CardInput =
    kind === "item"
      ? { ...shared, item: item ?? {} }
      : kind === "board"
        ? { ...shared, columns: groups as CardInput["columns"] }
        : kind === "timeline"
          ? {
              ...shared,
              events: groups.flatMap((group) =>
                group.rows.map((each) => ({
                  ...each,
                  start: each.start ?? "",
                })),
              ),
            }
          : { ...shared, groups };
  const built = buildCard(input);
  if ("error" in built) throw new Error(built.error);
  // What the runtime works out itself, a bot never writes.
  const nodes = JSON.parse(
    JSON.stringify(cardNodes(built.card), (key, value) =>
      key === "schedule" || key === "omitted" ? undefined : value,
    ),
  );
  return `${card.reply}\n\n\`\`\`ui\n${JSON.stringify(nodes, null, 2)}\n\`\`\``;
}

/** The card a message asks for, and the short reply that goes with it. */
function fixtureCard(
  input: string,
): { arguments: JsonObject; reply: string } | null {
  if (/my schedule/i.test(input))
    return {
      reply:
        "Five things today. Sprint planning overlaps the dentist, and I couldn't read the side-project calendar.",
      arguments: {
        title: new Date().toLocaleDateString("en-GB", {
          weekday: "long",
          day: "numeric",
          month: "long",
        }),
        kind: "timeline",
        warning: "Side-project calendar couldn't be read",
        groups: [
          {
            rows: [
              {
                title: "Out of office: Hana",
                start: dayFromNow(0),
                source: "Work calendar",
              },
              {
                title: "Standup",
                detail: "Meet · 6 people",
                start: fromNow(-180),
                end: fromNow(-165),
                source: "Work calendar",
                url: "https://calendar.example.com/e/1",
              },
              {
                title: "1:1 with Mara",
                detail: "Room Baobab",
                start: fromNow(-90),
                end: fromNow(-60),
                source: "Work calendar",
                url: "https://calendar.example.com/e/2",
              },
              {
                title: "Sprint planning",
                detail: "Meet · 9 people",
                start: fromNow(30),
                end: fromNow(90),
                source: "Work calendar",
                url: "https://calendar.example.com/e/3",
                link: { label: "Join", url: "https://meet.example.com/abc" },
              },
              {
                title: "Dentist",
                detail: "Bole Road clinic",
                start: fromNow(75),
                end: fromNow(120),
                source: "Personal calendar",
                url: "https://calendar.example.com/e/4",
              },
              {
                title: "Team farewell call",
                detail: "Zoom",
                start: today(23),
                end: today(23, 30),
                source: "Work calendar",
                link: { label: "Join", url: "https://zoom.example.com/j/1" },
              },
              {
                title: "Team farewell call",
                start: today(23),
                end: today(23, 30),
                source: "Personal calendar",
                url: "https://calendar.example.com/e/5",
              },
            ],
          },
        ],
      },
    };
  if (/my week/i.test(input))
    return {
      reply: "Two busy days; Thursday's review overlaps lunch.",
      arguments: {
        title: "This week",
        kind: "timeline",
        groups: [
          {
            rows: [
              {
                title: "Design review: onboarding v2",
                detail: "Room 4B",
                start: fromNow(60),
                end: fromNow(120),
                source: "Work calendar",
                link: { label: "Join", url: "https://meet.example.com/xyz" },
              },
              {
                title: "Standup",
                detail: "Meet",
                start: fromNow(0, 1),
                end: fromNow(15, 1),
                source: "Work calendar",
                link: { label: "Join", url: "https://meet.example.com/abc" },
              },
              {
                title: "Lunch with Abel",
                start: fromNow(120, 1),
                end: fromNow(180, 1),
                source: "Personal calendar",
              },
              {
                title: "Quarterly planning",
                detail: "Main hall",
                start: fromNow(150, 1),
                end: fromNow(240, 1),
                source: "Work calendar",
              },
            ],
          },
        ],
      },
    };
  if (/AF board/i.test(input))
    return {
      reply: "Seven open, one blocked on the vendor.",
      arguments: {
        kind: "list",
        title: "AF board · open",
        url: "https://example.atlassian.net/boards/7",
        source: "Jira",
        stats: [
          { label: "Open", value: "7" },
          { label: "In progress", value: "2" },
          { label: "Blocked", value: "1" },
        ],
        more: {
          label: "and 3 more in To do · Open in Jira",
          url: "https://example.atlassian.net/boards/7?status=todo",
        },
        groups: [
          {
            label: "In progress",
            rows: [
              {
                key: "AF-512",
                title: "Retry failed webhook deliveries",
                url: "https://example.atlassian.net/browse/AF-512",
                badge: { label: "High", tone: "bad" },
                trailing: "2d",
              },
              {
                key: "AF-498",
                title: "Export report as CSV",
                url: "https://example.atlassian.net/browse/AF-498",
                badge: { label: "Medium" },
                trailing: "5d",
              },
            ],
          },
          {
            label: "Blocked",
            rows: [
              {
                key: "AF-471",
                title: "Rotate payment provider keys",
                detail: "Waiting on vendor",
                url: "https://example.atlassian.net/browse/AF-471",
                badge: { label: "Blocked", tone: "attention" },
                trailing: "9d",
              },
            ],
          },
          {
            label: "To do",
            rows: [
              {
                key: "AF-520",
                title: "Paginate the audit log",
                url: "https://example.atlassian.net/browse/AF-520",
                badge: { label: "Medium" },
                trailing: "1d",
              },
            ],
          },
        ],
      },
    };
  if (/my review/i.test(input))
    return {
      reply: "Two. The oldest has waited three days.",
      arguments: {
        kind: "list",
        title: "Waiting for your review",
        groups: [
          {
            rows: [
              {
                key: "#214",
                title: "Cache board queries per sprint",
                detail: "acme/billing · by tesfa · +182 −40",
                url: "https://github.example.com/acme/billing/pull/214",
                badge: { label: "Checks pass", tone: "good" },
                trailing: "3d",
                source: "GitHub",
              },
              {
                key: "#87",
                title: "Drop the legacy export endpoint",
                detail: "acme/reports · by lior · +12 −310",
                url: "https://bitbucket.example.com/acme/reports/pull-requests/87",
                badge: { label: "Checks fail", tone: "bad" },
                link: {
                  label: "Checks",
                  url: "https://bitbucket.example.com/acme/reports/pipelines/87",
                },
                trailing: "5h",
                source: "Bitbucket",
              },
            ],
          },
        ],
      },
    };
  if (/fizzy board/i.test(input))
    return {
      reply: "Six cards on ALX - FIT. One in review is overdue.",
      arguments: {
        title: "ALX - FIT",
        url: "https://app.fizzy.example/boards/3",
        kind: "board",
        source: "Fizzy",
        groups: [
          {
            label: "Priority",
            color: "orange",
            rows: [
              {
                key: "#107",
                title: "Update the document with the AI update notes",
                url: "https://app.fizzy.example/cards/107",
                people: ["Kalkidan Betre"],
                tags: ["docs"],
                progress: { done: 2, total: 5 },
                trailing: "Nov 12",
              },
              {
                key: "#108",
                title: "AI 200 interactive elements (review request)",
                url: "https://app.fizzy.example/cards/108",
                people: ["Mara Tesfaye", "Kalkidan Betre"],
                due: dayFromNow(1),
                trailing: "Nov 12",
              },
            ],
          },
          {
            label: "In Review",
            color: "blue",
            count: 9,
            rows: [
              {
                key: "#94",
                title: "SE 202 Redesign",
                url: "https://app.fizzy.example/cards/94",
                people: ["Kalkidan Betre"],
                due: dayFromNow(-3),
                trailing: "Nov 3",
              },
              {
                key: "#93",
                title: "Review and Fix of Understanding AI",
                due: dayFromNow(12),
                trailing: "Oct 25",
              },
            ],
          },
          { label: "Done", color: "green", rows: [] },
          {
            rows: [
              {
                key: "#96",
                title: "SE 202 Course Overview needs to be re-built",
                trailing: "Oct 30",
              },
              { key: "#95", title: "Salary Acc Change", trailing: "Oct 27" },
            ],
          },
        ],
      },
    };
  if (/card 107/i.test(input))
    return {
      reply: "It's in Priority with two of five steps done.",
      arguments: {
        title: "Update the document with the AI update notes",
        url: "https://app.fizzy.example/cards/107",
        kind: "item",
        source: "Fizzy",
        more: { label: "4 comments · last from Mara, Nov 12" },
        item: {
          key: "#107",
          fields: [
            {
              label: "Column",
              badge: { label: "Priority", tone: "attention" },
            },
            { label: "Assigned", people: ["Kalkidan Betre"] },
            { label: "Due", due: dayFromNow(1) },
            { label: "Tags", tags: ["docs", "ai"] },
            { label: "Board", value: "ALX - FIT" },
          ],
          body: "Fold the notes from the AI 200 update into the course document, then ask for a second read.",
          steps: [
            { label: "Collect the update notes", done: true },
            { label: "Draft section 3", done: true },
            { label: "Update the glossary" },
            { label: "Ask for a second read" },
            { label: "Publish" },
            { label: "Tell the cohort" },
          ],
        },
      },
    };
  return null;
}

const reply: Provider["streamSimple"] = (_model, context, options) => {
  const stream = createAssistantMessageEventStream();
  const latestUser = context.messages.findLastIndex((m) => m.role === "user");
  const toolResult = context.messages
    .slice(latestUser + 1)
    .findLast((m) => m.role === "toolResult");
  const user = context.messages.findLast((m) => m.role === "user");
  const input = user && typeof user.content === "string" ? user.content : "";
  const remember = /remember tea/i.test(input);
  const useNative = nativeWorkspace && /native workspace/i.test(input);
  // "be blunt", "my time zone" and "release notes" show a bot updating
  // itself, the owner and its skills.
  const self: { name: string; arguments: JsonObject } | null = /be blunt/i.test(
    input,
  )
    ? {
        name: "update_personality",
        arguments: {
          personality:
            "Be blunt and direct. Skip pleasantries and lead with the answer.",
        },
      }
    : /my time zone/i.test(input)
      ? {
          name: "update_owner_profile",
          arguments: { callMe: "Hana", timeZone: "Africa/Addis_Ababa" },
        }
      : /release notes/i.test(input)
        ? {
            // Again with "lead with fixes" to show the bot improving it.
            name: "save_skill",
            arguments: {
              name: "release-notes",
              description:
                "Write release notes from the week's merged pull requests, grouped by area.",
              body: /lead with fixes/i.test(input)
                ? "1. List the merged pull requests.\n2. Lead with fixes.\n3. Group the rest by area."
                : "1. List the merged pull requests.\n2. Group them by area.",
            },
          }
        : /send me the chart/i.test(input)
          ? {
              name: "send_file",
              arguments: { path: "/workspace/fixture/weekly-chart.png" },
            }
          : /send me the report/i.test(input)
            ? {
                name: "send_file",
                arguments: { path: "/workspace/fixture/weekly-report.pdf" },
              }
            : /hand off to (.+?): (.+)$/i.test(input)
              ? {
                  // "Hand off to Research (homelab): …" shows a handoff,
                  // to a bot on another runtime when one is linked.
                  name: "handoff_create",
                  arguments: {
                    bot: /hand off to (.+?): /i.exec(input)![1]!,
                    title: "Compare memory backends",
                    brief: /hand off to .+?: (.+)$/i.exec(input)![1]!,
                  },
                }
              : /send this to telegram/i.test(input)
                ? {
                    name: "send_to_channel",
                    arguments: {
                      platform: "telegram",
                      text: "Monday plan: ship the reconnect fix, then review the files PR.",
                    },
                  }
                : null;
  // "my schedule", "my week", "AF board", "my review", "fizzy board" and
  // "card 107" show the kinds of card.
  const card = fixtureCard(input);
  const ui = fixtureUi(input) ?? (card ? cardReply(card) : null);
  // "dentist", "clinic" and "inbox" show the three kinds of question. A
  // background run's report quotes its request, so it never asks again.
  const report = /Your background work on w-\d+/.test(input);
  const ask: JsonObject | null = report
    ? null
    : /dentist/i.test(input)
      ? {
          question: "Dr. Amare has three openings next week. Which one?",
          options: [
            { label: "Tue 9:30" },
            { label: "Wed 14:00" },
            { label: "Fri 11:15" },
          ],
        }
      : /clinic/i.test(input)
        ? {
            question: "Which clinic should I book?",
            options: [
              { label: "Bole", detail: "Tue 9:30 · 12 minutes away" },
              { label: "Kazanchis", detail: "Fri 11:15 · 25 minutes away" },
            ],
          }
        : /inbox/i.test(input)
          ? {
              question: "214 newsletters are over a year old. Delete them?",
              options: [{ label: "Delete 214" }, { label: "Keep them" }],
              danger: true,
            }
          : null;
  // "T3 Code thread" launches a thread through the fixture's T3 Code tools,
  // which links it to a work item.
  const launch = /t3 code thread/i.test(input);
  // Linked work coming back: the item's run retells T3 Code's message, and
  // the chat passes it on.
  const linkedReport = /<latest>/.test(input)
    ? "The T3 Code thread finished. It reproduced the timeout (the payment provider taking over 30 seconds) and opened acme/shop#42 on fix/checkout-timeout with a failing test and a retry fix."
    : report && /T3 Code thread finished/.test(input)
      ? "The checkout timeout thread is done: it reproduced the bug and opened a pull request with a fix. Want me to review it?"
      : undefined;
  const useTool =
    !linkedReport &&
    (/tool|approval/i.test(input) ||
      launch ||
      remember ||
      useNative ||
      !!ask ||
      !!self) &&
    !toolResult;
  const text = linkedReport
    ? linkedReport
    : ui && !toolResult
      ? ui
      : toolResult?.role === "toolResult" && launch
        ? launchReply(
            toolResult.content
              .flatMap((p) => (p.type === "text" ? [p.text] : []))
              .join(""),
          )
        : toolResult?.role === "toolResult"
          ? spokenResult(
              toolResult.content
                .flatMap((p) => (p.type === "text" ? [p.text] : []))
                .join(""),
            )
          : /code block/i.test(input)
            ? // "code block" shows fenced code, with and without a language.
              'List the folder with `ls`:\n\n```sh\nls -la ~/projects\n```\n\nOr in Rust:\n\n```rust\nfor entry in std::fs::read_dir(".")? {\n    println!("{}", entry?.path().display());\n}\n```\n\nAnd plain:\n\n```\nplain text, no language\n```'
            : `Let’s make some room for the day.\n\n1. **Choose one priority.** Start with the work that matters most.\n2. **Leave a little breathing room.** Keep a gap between meetings.\n3. **Close the loop.** Write down your next step before you finish.\n\nWhat would you like to focus on first?`;
  // "narrate" makes a step say what it is about to do before its call.
  const narration =
    useTool && /narrate/i.test(input)
      ? "I’ll check your calendar for tomorrow before I answer."
      : "";
  const message: AssistantMessage = {
    role: "assistant",
    content: useTool
      ? [
          ...(narration ? [{ type: "text" as const, text: "" }] : []),
          {
            type: "toolCall",
            id: "test-call",
            name: self
              ? self.name
              : launch
                ? "mcp_fixture_t3_thread_launch"
                : ask
                  ? "ask_owner"
                  : useNative
                    ? "bash"
                    : remember
                      ? "memory_retain"
                      : "mcp_fixture_execute",
            arguments: self
              ? self.arguments
              : launch
                ? {
                    title: "Reproduce the checkout timeout",
                    message:
                      "Investigate the checkout timeout and reproduce it with a failing test.",
                    modelSelection: {
                      provider: "claudeAgent",
                      model: "claude-opus-5-5",
                      options: { effort: "medium" },
                    },
                    workspaceStrategy: {
                      type: "worktree",
                      baseRef: "origin/main",
                      startFromOrigin: true,
                    },
                  }
                : ask
                  ? ask
                  : useNative
                    ? {
                        command:
                          "echo 'Created through Pi bash' > /workspace/from-chat.txt; cat /workspace/from-chat.txt",
                      }
                    : remember
                      ? { content: "Owner prefers jasmine tea", kind: "fact" }
                      : {
                          code: 'return calendar.events.list({ date: "2026-10-21" });',
                        },
          },
        ]
      : [{ type: "text", text: "" }],
    api: model.api,
    provider: "openrouter",
    model: _model.id,
    stopReason: useTool ? "toolUse" : "stop",
    timestamp: Date.now(),
    usage: {
      input: 24,
      output: 64,
      totalTokens: 88,
      cacheRead: 0,
      cacheWrite: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
  void (async () => {
    stream.push({ type: "start", partial: structuredClone(message) });
    // "provider error" in a message shows how a failed reply reads.
    if (/provider error/i.test(input)) {
      stream.push({
        type: "error",
        reason: "error",
        error: {
          ...message,
          stopReason: "error",
          errorMessage:
            "429 Too Many Requests: rate limit reached for requests per minute. Try again in 20s.",
        },
      });
      return;
    }
    const said = useTool ? narration : text;
    if (said) {
      // A reply with UI blocks is long: it streams in bigger pieces.
      const piece = ui ? /.{1,96}/gs : /.{1,8}/gs;
      for (const delta of said.match(piece) ?? []) {
        await delay(90);
        if (options?.signal?.aborted) break;
        const content = message.content[0];
        if (content.type === "text") content.text += delta;
        stream.push({
          type: "text_delta",
          contentIndex: 0,
          delta,
          partial: structuredClone(message),
        });
      }
    }
    stream.push({
      type: "done",
      reason: useTool ? "toolUse" : "stop",
      message,
    });
  })();
  return stream;
};
models.setProvider({
  id: "openrouter",
  name: "Fixture",
  getModels: () => [
    model,
    { ...model, id: "acceptance-alternate", name: "Acceptance alternate" },
    ...(process.env.RAPHIE_FIXTURE_MODEL_CATALOG === "long"
      ? Array.from({ length: 100 }, (_, index) => ({
          ...model,
          id: `${index % 2 ? "fixture-a" : "fixture-b"}/model-${index}`,
          name: `Fixture model ${index}`,
        }))
      : []),
  ],
  auth: {
    apiKey: {
      name: "Fixture",
      resolve: async () => ({ auth: { apiKey: "test" } }),
    },
  },
  stream: (m, c, o) => reply(m, c, { signal: o?.signal }),
  streamSimple: reply,
});
const fixtureProvider = models.getProvider("openrouter")!;
const install = new InstallSettingsStore(join(directory, "install.sqlite"));
const collector = await openLocalOtlp(join(directory, "traces.sqlite"));
const exporter = await createTelemetry({ endpoint: collector.endpoint });
const telemetry = switchableTelemetry(exporter, () => install.telemetryEnabled);
const identity = {
  ...(await appDataIdentity(directory)),
  kind: "fixture" as const,
};
// The first bot, the one the fixture's data and tools are for.
let app!: Gateway;

async function openFirst(botId: string, path: string): Promise<BotRuntime> {
  const settings = await BackendSettings.open(join(path, "settings.sqlite"), {
    models,
    credentialKeyStore: memoryCredentialKeyStore(),
    defaultModel: model.id,
    verifyKey: async (key) => {
      if (key !== "fixture" && key !== "fixture-browser-key")
        throw new Error("Invalid fixture key");
    },
  });
  await settings.addConnection({
    provider: "openrouter",
    name: "Fixture",
    apiKey: "fixture",
  });
  const memory = new RuntimeMemory(
    join(path, "memory.sqlite"),
    settings,
    settings.connectionGate,
    botId,
  );
  // Opt-in inventory for browsing/pagination acceptance; always disposable data.
  if (process.env.RAPHIE_FIXTURE_MEMORY_HISTORY === "true") {
    for (let index = 1; index <= 60; index++) {
      const suffix = String(index).padStart(3, "0");
      await memory.retain({
        id: `fixture-memory-${suffix}`,
        content:
          index === 7
            ? "Fixture preference: jasmine tea"
            : `Fixture memory ${suffix}: a synthetic preference for browsing acceptance.`,
        kind: index % 2 ? "fact" : "experience",
        source: `fixture:memory-${suffix}`,
        eventTime: Date.now() - index * 1000,
      });
    }
  }
  app = await Gateway.open({
    containerNamePrefix: "raphie-test",
    identity,
    deferResume: true,
    // Linked work is checked often, so a launched thread finishes in view.
    linkedWorkEveryMs: 5_000,
    memory,
    modelConnectionGate: settings.connectionGate,
    directory: path,
    botId,
    models,
    model: settings.model,
    telemetry: botTelemetry(telemetry, botId),
    mcp: {
      identity: "acceptance",
      client: {
        server: { name: "fixture", version: "1" },
        tools: [
          {
            name: "execute",
            description: "Fixture calendar lookup",
            inputSchema: {
              type: "object",
              properties: { code: { type: "string" } },
            },
          },
          // T3 Code's thread tools, so a launch links to a work item.
          ...["t3_thread_launch", "t3_thread_read", "t3_thread_wait"].map(
            (name) => ({
              name,
              description: `T3 Code ${name.replaceAll("_", " ")}`,
              inputSchema: { type: "object" as const, properties: {} },
            }),
          ),
        ],
        call: async (name) =>
          name === "t3_thread_read"
            ? {
                content: [
                  { type: "text", text: JSON.stringify(fixtureThread()) },
                ],
              }
            : name === "t3_thread_launch"
              ? {
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify({
                        threadId: "5f1c2a90",
                        title: "Reproduce the checkout timeout",
                        link: "[Reproduce the checkout timeout](t3-thread://v2/fixture/5f1c2a90)",
                        status: "starting",
                      }),
                    },
                  ],
                }
              : {
                  content: [
                    {
                      type: "text",
                      text: "Calendar checked. You have a planning session at 10:00 and the afternoon is clear.",
                    },
                  ],
                },
        close: async () => {},
      },
    },
  });
  // "send this to telegram" reaches a private Telegram chat the fixture
  // knows, as if the owner had written from it; nothing is really sent. It
  // counts as connected once the bot host has wired the real check, below.
  await app.root.commit(async (tx) => {
    rememberDirectChat(await tx.doc(ChannelHomes), {
      provider: "telegram",
      owner: "owner",
      connectionId: "telegram:fixture",
      conversation: "telegram:7300112233",
      userId: "7300112233",
    });
  }, durableContext);
  // "send me the chart" and "send me the report" send these.
  await app.workspace
    .putFile("/workspace/fixture/weekly-chart.png", fixtureChart())
    .catch(() => {});
  await app.workspace
    .putFile(
      "/workspace/fixture/weekly-report.pdf",
      new TextEncoder().encode("%PDF-1.4\n% Fixture weekly report\n%%EOF\n"),
    )
    .catch(() => {});
  if (process.env.RAPHIE_FIXTURE_WORKSPACE_FILES === "true") {
    await app.workspace.execute(
      "fixture",
      "workspace-seed",
      "mkdir reports; echo 'A workspace report' > reports/summary.txt; echo AP8= | base64 -d > sample.bin; echo '<h1>Download only</h1>' > 'report 中文.html'; ln -s reports/summary.txt latest",
    );
  }
  if (nativeWorkspace) {
    await app.saveSandboxSettings({
      ...(await app.workspace.info()).settings,
      provider: "container",
      hostNetworkAcknowledged: true,
    });
    await app.workspace
      .env("fixture-seed")
      .exec(
        "mkdir -p reports; echo 'Live container report' > reports/summary.txt; ln -s reports/summary.txt latest",
        {},
        durableContext,
      );
  }
  // Opt-in dense UI fixture: synthetic history stays inside the disposable database.
  if (process.env.RAPHIE_FIXTURE_LONG_HISTORY === "true") {
    await app.root.commit(async (tx) => {
      const created = await tx.createConversation({
        ownership: { kind: "ownerless" },
      });
      const state = await tx.doc(Chats);
      const now = Date.now();
      state.conversations.push({
        id: created.id,
        sessionId: newSessionId(),
        title: "Scroll layout acceptance",
        createdAt: now,
        chat: true,
      });
      for (let n = 0; n < 60; n++) {
        const id = crypto.randomUUID();
        state.turns.push({
          id,
          requestKey: `fixture:${n}`,
          fingerprint: "fixture",
          conversationId: created.id,
          source: "web",
          text: `Question ${n + 1}: review the plan`,
          createdAt: now + n,
          status: "done",
          ...(n === 56
            ? {
                compaction: {
                  at: now + n,
                  reason: "threshold" as const,
                  summary:
                    "## Goal\nReview the launch plan question by question.\n\n## Constraints & Preferences\n- Keep replies short; tables over prose.\n\n## Progress\n### Done\n- [x] Questions 1–55 reviewed\n\n### In Progress\n- [ ] The remaining questions\n\n## Key Decisions\n- **Ship Thursday**: the owner confirmed the date in question 12.\n\n## Next Steps\n1. Answer question 57\n\n## Critical Context\n- (none)",
                },
              }
            : {}),
          answer: `Reply ${n + 1}. Here is a longer response to exercise transcript scrolling.\n\n${"A useful paragraph with enough detail to wrap across the available width. ".repeat(6)}\n\n\`\`\`ts\n${"const value = 'a deliberately wide code sample for horizontal scrolling'; ".repeat(8)}\n\`\`\`\n\n| Step | Result |\n| --- | --- |\n| Check | Passed |`,
        });
        record(
          await tx.doc(Activity),
          "run.completed",
          `Fixture reply ${n + 1}`,
          {
            conversationId: created.id,
            runId: id,
            details: {
              rows: Array.from({ length: 40 }, (_, index) => ({
                index,
                value: "Detailed fixture data",
              })),
            },
          },
        );
      }
    }, durableContext);
  }
  // Opt-in work items: one running in the background, and results that came
  // back to the chat, completed and cancelled.
  if (process.env.RAPHIE_FIXTURE_WORK === "true") {
    await app.root.commit(async (tx) => {
      const state = await tx.doc(Chats);
      let chat = state.conversations.find((c) => c.chat);
      if (!chat) {
        const created = await tx.createConversation({
          ownership: { kind: "ownerless" },
        });
        chat = {
          id: created.id,
          sessionId: newSessionId(),
          title: "Chat",
          createdAt: Date.now(),
          chat: true,
        };
        state.conversations.push(chat);
      }
      const now = Date.now();
      const turn = (
        id: string,
        at: number,
        text: string,
        answer: string,
        work?: {
          itemId: string;
          title: string;
          outcome: "completed" | "cancelled";
          request?: string;
        },
      ) =>
        state.turns.push({
          id,
          requestKey: `fixture:${id}`,
          fingerprint: "fixture",
          conversationId: chat.id,
          source: "web",
          text,
          createdAt: at,
          status: "done",
          answer,
          ...(work ? { work: { ...work, kind: "result" as const } } : {}),
        });
      turn(
        "work-ask",
        now - 600_000,
        "Can you look into venues for the offsite, and check the catering quotes?",
        "On it. I've started both in the background and will tell you what comes back.",
      );
      turn(
        "work-venues",
        now - 300_000,
        "Your background work on w-2 ended.",
        "Three venues have the second week of December free: two in Lisbon and one in Porto. The Porto one is cheapest and has a meeting room for 30.",
        {
          itemId: "w-2",
          title: "Venue research",
          outcome: "completed",
          request:
            "Can you look into venues for the offsite, and check the catering quotes?",
        },
      );
      turn(
        "work-catering",
        now - 120_000,
        "Your background work on w-3 ended.",
        "I stopped the catering comparison, as you asked. Nothing was booked.",
        {
          itemId: "w-3",
          title: "Catering quotes",
          outcome: "cancelled",
          // Both opened by the same message.
          request:
            "Can you look into venues for the offsite, and check the catering quotes?",
        },
      );
      // A scheduled job's run, posted to the chat as the bot's message.
      state.turns.push({
        id: "work-job",
        requestKey: "fixture:work-job",
        fingerprint: "fixture",
        conversationId: chat.id,
        source: "web",
        text: "",
        createdAt: now - 60_000,
        status: "done",
        answer:
          "Good morning. You have two meetings today, and the venue shortlist is waiting for your pick.",
        scheduled: { name: "Morning brief" },
        work: {
          itemId: "w-4",
          title: "Morning brief",
          kind: "result",
          outcome: "completed",
        },
      });
      const work = await tx.doc(WorkItems);
      const item = (
        id: string,
        title: string,
        extra: Record<string, unknown>,
      ) => ({
        id,
        title,
        status: "active" as const,
        notes: "",
        opened: { at: now - 600_000, by: "bot" as const },
        updatedAt: now - 60_000,
        ...extra,
      });
      work.items.push(
        item("w-1", "Flights to Lisbon", {
          notes: "Comparing direct flights for the first week of December.",
          run: { startedAt: now - 60_000, turnId: "fixture-running" },
        }),
        item("w-2", "Venue research", {
          result: {
            text: "Three venues have the second week of December free.",
            at: now - 300_000,
            turnId: "work-venues",
          },
        }),
        item("w-5", "Compare memory backends", {
          status: "waiting",
          waitingOn: "Research to finish",
          notes: "Compare Hindsight and Honcho and recommend one.",
          origin: {
            kind: "handoff-sent",
            handoffId: "fixture-handoff",
            bot: { id: "research", name: "Research" },
          },
          run: { id: "handoff:fixture-handoff:0", startedAt: now - 30_000 },
        }),
        item("w-4", "Morning brief", {
          notes: "Summarise today's calendar and open work.",
          origin: { kind: "job", jobId: "fixture-job" },
          nextAt: now + 20 * 3_600_000,
          result: {
            text: "Good morning. You have two meetings today.",
            at: now - 60_000,
            turnId: "work-job",
          },
        }),
      );
      work.items.push(
        item("w-6", "Tidy the reports folder", {
          notes: "Remove reports older than a month.",
        }),
        item("w-11", "Clean up the inbox", {
          notes: "Clear out old newsletters.",
        }),
      );
      // Jobs that ran more recently than the items above: the Work page and
      // the bot's list still put them last, the running one first among them.
      const jobs = [
        "Newsletter digest",
        "Backup check",
        "Price watch: flights to Lisbon",
        "Weekly expenses",
      ];
      jobs.forEach((title, n) =>
        work.items.push(
          item(`w-${7 + n}`, title, {
            origin: { kind: "job", jobId: `fixture-job-${n}` },
            nextAt: now + (n + 1) * 3_600_000,
            updatedAt: now - n * 1_000,
            ...(n === 2
              ? { run: { id: "fixture-job-run", startedAt: now - 5_000 } }
              : {}),
          }),
        ),
      );
      // Enough for the Work page to group, fold and search: one waiting on
      // the owner with a reminder, parked ones, and a long run of closed ones.
      work.items.push(
        item("w-12", "Kitchen renovation quotes", {
          status: "waiting",
          waitingOn: "your budget ceiling",
          reminderAt: now + 26 * 3_600_000,
          notes:
            "Asked five contractors for quotes on the kitchen: cabinets, counters and moving the sink.\n\n- Ortega: €16.8k, six weeks\n- Haus+: €14.2k, ten weeks\n- Vela: €15.1k, excludes plumbing\n\nWaiting on Brandt and Kuchenwerk.",
          result: {
            text: "Three of five contractors replied; the cheapest is €14.2k.",
            at: now - 86_400_000,
          },
          opened: { at: now - 7 * 86_400_000, by: "owner" },
        }),
        item("w-13", "Renew the car registration", {
          status: "deferred",
          notes: "Due in March; nothing to do before February.",
        }),
        item("w-14", "Book a dentist appointment", { status: "deferred" }),
      );
      for (let n = 0; n < 26; n++)
        work.items.push(
          item(`w-${15 + n}`, `Closed task ${n + 1}`, {
            status: n % 5 === 4 ? "dropped" : "done",
            notes: "Finished in an earlier week.",
            closed: { at: now - (n + 1) * 86_400_000, by: "bot" },
            updatedAt: now - (n + 1) * 86_400_000,
          }),
        );
      work.next = 41;
      // A real run, which stops for an approval: the chat shows it.
      await app.workRuns.start(
        tx,
        "w-6",
        "Remove the reports older than a month from the reports folder.",
      );
      // And one that stops for a question: answered, it leaves a receipt.
      await app.workRuns.start(
        tx,
        "w-11",
        "Clean up the inbox: old newsletters can go.",
      );
    }, durableContext);
  }
  settings.onChange = () => {
    app.chats.model = settings.model;
  };
  memory.isBusy = settings.isBusy = async () =>
    (await app.chats.state()).turns.some((turn) => turn.status === "pending");
  return {
    gateway: app,
    settings,
    memory,
    close: async () => {
      await app.close();
      memory.close();
      settings.close();
    },
  };
}

const telegram = new FakeTelegram();
let first: string | undefined;
const bots = await BotHost.open(
  directory,
  async (botId, path) => {
    // The host seeds and opens the first bot before any other.
    first ??= botId;
    if (botId === first) return openFirst(botId, path);
    const botModels = createModels();
    botModels.setProvider(fixtureProvider);
    const botSettings = await BackendSettings.open(
      join(path, "settings.sqlite"),
      {
        models: botModels,
        credentialKeyStore: memoryCredentialKeyStore(),
        defaultModel: model.id,
        verifyKey: async () => {},
      },
    );
    const botMemory = new RuntimeMemory(
      join(path, "memory.sqlite"),
      botSettings,
      botSettings.connectionGate,
      botId,
    );
    const gateway = await Gateway.open({
      containerNamePrefix: "raphie-test",
      deferResume: true,
      directory: path,
      botId,
      telemetry: botTelemetry(telemetry, botId),
      models: botModels,
      model: botSettings.model,
      memory: botMemory,
      modelConnectionGate: botSettings.connectionGate,
    });
    botSettings.onChange = () => {
      gateway.chats.model = botSettings.model;
    };
    botMemory.isBusy = botSettings.isBusy = async () =>
      (await gateway.chats.state()).turns.some(
        (turn) => turn.status === "pending",
      );
    return {
      gateway,
      settings: botSettings,
      memory: botMemory,
      close: async () => {
        await gateway.close();
        botMemory.close();
        botSettings.close();
      },
    };
  },
  {
    keyStore: memoryCredentialKeyStore(),
    // Telegram traffic goes to a local fake; the fixture never contacts Telegram.
    telegram: { apiBase: telegram.url, pollSeconds: 1 },
  },
  { identity, settings: install },
);
// A job saved before Raphie recorded who makes a job: Settings asks the
// owner to confirm it.
{
  const jobs = bots.runtime(first!).jobs!;
  const [legacy] = await jobs.add({
    name: "Morning brief",
    prompt: "Summarize my calendar and unread mail.",
    everyMinutes: 1440,
    firstRunAt: Date.now() + 6 * 3_600_000,
  });
  await app.root.commit(async (tx) => {
    delete (await tx.doc(Jobs)).items.find((j) => j.id === legacy!.id)!
      .confirmed;
  }, durableContext);
}
// A job with a page-long prompt, for the Work page to clamp.
if (process.env.RAPHIE_FIXTURE_WORK === "true")
  await bots.runtime(first!).jobs!.add({
    name: "Weekly competitor pricing report",
    prompt: [
      "## What to check",
      "",
      "- Pricing pages of Acme, Northwind, Globex and Initech: every tier, monthly and annual.",
      "- New add-ons, seat minimums or usage caps.",
      "- Only what changed since last week; skip the report if nothing moved.",
      "",
      "## How to report",
      "",
      "One table per competitor with the old and new price. Flag anything over 5% in **bold**. Save the raw page snapshots under `pricing/` in the workspace.",
      "",
      "## Notes",
      "",
      "Globex hides annual prices behind a form; use the sales PDF from October and say that it may be stale.",
      "",
      "Northwind prices by region. Check the US and EU pages and report both when they differ.",
      "",
      "## Skip",
      "",
      "- Enterprise tiers that say “contact sales”.",
      "- Promotions shorter than a week.",
      "- Blog announcements with no change on a pricing page.",
      "",
      "## If something breaks",
      "",
      "If a page will not load or looks redesigned, say which one in the result and carry on with the rest.",
    ].join("\n"),
    everyMinutes: 7 * 1440,
    firstRunAt: Date.now() + 3 * 86_400_000,
  });
// Override the ports to run beside a real runtime.
// No Telegram is connected in the fixture: its known private chat counts as usable.
const realAvailable = app.home.available;
app.home.available = (address) =>
  address.provider === "telegram" || realAvailable(address);
const server = await startServer(bots, {
  install,
  identity,
  telemetry,
  diagnostics: collector.traces,
  port: Number(process.env.RAPHIE_FIXTURE_PORT ?? 4317),
  // Pretend to be another release, to see how clients take a mismatch.
  ...(process.env.RAPHIE_FIXTURE_VERSION
    ? { version: process.env.RAPHIE_FIXTURE_VERSION }
    : {}),
  webOrigin: process.env.RAPHIE_FIXTURE_WEB_ORIGIN ?? "http://127.0.0.1:4321",
});
console.log(`Browser fixture: ${server.url}`);
console.log(
  `Fake Telegram API: ${telegram.url} (token ${telegram.token}; POST /__text {"user":1,"text":"/pair CODE"})`,
);
await new Promise<void>((done) => {
  process.once("SIGINT", done);
  process.once("SIGTERM", done);
});
await server.close();
await bots.close();
await telegram.stop();
await exporter.close();
await collector.close();
install.close();
await rm(directory, { recursive: true, force: true });

/** A 640×360 bar chart as a PNG, drawn without any image library. */
function fixtureChart() {
  const width = 640;
  const height = 360;
  const bars = [0.42, 0.68, 0.55, 0.81, 0.63, 0.9, 0.74];
  const rows: number[] = [];
  for (let y = 0; y < height; y++) {
    rows.push(0);
    for (let x = 0; x < width; x++) {
      const slot = Math.floor((x - 40) / 80);
      const inBar =
        slot >= 0 &&
        slot < bars.length &&
        (x - 40) % 80 >= 14 &&
        (x - 40) % 80 < 66 &&
        y > 330 - bars[slot]! * 280 &&
        y < 330;
      const axis = y === 330 && x >= 30 && x < 610;
      const [red, green, blue] = inBar
        ? [74, 122, 87]
        : axis
          ? [111, 107, 97]
          : [253, 252, 248];
      rows.push(red, green, blue);
    }
  }
  const crc = (bytes: Uint8Array) => {
    let c = ~0;
    for (const byte of bytes) {
      c ^= byte;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
    return out;
  };
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8);
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", new Uint8Array(deflateSync(new Uint8Array(rows)))),
    chunk("IEND", new Uint8Array()),
  ];
  const png = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    png.set(part, at);
    at += part.length;
  }
  return png;
}
