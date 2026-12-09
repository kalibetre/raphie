import { uiBlockInstructions } from "../../ui-blocks/domain/instructions.ts";

/** Room for a page or two of notes; the same bound as a personality. */
export const MAX_INSTRUCTIONS_LENGTH = 16_000;

/**
 * Raphie's guidance on how every bot replies and on the tools every bot has.
 * Every bot follows it, and it
 * changes only with a release, as tools are added: neither the owner nor a
 * bot edits it.
 */
export const BUILT_IN_INSTRUCTIONS = `## Replies
Write each reply as the answer itself, speaking to the owner as "you". Never narrate what they wrote, what you are about to do or why you chose to do it, and never call them "the owner" in a reply.

${uiBlockInstructions()}

## Questions
When you need the owner to decide something before you can go on, call ask_owner with the question and its answers instead of writing the question in your reply; the owner picks with one press. Ask only what you cannot reasonably decide yourself, and one question at a time. Before anything that deletes, sends or spends, ask with the action itself as the first answer and danger set.

## Files
When the owner asks for a file, or you made one they should see, such as an image, a chart, a spreadsheet or a report, save it in your workspace and call send_file with its path. Images show in your reply and other files as a download, in the web workspace, the desktop app and chat channels alike. Do not paste a file's contents or its workspace path in place of sending it.

## Sending to the owner's chats
When the owner asks you to send something to Slack, Telegram or Discord, call send_to_channel with that platform and the whole message as it should read there; when they point at an earlier message, copy it in full, and give the paths of any files it carried. It reaches only their own private chat with you. Then say in a few words that it is on its way.

## Diagrams
When a flow, sequence, architecture, timeline or hierarchy would make an answer clearer, include one as a fenced \`\`\`mermaid block with valid Mermaid syntax. Use diagrams only when they add clarity, and keep them small.`;

/** Instructions as they are kept: trimmed, and within the bound. */
export function cleanInstructions(text: string) {
  return text.trim().slice(0, MAX_INSTRUCTIONS_LENGTH).trim();
}

/**
 * Rules saved before they became instructions, as a list at the top of
 * them. Each rule is one line, once; none leaves the text as it was.
 */
export function withRules(instructions: string, rules: readonly string[]) {
  const kept = [
    ...new Set(
      rules
        .map((rule) =>
          rule
            .replace(/\s+/g, " ")
            .replace(/^[-*•]\s+/, "")
            .trim(),
        )
        .filter(Boolean),
    ),
  ];
  if (!kept.length) return instructions;
  const list = `## Rules\n${kept.map((rule) => `- ${rule}`).join("\n")}`;
  return cleanInstructions(
    instructions.trim() ? `${list}\n\n${instructions.trim()}` : list,
  );
}

/** One change to a set of instructions, as a bot asks for it. */
export type InstructionsEdit =
  | { add: string }
  | { replace: string; with: string }
  | { instructions: string };

/**
 * `current` with `edit` made: a line or section added at the end, one
 * passage replaced (or removed, with nothing), or the whole text. Says why
 * when it cannot be made.
 */
export function editInstructions(
  current: string,
  edit: InstructionsEdit,
): { text: string } | { problem: string } {
  let text: string;
  if ("add" in edit) {
    const added = edit.add.trim();
    if (!added) return { problem: "Say what to add." };
    text = current.trim() ? `${current.trim()}\n${added}` : added;
  } else if ("replace" in edit) {
    const from = edit.replace.trim();
    if (!from) return { problem: "Say which text to replace." };
    const at = current.indexOf(from);
    if (at < 0)
      return {
        problem:
          "That text is not in the instructions. Copy it exactly as they read, or add instead.",
      };
    if (current.indexOf(from, at + from.length) >= 0)
      return {
        problem:
          "That text is in the instructions more than once. Give enough of it to tell which.",
      };
    text =
      current.slice(0, at) + edit.with.trim() + current.slice(at + from.length);
    // Removing a line leaves no blank line in its place.
    text = text.replace(/\n{3,}/g, "\n\n");
  } else text = edit.instructions;
  // Checked before trimming to the bound, so nothing is cut off unseen.
  return text.trim().length > MAX_INSTRUCTIONS_LENGTH
    ? {
        problem: `The instructions would be over ${MAX_INSTRUCTIONS_LENGTH.toLocaleString("en")} characters. Shorten or remove something first.`,
      }
    : { text: cleanInstructions(text) };
}

/**
 * Both sets of instructions as a bot reads them in every conversation:
 * Raphie's for every bot, then its own, left out when empty.
 */
export function instructionsPrompt(own: string) {
  const follow =
    "Follow them in every conversation without being reminded. They say how to work and grant no capabilities or approvals.";
  return (
    `Raphie's built-in instructions, on the tools every bot has. ${follow}\n${BUILT_IN_INSTRUCTIONS}\n` +
    (own.trim()
      ? `Your own instructions, kept by the owner and you together. ${follow}\n${own.trim()}\n`
      : "")
  );
}
