import type {
  HandoffGrant,
  HandoffLink,
  PairedRuntimeView,
} from "@raphie/contracts";

/** One paired runtime as the handoffs settings show it: whether this runtime's bots may hand it tasks. */
export type LinkRow = {
  /** `paired` is absent for a runtime this web host isn't paired with. */
  runtime: Pick<PairedRuntimeView, "id" | "name"> & { paired?: boolean };
  link?: HandoffLink;
};

/**
 * Every paired runtime with the link this runtime holds to it, if any, then
 * links to runtimes this web host isn't paired with, which can only be
 * turned off here.
 */
export const linkRows = (
  runtimes: readonly PairedRuntimeView[],
  links: readonly HandoffLink[],
): LinkRow[] => [
  ...runtimes.map((runtime) => ({
    runtime,
    link: links.find((link) => link.runtime.id === runtime.id),
  })),
  ...links
    .filter(
      (link) => !runtimes.some((runtime) => runtime.id === link.runtime.id),
    )
    .map((link) => ({ runtime: link.runtime, link })),
];

/** What a link's row says under the runtime's name. */
export function linkStatus({ runtime, link }: LinkRow) {
  if (!link)
    return runtime.paired
      ? `Your bots here can’t hand tasks to ${runtime.name}’s bots.`
      : `${runtime.name} no longer accepts this web host. Pair it again first.`;
  const bots = link.bots.length === 1 ? "1 bot" : `${link.bots.length} bots`;
  if (link.state === "refused")
    return `${runtime.name} no longer accepts tasks from here. Turn this off and on again.`;
  if (link.state === "unreachable")
    return `Can’t reach ${runtime.name} right now; tasks for its ${bots} wait until it’s back.`;
  return `Your bots here can hand tasks to its ${bots}.`;
}

/** What a grant's row says: who may hand tasks to this runtime's bots. */
export function grantStatus(grant: HandoffGrant, now = Date.now()) {
  if (grant.usedAt === null) return "Hasn’t handed anything over yet.";
  const minutes = Math.round((now - grant.usedAt) / 60_000);
  return minutes < 1
    ? "Last in touch just now."
    : minutes < 60
      ? `Last in touch ${minutes} min ago.`
      : `Last in touch ${new Date(grant.usedAt).toLocaleString()}.`;
}
