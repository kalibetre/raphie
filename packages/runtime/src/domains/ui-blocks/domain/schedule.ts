import type { ReplyPart, UiNode, UiNodeOf } from "@raphie/contracts";

import { knownTimeZone } from "../../bots/domain/owner.ts";
import { buildCard } from "../../cards/domain/card.ts";

/**
 * `timeline`'s events laid out as a day: sorted, one event read from two
 * calendars merged, overlaps badged and free time between them. Undefined
 * when none of its events can be placed.
 */
function scheduleOf(timeline: UiNodeOf<"timeline">, timeZone?: string) {
  const events = timeline.children.flatMap((node) =>
    node.type === "event"
      ? [
          {
            title: node.title,
            start: node.start,
            ...(node.end ? { end: node.end } : {}),
            ...(node.url ? { url: node.url } : {}),
            ...(node.source ? { source: node.source } : {}),
            ...(node.link
              ? { link: { label: node.link.text, url: node.link.url } }
              : {}),
          },
        ]
      : [],
  );
  if (!events.length) return undefined;
  const built = buildCard(
    { title: timeline.title ?? "Events", events },
    timeZone && knownTimeZone(timeZone) ? { timeZone } : {},
  );
  return "card" in built && built.card.type === "timeline"
    ? { sources: built.card.sources, items: built.card.items }
    : undefined;
}

/** `nodes` with each timeline, at any depth, given its schedule. */
function withSchedules(nodes: UiNode[], timeZone?: string): UiNode[] {
  return nodes.map((node) => {
    if (node.type === "timeline") {
      const schedule = scheduleOf(node, timeZone);
      return schedule ? { ...node, schedule } : node;
    }
    return "children" in node
      ? ({
          ...node,
          children: withSchedules(node.children, timeZone),
        } as UiNode)
      : node;
  });
}

/**
 * A reply's parts with each timeline laid out as a day in the owner's time
 * zone, for clients to draw as a schedule.
 */
export function scheduled(parts: ReplyPart[], timeZone?: string): ReplyPart[] {
  return parts.map((part) =>
    part.kind === "ui"
      ? { kind: "ui", nodes: withSchedules(part.nodes, timeZone) }
      : part,
  );
}
