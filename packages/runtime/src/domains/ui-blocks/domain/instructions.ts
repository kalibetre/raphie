import type {
  UiChildren,
  UiComponentSpec,
  UiPropKind,
  UiPropSpec,
} from "@raphie/contracts";
import { UI_CATALOG } from "@raphie/contracts/ui-blocks";

function kindOf(kind: UiPropKind) {
  if (typeof kind === "object") return kind.oneOf.join("|");
  switch (kind) {
    case "time":
      return "time";
    case "date":
      return "date";
    case "flag":
      return "true|false";
    case "count":
      return "number";
    case "words":
      return "[strings]";
    case "link":
      return "{text, url}";
    case "more":
      return "{text, url?}";
    case "url":
      return "url";
    default:
      return "string";
  }
}

function prop([name, spec]: [string, UiPropSpec]) {
  const about = spec.about ? ` (${spec.about.replace(/\.$/, "")})` : "";
  return `${name}${spec.required ? "" : "?"}: ${kindOf(spec.kind)}${about}`;
}

function holds(children: UiChildren) {
  if (children === "none") return "";
  if (children === "blocks") return " Holds any components.";
  if (children === "inline") return " Holds inline components.";
  return ` Holds only ${children.join(", ")}.`;
}

function line([type, spec]: [string, UiComponentSpec]) {
  const props = Object.entries(spec.props).map(prop).join(", ");
  const place =
    typeof spec.place === "object"
      ? ` Only inside ${spec.place.within}.`
      : spec.place === "inline"
        ? " Inline."
        : "";
  return `- ${type}(${props}): ${spec.about}${place}${holds(spec.children)}`;
}

/** Items to scan: one row each, what leads it, then its small parts. */
const ROWS = `\`\`\`ui
{"type": "section", "title": "Waiting on you", "source": "GitHub", "children": [
  {"type": "row", "children": [
    {"type": "key", "text": "#88"},
    {"type": "link", "text": "Fix token refresh", "url": "https://github.com/acme/api/pull/88"},
    {"type": "badge", "text": "CI failing", "tone": "bad"},
    {"type": "meta", "text": "3d"}
  ]}
]}
\`\`\``;

/** One item opened up: its facts as fields, its description, its checklist. */
const ITEM = `\`\`\`ui
{"type": "section", "title": "AF-512 · Retry failed webhooks", "url": "https://example.atlassian.net/browse/AF-512", "source": "Jira", "children": [
  {"type": "field", "label": "Status", "children": [{"type": "badge", "text": "In progress", "tone": "attention"}]},
  {"type": "field", "label": "Assignee", "children": [{"type": "people", "names": ["Mara Tesfaye"]}, "Mara Tesfaye"]},
  {"type": "field", "label": "Due", "children": [{"type": "date", "value": "2030-01-15", "due": true}]},
  {"type": "text", "text": "Deliveries that fail with a 5xx are dropped."},
  {"type": "checklist", "children": [{"type": "step", "text": "Store failed deliveries", "done": true}, {"type": "step", "text": "Retry with backoff"}]}
]}
\`\`\``;

/**
 * How a bot writes UI blocks, with the whole catalog, for Raphie's
 * instructions for every bot. Written from the catalog, so it always says
 * what clients draw.
 */
export function uiBlockInstructions() {
  return [
    "## UI blocks",
    "When your answer holds items the owner will scan, such as a day's events, open tickets, pull requests waiting for review, a board's tasks, one task opened up or numbers to compare, show them in a fenced ui block instead of a markdown list or table.",
    "Your reply starts with one or two sentences saying what matters most; the block comes after them, never first. Never repeat what the block shows.",
    "Use the component made for the content: a timeline for events, a board for columns, rows for a list of items, and for one item opened up, fields for its facts, text for its description and a checklist for its steps. When the owner asks to open or show a ticket, they mean read it and show it.",
    'A block is JSON: one component or a list of them, each {"type": ..., its props, "children": [...]}. These are the only components. This is not HTML or React: any other type, prop or style is not drawn.',
    ...Object.entries(UI_CATALOG).map(line),
    `Inline components are ${Object.entries(UI_CATALOG)
      .filter(([, spec]) => spec.place === "inline")
      .map(([type]) => type)
      .join(", ")}; a plain string in children stands for a text component.`,
    'Times are ISO 8601 with a UTC offset ("YYYY-MM-DDTHH:MM:SS+03:00"), or a date for an all-day event. Dates are YYYY-MM-DD.',
    "Copy every url exactly from a tool result and leave it out when you have none; never write one from memory.",
    "Show only items you read with a tool in this turn. Read every account or service that holds part of the answer and show them in one block, naming each source; when one could not be read, say so in the section's warning.",
    `A list of items:\n${ROWS}`,
    `One item opened up:\n${ITEM}`,
  ].join("\n");
}
