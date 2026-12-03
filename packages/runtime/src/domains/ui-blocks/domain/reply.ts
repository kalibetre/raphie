import type { ReplyPart } from "@raphie/contracts";

import { splitFences } from "./fences.ts";
import { readBlock } from "./validate.ts";

/** What stands in a reply for a block that could not be read at all. */
export const NOT_SHOWN = "_Part of this reply couldn't be shown._";

/** A block worth asking the bot to correct, by its number in the reply. */
export type BrokenBlock = { block: number; problem: string };

export type ReadReply = {
  parts: ReplyPart[];
  /** What was wrong with the bot's blocks, each naming its block by number. */
  problems: string[];
  /**
   * Blocks that could not be read, or that use components the catalog
   * lacks, in order. A prop left out is not enough to list a block.
   */
  broken: BrokenBlock[];
};

/**
 * A reply as clients draw it: its markdown, and each `ui` block read into
 * components. A block that cannot be read at all, or that the reply was cut
 * off in, is a line saying so: the owner never reads half-written JSON.
 */
export function readReply(text: string): ReadReply {
  const parts: ReplyPart[] = [];
  const problems: string[] = [];
  const broken: BrokenBlock[] = [];
  let markdown: string[] = [];
  let block = 0;
  const flush = () => {
    const joined = markdown.join("\n").trim();
    if (joined) parts.push({ kind: "markdown", text: joined });
    markdown = [];
  };
  const unread = (problem: string) => {
    problems.push(`Block ${block}: ${problem} It is not shown.`);
    broken.push({ block, problem });
    markdown.push(NOT_SHOWN);
  };
  for (const piece of splitFences(text)) {
    if (piece.kind === "markdown") {
      markdown.push(piece.text);
      continue;
    }
    block++;
    if (!piece.closed) {
      unread("It is never closed.");
      continue;
    }
    const read = readBlock(piece.source);
    if ("problem" in read) {
      unread(read.problem);
      continue;
    }
    flush();
    parts.push({ kind: "ui", nodes: read.nodes });
    problems.push(...read.problems.map((each) => `Block ${block}: ${each}`));
    if (read.serious) broken.push({ block, problem: read.problems.join(" ") });
  }
  flush();
  return { parts, problems, broken };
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
