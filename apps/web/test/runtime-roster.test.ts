import { expect, test } from "bun:test";

import type { BotProfile } from "@raphie/contracts";

import {
  parseRosterCopy,
  rosterCopy,
  runtimeRoster,
} from "../src/domains/settings/application/runtime-roster";
import { presence } from "../src/domains/settings/application/team-presence";

const bot = (id: string, name: string) => ({ id, name }) as BotProfile;
const copy = {
  runtimeId: "r-1",
  name: "homelab",
  bots: [bot("a", "Raphie"), bot("b", "Research")],
};

test("a runtime that answers shows what it lists, not the copy", () => {
  const roster = runtimeRoster(
    { bots: [bot("a", "Raphie")], failed: false, name: "attic" },
    copy,
  );
  expect(roster.bots.map((b) => b.id)).toEqual(["a"]);
  expect(roster).toMatchObject({ name: "attic", reachable: true });
  expect(roster.missing).toBe(false);
});

test("a runtime that cannot be reached shows its last bots, offline", () => {
  // Never answered since the page opened: the copy stands in.
  const cold = runtimeRoster({ failed: true }, copy);
  expect(cold.bots.map((b) => b.name)).toEqual(["Raphie", "Research"]);
  expect(cold).toMatchObject({
    runtimeId: "r-1",
    name: "homelab",
    reachable: false,
    missing: false,
  });
  // Stopped answering later: what it said last stays.
  const later = runtimeRoster(
    { bots: [bot("a", "Raphie")], failed: true },
    copy,
  );
  expect(later.bots.map((b) => b.id)).toEqual(["a"]);
  expect(later.reachable).toBe(false);
  // Nothing to show at all.
  expect(runtimeRoster({ failed: true }).missing).toBe(true);
  // Waiting for the first answer: the copy, not yet offline.
  expect(runtimeRoster({ failed: false }, copy)).toMatchObject({
    reachable: true,
    missing: false,
  });
});

test("only a stored roster is read back as one", () => {
  expect(parseRosterCopy(JSON.stringify(copy))?.bots).toHaveLength(2);
  expect(parseRosterCopy(null)).toBeUndefined();
  expect(parseRosterCopy("not json")).toBeUndefined();
  expect(parseRosterCopy(JSON.stringify({ bots: "no" }))).toBeUndefined();
});

test("an offline teammate is offline, whatever it last said", () => {
  const waiting = [{ waiting: true }] as Parameters<typeof presence>[0];
  expect(presence(waiting, () => 0, true, true)).toEqual({
    state: "offline",
    label: "Offline",
  });
});

test("a kept copy holds only what the roster draws", () => {
  const full = {
    id: "a",
    name: "Raphie",
    description: "Helps",
    color: "#336699",
    personality: "Private.",
    instructions: "Private too.",
  } as BotProfile;
  expect(rosterCopy([full], { name: "homelab" })).toEqual({
    name: "homelab",
    bots: [{ id: "a", name: "Raphie", description: "Helps", color: "#336699" }],
  });
});
