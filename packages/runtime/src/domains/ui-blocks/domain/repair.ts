import { UI_CATALOG } from "@raphie/contracts/ui-blocks";

import { splitFences } from "./fences.ts";
import type { BrokenBlock } from "./reply.ts";

/** How a reply's one repair round is named among the turn's submissions. */
const REPAIR = ":ui-repair";

/** The request id of turn `turnId`'s repair round. */
export const repairRequest = (turnId: string) => `${turnId}${REPAIR}`;

/** The turn a submission's request id belongs to, its repair round's too. */
export const turnOfRequest = (requestId: string) =>
  requestId.endsWith(REPAIR) ? requestId.slice(0, -REPAIR.length) : requestId;

/**
 * What the bot reads when its reply's blocks could not all be drawn: each
 * broken block and why, and how to answer. Its other words stay as written,
 * so it writes only the blocks.
 */
export function repairPrompt(broken: readonly BrokenBlock[]) {
  const which = broken.map(({ block }) => `block ${block}`).join(", ");
  return [
    "[Raphie] Some UI blocks in your last reply could not be drawn:",
    ...broken.map(({ block, problem }) => `- Block ${block}: ${problem}`),
    `Reply with only the corrected blocks, in this order: ${which}. Write each as its own fenced ui block of valid JSON, using only these components: ${Object.keys(UI_CATALOG).join(", ")}. Write nothing else: the rest of your reply stays as it was.`,
  ].join("\n");
}

/**
 * `answer` with each broken block replaced by the bot's correction, in
 * order. A block the correction leaves out stays as it was. A correction
 * written without a fence counts as one block when one block was broken.
 */
export function spliceRepair(
  answer: string,
  broken: readonly BrokenBlock[],
  correction: string,
) {
  const fixes = splitFences(correction).flatMap((piece) =>
    piece.kind === "ui" && piece.closed ? [piece.source] : [],
  );
  const bare = correction.trim();
  if (!fixes.length && broken.length === 1 && /^[[{]/.test(bare))
    fixes.push(bare);
  const replacement = new Map(
    broken.flatMap(({ block }, n) =>
      fixes[n] === undefined ? [] : [[block, fixes[n]] as const],
    ),
  );
  let block = 0;
  return splitFences(answer)
    .map((piece) => {
      if (piece.kind === "markdown") return piece.text;
      block++;
      const fix = replacement.get(block);
      return fix === undefined ? piece.written : `\`\`\`ui\n${fix}\n\`\`\``;
    })
    .join("\n");
}
