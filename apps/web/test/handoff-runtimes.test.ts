import { expect, test } from "bun:test";

import type { HandoffLink, PairedRuntimeView } from "@raphie/contracts";

import {
  botLabel,
  runtimeKey,
} from "../src/domains/conversations/application/handoffs.ts";
import {
  linkRows,
  linkStatus,
} from "../src/domains/settings/application/handoff-links.ts";

const homelab = { id: "homelab-id", name: "homelab" };

test("a bot on another runtime is named with it", () => {
  expect(botLabel({ id: "b", name: "Research" })).toBe("Research");
  expect(botLabel({ id: "b", name: "Research", runtime: homelab })).toBe(
    "Research (homelab)",
  );
});

test("a handoff's other bot opens on its own runtime, or not at all when unpaired", () => {
  // Beside the bot in view: the same runtime, whichever that is.
  expect(runtimeKey(undefined, "homelab-id", "laptop-id", [])).toBe(
    "homelab-id",
  );
  // This host's own runtime is the empty key.
  expect(
    runtimeKey({ id: "laptop-id", name: "laptop" }, "homelab-id", "laptop-id", [
      "homelab-id",
    ]),
  ).toBe("");
  expect(runtimeKey(homelab, "", "laptop-id", ["homelab-id"])).toBe(
    "homelab-id",
  );
  expect(runtimeKey(homelab, "", "laptop-id", [])).toBeNull();
});

test("each paired runtime shows whether this runtime's bots may hand it tasks", () => {
  const runtime = {
    id: "homelab-id",
    name: "homelab",
    address: "https://homelab.example",
    paired: true,
  } as PairedRuntimeView;
  const link: HandoffLink = {
    id: "g",
    runtime: homelab,
    address: runtime.address,
    state: "reachable",
    checkedAt: 1,
    bots: [{ id: "b", name: "Research" }],
  };
  expect(linkStatus(linkRows([runtime], [])[0]!)).toContain("can’t hand tasks");
  expect(linkStatus(linkRows([runtime], [link])[0]!)).toBe(
    "Your bots here can hand tasks to its 1 bot.",
  );
  expect(
    linkStatus({ runtime, link: { ...link, state: "unreachable" } }),
  ).toContain("wait until it’s back");
  expect(
    linkStatus({ runtime, link: { ...link, state: "refused" } }),
  ).toContain("no longer accepts");
});
