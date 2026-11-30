import { expect, test } from "bun:test";

import type { WorkItem } from "@raphie/contracts";

import {
  groupOpen,
  linkedHref,
  linkedState,
  matchesWork,
  workSource,
} from "../src/domains/settings/application/work-list";

const at = Date.UTC(2026, 10, 26);

const make = (id: string, patch: Partial<WorkItem> = {}): WorkItem => ({
  id,
  title: id,
  status: "active",
  notes: "",
  opened: { at, by: "owner" },
  updatedAt: at,
  ...patch,
});

test("open items group as running, waiting, active and parked, newest change first", () => {
  const groups = groupOpen([
    make("w-1"),
    make("w-2", { updatedAt: at + 1 }),
    make("w-3", { status: "waiting" }),
    make("w-4", { status: "waiting", run: { startedAt: at } }),
    make("w-5", { status: "deferred" }),
    // A job changed last still follows the bot's own items.
    make("w-7", { updatedAt: at + 9, origin: { kind: "job", jobId: "j" } }),
    // A status from a newer runtime.
    make("w-6", { status: "paused" as WorkItem["status"], updatedAt: at - 1 }),
  ]);
  expect(groups.working.map((i) => i.id)).toEqual(["w-4"]);
  expect(groups.waiting.map((i) => i.id)).toEqual(["w-3"]);
  expect(groups.active.map((i) => i.id)).toEqual(["w-2", "w-1", "w-6", "w-7"]);
  expect(groups.parked.map((i) => i.id)).toEqual(["w-5"]);
});

test("search matches every word across the title, notes, result and other bot", () => {
  const item = make("w-7", {
    title: "Kitchen quotes",
    notes: "Ortega is fastest",
    origin: {
      kind: "handoff-sent",
      handoffId: "h-1",
      bot: { id: "b", name: "Researcher" },
    },
  });
  expect(matchesWork(item, "kitchen ORTEGA")).toBe(true);
  expect(matchesWork(item, "researcher")).toBe(true);
  expect(matchesWork(item, "w-7")).toBe(true);
  expect(matchesWork(item, "kitchen plumbing")).toBe(false);
  expect(matchesWork(item, "  ")).toBe(true);
  expect(workSource(item)).toBe("handoff");
  expect(workSource(make("w-8", { origin: { kind: "job", jobId: "j" } }))).toBe(
    "job",
  );
  expect(workSource(make("w-9"))).toBe("chat");
});

test("linked work reads in words, opens only at safe addresses and is searchable", () => {
  const link = { app: "T3 Code", ref: "t-1", title: "Reproduce the bug" };
  expect(linkedState({ ...link, state: "rolled_back" })).toBe("Rolled back");
  expect(linkedState({ ...link, state: "running", needsOwner: true })).toBe(
    "Needs you",
  );
  expect(linkedState(link)).toBeUndefined();
  expect(linkedHref("t3-thread://v2/env/t-1")).toBe("t3-thread://v2/env/t-1");
  expect(linkedHref("https://example.com/x")).toBe("https://example.com/x");
  expect(linkedHref("javascript://alert(1)")).toBeUndefined();
  expect(linkedHref("data://x")).toBeUndefined();
  expect(linkedHref("see the sidebar")).toBeUndefined();
  expect(linkedHref(undefined)).toBeUndefined();
  const item = make("w-9", {
    link: { ...link, branch: "fix/checkout-timeout" },
  });
  expect(matchesWork(item, "t3 checkout")).toBe(true);
  expect(matchesWork(item, "reproduce")).toBe(true);
});
