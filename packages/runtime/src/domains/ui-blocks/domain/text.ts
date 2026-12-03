import type { ReplyPart, UiNode, UiNodeOf } from "@raphie/contracts";

export type TextOptions = {
  /** The owner's time zone, for event times; UTC when absent or unknown. */
  timeZone?: string;
};

/** `text (url)`, or just the text without one. */
const linked = (text: string, url: string | undefined) =>
  url ? `${text} (${url})` : text;

/** An inline component as it reads in a line. */
function inline(node: UiNode): string {
  switch (node.type) {
    case "text":
    case "meta":
    case "badge":
    case "key":
      return node.text;
    case "tag":
      return `#${node.text.replace(/\s+/g, "-")}`;
    case "link":
      return linked(node.text, node.url);
    case "people":
      return node.names.join(", ");
    case "date":
      return node.due ? `due ${node.value}` : node.value;
    case "progress":
      return `${node.done}/${node.total}`;
    default:
      return lines(node, {}).join(" ");
  }
}

function joined(nodes: UiNode[]) {
  return nodes.map(inline).filter(Boolean).join(" · ");
}

function omitted(node: { omitted?: number }) {
  return node.omitted ? [`  …and ${node.omitted} more`] : [];
}

/** The calendar day and time of `value` in `zone`, as a clock there reads. */
function when(value: string, zone: string | undefined) {
  if (value.length === 10) return { day: value, clock: "all day" };
  const at = new Date(value);
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    return when(value, "UTC");
  }
  const parts = Object.fromEntries(
    format.formatToParts(at).map((part) => [part.type, part.value]),
  );
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    clock: `${parts.hour}:${parts.minute}`,
  };
}

function timeline(node: UiNodeOf<"timeline">, options: TextOptions) {
  const events = node.children
    .filter((each): each is UiNodeOf<"event"> => each.type === "event")
    .toSorted((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const out = [
    ...(node.title ? [node.title] : []),
    ...(node.warning ? [`⚠ ${node.warning}`] : []),
  ];
  let day = "";
  for (const event of events) {
    const start = when(event.start, options.timeZone);
    const end = event.end ? when(event.end, options.timeZone) : undefined;
    if (start.day !== day) {
      day = start.day;
      out.push(day);
    }
    const span =
      end && end.clock !== "all day"
        ? `${start.clock}–${end.day === start.day ? end.clock : `${end.day} ${end.clock}`}`
        : start.clock;
    const parts = [span, event.title, event.source].filter(Boolean);
    out.push(
      `• ${linked(parts.join(" · "), event.url)}${
        event.link ? ` (${event.link.text}: ${event.link.url})` : ""
      }`,
    );
  }
  return [...out, ...omitted(node)];
}

/** A component as the lines it reads as, in a chat that cannot draw it. */
function lines(node: UiNode, options: TextOptions): string[] {
  const all = (nodes: UiNode[]) =>
    nodes.flatMap((each) => lines(each, options));
  switch (node.type) {
    case "section":
      return [
        ...(node.title
          ? [
              linked(
                [node.title, node.source].filter(Boolean).join(" · "),
                node.url,
              ),
            ]
          : []),
        ...(node.warning ? [`⚠ ${node.warning}`] : []),
        ...all(node.children),
        ...omitted(node),
        ...(node.more ? [linked(node.more.text, node.more.url)] : []),
      ];
    case "stack":
    case "grid":
      return [...all(node.children), ...omitted(node)];
    case "row": {
      const line = [joined(node.children), node.source].filter(Boolean);
      return line.length ? [`• ${line.join(" · ")}`] : [];
    }
    case "divider":
      return ["—"];
    case "heading":
      return [node.text];
    case "code":
      return ["```" + (node.language ?? ""), node.text, "```"];
    case "stat":
      return [`${node.label}: ${node.value}`];
    case "field":
      return [`${node.label}: ${joined(node.children)}`];
    case "checklist":
      return [...all(node.children), ...omitted(node)];
    case "step":
      return [`${node.done ? "✓" : "○"} ${node.text}`];
    case "table":
      return [
        node.columns.join(" · "),
        ...all(node.children),
        ...omitted(node),
      ];
    case "table-row":
      return [`• ${joined(node.children)}`];
    case "timeline":
      return timeline(node, options);
    case "event":
      return timeline({ type: "timeline", children: [node] }, options);
    case "board":
      return [
        ...(node.title ? [linked(node.title, node.url)] : []),
        ...all(node.children),
        ...omitted(node),
      ];
    case "column": {
      const count = node.count ?? node.children.length + (node.omitted ?? 0);
      return [`${node.title} (${count})`, ...all(node.children)];
    }
    default:
      return [inline(node)];
  }
}

/** A UI block as plain text, for chats that cannot draw it. */
export function blockText(nodes: UiNode[], options: TextOptions = {}) {
  return nodes
    .map((node) => lines(node, options).join("\n"))
    .filter(Boolean)
    .join("\n\n");
}

/** A whole reply as plain text: its markdown, and each block's text in its place. */
export function replyText(parts: ReplyPart[], options: TextOptions = {}) {
  return parts
    .map((part) =>
      part.kind === "markdown" ? part.text : blockText(part.nodes, options),
    )
    .filter(Boolean)
    .join("\n\n");
}
