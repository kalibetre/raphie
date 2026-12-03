import type {
  Card,
  CardBadge,
  CardEvent,
  CardField,
  CardRow,
  UiNode,
} from "@raphie/contracts";

/** A moment in milliseconds as the ISO 8601 a timeline's event is written in. */
const iso = (at: number) => new Date(at).toISOString();

const badge = (from: CardBadge): UiNode => ({
  type: "badge",
  text: from.label,
  tone: from.tone,
});

/** One row of a card as a row of components: what leads it, then its small parts. */
function row(from: CardRow, sources: string[]): UiNode {
  const children: UiNode[] = [
    ...(from.key ? [{ type: "key", text: from.key } as UiNode] : []),
    from.url
      ? { type: "link", text: from.title, url: from.url }
      : { type: "text", text: from.title },
    ...(from.detail ? [{ type: "meta", text: from.detail } as UiNode] : []),
    ...(from.tags ?? []).map((tag) => ({ type: "tag", text: tag }) as UiNode),
    ...(from.progress
      ? [{ type: "progress", ...from.progress } as UiNode]
      : []),
    ...(from.badge ? [badge(from.badge)] : []),
    ...(from.due
      ? [{ type: "date", value: from.due, due: true } as UiNode]
      : []),
    ...(from.people?.length
      ? [{ type: "people", names: from.people } as UiNode]
      : []),
    ...(from.link
      ? [{ type: "link", text: from.link.label, url: from.link.url } as UiNode]
      : []),
    ...(from.trailing ? [{ type: "meta", text: from.trailing } as UiNode] : []),
  ];
  const source = (from.sources ?? [])
    .map((position) => sources[position])
    .filter(Boolean)
    .join(" + ");
  return { type: "row", children, ...(source ? { source } : {}) };
}

/** One labelled fact about an item as a field of components. */
function field(from: CardField): UiNode {
  const children: UiNode[] = [
    ...(from.badge ? [badge(from.badge)] : []),
    ...(from.people?.length
      ? [
          { type: "people", names: from.people } as UiNode,
          { type: "text", text: from.people.join(", ") } as UiNode,
        ]
      : []),
    ...(from.due
      ? [{ type: "date", value: from.due, due: true } as UiNode]
      : []),
    ...(from.tags ?? []).map((tag) => ({ type: "tag", text: tag }) as UiNode),
    ...(from.value
      ? [
          from.url
            ? ({ type: "link", text: from.value, url: from.url } as UiNode)
            : ({ type: "text", text: from.value } as UiNode),
        ]
      : []),
  ];
  return { type: "field", label: from.label, children };
}

/**
 * An event as a bot writes it: once for each calendar it was read from, so
 * laying the timeline out merges them again, in both colours.
 */
function events(from: CardEvent, sources: string[]): UiNode[] {
  const named = (from.sources ?? []).flatMap((position) =>
    sources[position] ? [sources[position]] : [],
  );
  return (named.length ? named : [undefined]).map((source) => ({
    type: "event",
    title: from.title,
    start: from.allDay ? iso(from.start).slice(0, 10) : iso(from.start),
    ...(from.end && !from.allDay ? { end: iso(from.end) } : {}),
    ...(from.url ? { url: from.url } : {}),
    ...(source ? { source } : {}),
    ...(from.link
      ? { link: { text: from.link.label, url: from.link.url } }
      : {}),
  }));
}

/**
 * A card, as a bot showed it with `show_card` or Raphie made it for linked
 * work, as the UI block that replaces it: the same rows, events, columns or
 * facts, drawn by the same components as a bot's own blocks. A timeline
 * keeps the schedule it was laid out with.
 */
export function cardNodes(card: Card): UiNode[] {
  const source = card.sources.length === 1 ? card.sources[0] : undefined;
  const stats: UiNode[] = card.stats?.length
    ? [
        {
          type: "grid",
          columns: Math.min(4, Math.max(2, card.stats.length)) as 2 | 3 | 4,
          children: card.stats.map((stat) => ({
            type: "stat",
            label: stat.label,
            value: stat.value,
          })),
        },
      ]
    : [];
  const section = (children: UiNode[]): UiNode => ({
    type: "section",
    title: card.title,
    ...(card.url ? { url: card.url } : {}),
    ...(source ? { source } : {}),
    ...(card.warning ? { warning: card.warning } : {}),
    ...(card.more
      ? {
          more: {
            text: card.more.label,
            ...(card.more.url ? { url: card.more.url } : {}),
          },
        }
      : {}),
    ...(card.open
      ? { open: { text: card.open.label, url: card.open.url } }
      : {}),
    children: [...stats, ...children],
  });
  switch (card.type) {
    case "list":
      return [
        section(
          card.groups.flatMap((group) => [
            ...(group.label
              ? [{ type: "heading", text: group.label } as UiNode]
              : []),
            ...group.rows.map((each) => row(each, card.sources)),
          ]),
        ),
      ];
    case "timeline":
      return [
        {
          type: "timeline",
          title: card.title,
          ...(card.warning ? { warning: card.warning } : {}),
          children: card.items.flatMap((item) =>
            item.kind === "event" ? events(item, card.sources) : [],
          ),
          schedule: { sources: card.sources, items: card.items },
        },
      ];
    case "board":
      return [
        {
          type: "board",
          title: card.title,
          ...(card.url ? { url: card.url } : {}),
          children: card.columns.map((column) => ({
            type: "column",
            title: column.label,
            color: column.color,
            count: column.count,
            children: column.rows.map((each) => row(each, card.sources)),
          })),
        },
      ];
    case "item":
      return [
        {
          ...section([
            ...card.fields.map(field),
            ...(card.body ? [{ type: "text", text: card.body } as UiNode] : []),
            ...(card.steps
              ? [
                  {
                    type: "checklist",
                    children: card.steps.items.map((step) => ({
                      type: "step",
                      text: step.label,
                      ...(step.done ? { done: true } : {}),
                    })),
                    ...(card.steps.total > card.steps.items.length
                      ? { omitted: card.steps.total - card.steps.items.length }
                      : {}),
                  } as UiNode,
                ]
              : []),
          ]),
          ...(card.key ? { title: `${card.key} · ${card.title}` } : {}),
        } as UiNode,
      ];
  }
}
