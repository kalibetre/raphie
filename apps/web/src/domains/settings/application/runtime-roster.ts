import type { BotProfile } from "@raphie/contracts";

/** What the roster draws of a bot, and all a kept copy holds. */
export type RosterBot = Pick<
  BotProfile,
  "id" | "name" | "description" | "color"
>;

/**
 * The last bot list a runtime gave, kept by the client so the runtime's bots
 * still show while it cannot be reached. Mirrors the desktop's `rosters.rs`.
 */
export type RosterCopy = {
  /** The runtime's identity, when it was known. */
  runtimeId?: string;
  name?: string;
  bots: RosterBot[];
};

/** The copy to keep of a live list: only what the roster draws. */
export function rosterCopy(
  bots: readonly RosterBot[],
  runtime: { runtimeId?: string; name?: string } = {},
): RosterCopy {
  return {
    ...runtime,
    bots: bots.map(({ id, name, description, color }) => ({
      id,
      name,
      description,
      color,
    })),
  };
}

/** One runtime's bots as the sidebar shows them. */
export type RuntimeRoster = {
  runtimeId?: string;
  name?: string;
  bots: RosterBot[];
  /** False when its last answer failed: its bots are shown offline. */
  reachable: boolean;
  /** Nothing to show: no answer and no copy. */
  missing: boolean;
};

/** Reads a stored copy, ignoring anything that is not one. */
export function parseRosterCopy(raw: string | null): RosterCopy | undefined {
  if (!raw) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (
      !value ||
      typeof value !== "object" ||
      !Array.isArray((value as RosterCopy).bots)
    )
      return undefined;
    return value as RosterCopy;
  } catch {
    return undefined;
  }
}

/**
 * A runtime's bots: the ones it last listed, or while it has not answered,
 * the client's copy. Either way, a runtime whose last answer failed is
 * unreachable and its bots are offline.
 */
export function runtimeRoster(
  live: {
    bots?: RosterBot[];
    failed: boolean;
    runtimeId?: string;
    name?: string;
  },
  copy?: RosterCopy,
): RuntimeRoster {
  const bots = live.bots ?? copy?.bots ?? [];
  return {
    runtimeId: live.runtimeId ?? copy?.runtimeId,
    name: live.name ?? copy?.name,
    bots,
    reachable: !live.failed,
    missing: live.failed && !bots.length,
  };
}
