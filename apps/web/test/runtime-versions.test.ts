import { expect, test } from "bun:test";

import {
  releaseLine,
  shownVersion,
  versionGap,
} from "@raphie/contracts/versions";

test("releases of one minor line still understand each other", () => {
  expect(versionGap("v0.5.0", "v0.5.3")).toBeUndefined();
  expect(versionGap("0.5.2", "v0.5.0")).toBeUndefined();
  // A nightly is one patch past the newest release: the same line.
  expect(versionGap("v0.5.0", "v0.5.1-nightly.20261209.1.1")).toBeUndefined();
});

test("a new minor or major is a mismatch, whichever side has it", () => {
  expect(versionGap("v0.5.0", "v0.6.0")).toBe("runtime-newer");
  expect(versionGap("v0.5.4", "v1.0.0")).toBe("runtime-newer");
  expect(versionGap("v0.6.0", "v0.5.9")).toBe("runtime-older");
  expect(versionGap("v1.0.0", "v0.9.0")).toBe("runtime-older");
});

test("a build that isn't a release, or a runtime that doesn't say, never is", () => {
  expect(versionGap("development", "v0.6.0")).toBeUndefined();
  expect(versionGap("v0.5.0", "development")).toBeUndefined();
  expect(versionGap("v0.5.0", undefined)).toBeUndefined();
  expect(releaseLine("0.5")).toBeUndefined();
  expect(releaseLine("v0.5.0+build.3")).toEqual([0, 5]);
  expect(shownVersion("0.5.0")).toBe("v0.5.0");
  expect(shownVersion("v0.5.0")).toBe("v0.5.0");
});
