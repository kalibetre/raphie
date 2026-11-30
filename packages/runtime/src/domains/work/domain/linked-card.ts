import type { Card, CardBadge, CardField, WorkLink } from "@raphie/contracts";

import { modelName } from "./linked-apps.ts";
import { clip } from "./work-item.ts";

/** How much of the app's latest message a card shows. */
const BODY_MAX = 600;

/** Linked work's state in words, with the tone its badge takes. */
export function linkedBadge(link: WorkLink): CardBadge {
  if (link.needsOwner) return { label: "Needs you", tone: "attention" };
  const state = link.state ?? "started";
  const words = state.replaceAll(/[_-]+/g, " ").trim();
  const label = words[0].toUpperCase() + words.slice(1);
  const tone =
    state === "completed"
      ? "good"
      : ["failed", "interrupted", "cancelled", "rolled_back"].includes(state)
        ? "bad"
        : "neutral";
  return { label, tone };
}

/** "Opus · medium effort · claude work": what the work runs on, when known. */
export function runsOn(link: WorkLink) {
  const parts = [
    link.model ? modelName(link.model) : "",
    link.effort ? `${link.effort} effort` : "",
    link.profile ?? "",
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : undefined;
}

/** A short key for the app's id: its first eight characters. */
function shortRef(ref: string) {
  return ref.length > 8 ? ref.slice(0, 8) : ref;
}

/**
 * The card a chat shows for linked work: its title, state, what it runs on,
 * branch, pull requests, the start of the app's latest message and a button
 * that opens it in the app. Also as text, for chats that cannot draw it.
 */
export function linkedCard(link: WorkLink): { card: Card; text: string } {
  const badge = linkedBadge(link);
  const on = runsOn(link);
  const fields: CardField[] = [
    { label: "Status", badge },
    ...(on ? [{ label: "Runs on", value: on }] : []),
    ...(link.branch ? [{ label: "Branch", value: link.branch }] : []),
    ...(link.pullRequests ?? []).map((pull) => ({
      label: "Pull request",
      value: `${pull.label}${pull.state ? ` · ${pull.state}` : ""}`,
      url: pull.url,
    })),
  ];
  const body = link.latest ? clip(link.latest, BODY_MAX) : undefined;
  const card: Card = {
    type: "item",
    title: link.title,
    key: shortRef(link.ref),
    sources: [link.app],
    fields,
    ...(body ? { body } : {}),
    ...(link.url
      ? { open: { label: `Open in ${link.app}`, url: link.url } }
      : {}),
  };
  const text = [
    `${link.app}: ${link.title} (${shortRef(link.ref)}) · ${badge.label}`,
    on ? `Runs on ${on}` : "",
    link.branch ? `Branch ${link.branch}` : "",
    ...(link.pullRequests ?? []).map(
      (pull) =>
        `Pull request ${pull.label}${pull.state ? ` (${pull.state})` : ""}: ${pull.url}`,
    ),
    body ?? "",
  ]
    .filter(Boolean)
    .join("\n");
  return { card, text };
}
