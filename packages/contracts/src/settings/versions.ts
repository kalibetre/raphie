/**
 * Whether a client and a runtime of two Raphie releases still understand
 * each other. Releases share an API within one minor line (`0.5.0`,
 * `0.5.3`, a `0.5.4-nightly…`); a new minor (or major) may change it. So
 * only the major and minor numbers are compared. A build that isn't a
 * release, such as `development`, never counts as a mismatch.
 *
 * The desktop app has the same rule in `core/src/updates.rs`.
 */
export type VersionGap = "runtime-newer" | "runtime-older";

/** `[major, minor]` of `v1.2.3`, `1.2.3` or `1.2.3-nightly…`; `undefined` for anything else. */
export function releaseLine(version: string): [number, number] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version.trim());
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2])];
}

/** How the runtime's release stands to the client's, or `undefined` when they match. */
export function versionGap(
  client: string,
  runtime: string | undefined,
): VersionGap | undefined {
  const mine = releaseLine(client);
  const theirs = runtime === undefined ? undefined : releaseLine(runtime);
  if (!mine || !theirs) return undefined;
  const order = theirs[0] - mine[0] || theirs[1] - mine[1];
  if (order > 0) return "runtime-newer";
  if (order < 0) return "runtime-older";
  return undefined;
}

/** A version as people read it: `v0.5.0`. */
export function shownVersion(version: string) {
  const trimmed = version.trim();
  return trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
}
