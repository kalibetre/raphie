/** A reply's text, cut where its fenced `ui` blocks begin and end. */
export type ReplyPiece =
  | { kind: "markdown"; text: string }
  /** A `ui` block: its source, and the fence as written, for when it cannot be read. */
  | { kind: "ui"; source: string; written: string; closed: boolean };

/** An opening or closing fence: up to three spaces, then three or more ` or ~. */
const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;

/**
 * `text` in order, with each top-level fenced block whose info string is `ui`
 * cut out, following CommonMark's fences: a block inside another fenced
 * block is that block's text, and an unclosed block runs to the end.
 */
export function splitFences(text: string): ReplyPiece[] {
  const lines = text.split("\n");
  const pieces: ReplyPiece[] = [];
  let markdown: string[] = [];
  let open: {
    indent: number;
    marker: string;
    ui: boolean;
    lines: string[];
  } | null = null;
  const flush = () => {
    if (markdown.length)
      pieces.push({ kind: "markdown", text: markdown.join("\n") });
    markdown = [];
  };
  for (const line of lines) {
    const fence = FENCE.exec(line);
    if (!open) {
      // A backtick fence's info string has no backticks.
      if (fence && !(fence[2][0] === "`" && fence[3].includes("`"))) {
        const ui = fence[3].trim().split(/\s+/)[0] === "ui";
        open = { indent: fence[1].length, marker: fence[2], ui, lines: [line] };
        if (ui) flush();
        else markdown.push(line);
      } else markdown.push(line);
      continue;
    }
    const closes =
      fence !== null &&
      fence[2][0] === open.marker[0] &&
      fence[2].length >= open.marker.length &&
      fence[3].trim() === "";
    if (!open.ui) {
      markdown.push(line);
      if (closes) open = null;
      continue;
    }
    open.lines.push(line);
    if (closes) {
      pieces.push(uiPiece(open.lines, open.indent, true));
      open = null;
    }
  }
  if (open?.ui) pieces.push(uiPiece(open.lines, open.indent, false));
  flush();
  return pieces;
}

function uiPiece(lines: string[], indent: number, closed: boolean): ReplyPiece {
  const inner = lines.slice(1, closed ? -1 : undefined);
  // Content lines lose as much leading space as the opening fence had.
  const strip = new RegExp(`^ {0,${indent}}`);
  return {
    kind: "ui",
    source: inner.map((line) => line.replace(strip, "")).join("\n"),
    written: lines.join("\n"),
    closed,
  };
}
