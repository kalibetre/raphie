import type { WorkItem, WorkLink } from "@raphie/contracts";

/** Where an item came from, as the Work page filters it. */
export type WorkSource = "chat" | "job" | "handoff";

export const workSource = (item: WorkItem): WorkSource =>
  item.origin?.kind === "job"
    ? "job"
    : item.origin?.kind.startsWith("handoff")
      ? "handoff"
      : "chat";

/**
 * True when the item's title, notes, result, waiting reason, id, other bot or
 * linked work has every word of `query`.
 */
export function matchesWork(item: WorkItem, query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = [
    item.id,
    item.title,
    item.notes,
    item.waitingOn,
    item.result?.text,
    item.origin && "bot" in item.origin ? item.origin.bot.name : undefined,
    item.link?.app,
    item.link?.title,
    item.link?.branch,
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
  return words.every((word) => text.includes(word));
}

/**
 * Open items in the page's groups: running first, then those waiting, then
 * the rest that are active, then parked ones. Within a group, as the bot
 * ranks them (`byAttention` in the runtime): its own requests, waits and
 * handoffs before scheduled jobs, each most recently changed first.
 */
export function groupOpen(items: readonly WorkItem[]) {
  const job = (item: WorkItem) => (item.origin?.kind === "job" ? 1 : 0);
  const recent = [...items].sort(
    (a, b) => job(a) - job(b) || b.updatedAt - a.updatedAt,
  );
  return {
    working: recent.filter((item) => item.run),
    waiting: recent.filter((item) => !item.run && item.status === "waiting"),
    // A status this app doesn't know yet counts as active.
    active: recent.filter(
      (item) =>
        !item.run && item.status !== "waiting" && item.status !== "deferred",
    ),
    parked: recent.filter((item) => !item.run && item.status === "deferred"),
  };
}

/** "now", "5m", "3h", "2d": how long ago `at` was. */
export function ago(at: number, now: number) {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}

/** The one line under an item's title: what it waits on, then its latest result, else its notes. */
export function workSummary(item: WorkItem) {
  // Its first line of prose: past Markdown headings, without list marks or emphasis.
  const said = (item.result?.text ?? item.notes)
    .split("\n")
    .map((line) =>
      line
        .replace(/^\s*(?:[-*+>]|\d+\.)\s+/, "")
        .replace(/[*_`]/g, "")
        .trim(),
    )
    .find((line) => line && !line.startsWith("#"));
  return {
    waiting: item.status === "waiting" ? item.waitingOn : undefined,
    said,
  };
}

/** Linked work's state in words: "Needs you", "Running", "Rolled back". */
export function linkedState(link: WorkLink) {
  if (link.needsOwner) return "Needs you";
  if (!link.state) return undefined;
  const words = link.state.replaceAll(/[_-]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : undefined;
}

/**
 * The address linked work opens at, when it is safe to follow: an app's own
 * scheme (such as `t3-thread://`) or the web, never script or data.
 */
export function linkedHref(url: string | undefined) {
  if (!url || !/^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(url)) return undefined;
  return /^(javascript|data|vbscript|file|blob):/i.test(url) ? undefined : url;
}
