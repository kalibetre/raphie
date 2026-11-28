import { expect, test } from "bun:test";

import type { WorkItem } from "@raphie/contracts";

import {
  groupOpen,
  isLong,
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
  ]);
  expect(groups.working.map((i) => i.id)).toEqual(["w-4"]);
  expect(groups.waiting.map((i) => i.id)).toEqual(["w-3"]);
  expect(groups.active.map((i) => i.id)).toEqual(["w-2", "w-1"]);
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

test("text is long past 8 lines or 600 characters", () => {
  expect(isLong("short")).toBe(false);
  expect(isLong("a\n".repeat(9))).toBe(true);
  expect(isLong("a".repeat(601))).toBe(true);
});
