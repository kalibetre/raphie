import type { ReplyPart } from "@raphie/contracts";

import { splitFences } from "./fences.ts";
import { readBlock } from "./validate.ts";

export type ReadReply = {
  parts: ReplyPart[];
  /** What was wrong with the bot's blocks, each naming its block by number. */
  problems: string[];
};

/** `source` as a fenced json code block, with a fence longer than any run of backticks in it. */
function asCode(source: string) {
  const longest = Math.max(
    2,
    ...Array.from(source.matchAll(/`+/g), (run) => run[0].length),
  );
  const fence = "`".repeat(longest + 1);
  return `${fence}json\n${source}\n${fence}`;
}

/**
 * A reply as clients draw it: its markdown, and each `ui` block read into
 * components. A block that cannot be read stays in the markdown as code, so
 * the reply always reads; an unclosed block is one the reply was cut off in.
 */
export function readReply(text: string): ReadReply {
  const parts: ReplyPart[] = [];
  const problems: string[] = [];
  let markdown: string[] = [];
  let block = 0;
  const flush = () => {
    const joined = markdown.join("\n").trim();
    if (joined) parts.push({ kind: "markdown", text: joined });
    markdown = [];
  };
  for (const piece of splitFences(text)) {
    if (piece.kind === "markdown") {
      markdown.push(piece.text);
      continue;
    }
    block++;
    if (!piece.closed) {
      problems.push(`Block ${block}: it is never closed; it is shown as code.`);
      markdown.push(asCode(piece.source));
      continue;
    }
    const read = readBlock(piece.source);
    if ("problem" in read) {
      problems.push(`Block ${block}: ${read.problem} It is shown as code.`);
      markdown.push(asCode(piece.source));
      continue;
    }
    flush();
    parts.push({ kind: "ui", nodes: read.nodes });
    problems.push(...read.problems.map((each) => `Block ${block}: ${each}`));
  }
  flush();
  return { parts, problems };
}

/**
 * A reply's parts when it was written with a UI block, even one that could
 * not be read; undefined when it is only markdown.
 */
export function replyParts(answer: string | null) {
  if (!answer || !/(?:`{3,}|~{3,})ui/.test(answer)) return undefined;
  if (!splitFences(answer).some((piece) => piece.kind === "ui"))
    return undefined;
  return readReply(answer).parts;
}
