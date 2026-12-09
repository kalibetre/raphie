import { readFileSync } from "node:fs";

/** Set by `bun build --define` for a release executable. */
declare const __RAPHIE_VERSION__: string | undefined;

/**
 * The Raphie release this runtime is, as clients compare it with their own:
 * `v0.5.0`. A release executable is stamped at build time; an install from
 * source keeps it in `.raphie-build` at the repository root (its second
 * line). Anything else is `development`, which never counts as a mismatch.
 */
export function releaseVersion(): string {
  if (typeof __RAPHIE_VERSION__ === "string") return __RAPHIE_VERSION__;
  try {
    const version = readFileSync(
      new URL("../../../../../.raphie-build", import.meta.url),
      "utf8",
    )
      .trim()
      .split("\n")[1]
      ?.trim();
    if (version) return version;
  } catch {
    // A source checkout has no release metadata.
  }
  return "development";
}
