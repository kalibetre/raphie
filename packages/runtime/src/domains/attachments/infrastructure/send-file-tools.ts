import type { Context } from "@earendil-works/chord/context";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import type { Attachment } from "@raphie/contracts";

import { InputError } from "../../../shared/application/input-error.ts";
import {
  Activity,
  record,
} from "../../activity/infrastructure/pi-activity-journal.ts";
import { Chats } from "../../conversations/infrastructure/pi-conversation-service.ts";
import type { RuntimeWorkspace } from "../../workspaces/infrastructure/runtime-workspace.ts";
import { workspacePath } from "../../workspaces/infrastructure/workspace-reader.ts";
import type { AttachmentStore } from "../application/ports.ts";
import { MAX_ATTACHMENT_BYTES } from "../domain/policy.ts";

/** As many files as the owner can attach to one message. */
export const MAX_REPLY_FILES = 4;

const NO_TURN =
  "There is no reply in progress to attach a file to. Say where the file is in the workspace instead.";

const HANDED_OFF =
  "This is a task another bot handed you, and only your reply's text goes back to it. Say where the file is in the workspace instead.";

/** As the clients show a file's size. */
const fileSize = (size: number) =>
  size < 1024
    ? `${size} B`
    : size < 1024 * 1024
      ? `${(size / 1024).toFixed(1)} KB`
      : `${(size / (1024 * 1024)).toFixed(1)} MB`;

/**
 * Attaches the file to the reply being written, once: a replayed call finds
 * the file it already attached. Refused without a reply in progress, in a
 * task another bot handed off, and past the per-reply limit.
 */
function attach(api: ToolExecutionApi, ctx: Context, file: Attachment) {
  return api.commit(async (tx): Promise<string | undefined> => {
    const chats = await tx.doc(Chats);
    const turn = chats.turns.findLast(
      (t) => t.conversationId === api.conversationId && t.status === "pending",
    );
    if (!turn) return NO_TURN;
    if (turn.handoff?.kind === "task") return HANDED_OFF;
    const files = turn.replyFiles ?? [];
    if (files.some((each) => each.id === file.id)) return;
    if (files.length >= MAX_REPLY_FILES)
      return `A reply can carry ${MAX_REPLY_FILES} files. Send the rest in a later reply, or say where they are.`;
    turn.replyFiles = [...files, file];
    record(await tx.doc(Activity), "file.sent", "Sent a file", {
      conversationId: api.conversationId,
      runId: turn.id,
      operationId: file.id,
      details: { name: file.name, size: file.size },
    });
  }, ctx);
}

/**
 * `send_file`: the bot hands the owner a file from its workspace, such as
 * an image it made or a report it wrote. Images show in the reply itself;
 * other files show as a download.
 */
export function createSendFileTools(
  workspace: Pick<RuntimeWorkspace, "list" | "download">,
  files: Pick<AttachmentStore, "publish">,
) {
  return defineExtension({
    name: "raphie.send-file",
    tools: [
      defineTool({
        name: "send_file",
        description: `Send the owner a file from your workspace with this reply, such as an image you made, a chart or a report. Images (PNG, JPEG, GIF, WebP) show in the reply; other files show as a download. Up to ${MAX_REPLY_FILES} files per reply, 8 MiB each. The owner gets a copy as it is now; later changes to the file don't reach it. Mention what you sent in your reply.`,
        parameters: obj({ path: str({ minLength: 1, maxLength: 1024 }) }),
        replay: "safe",
        execute: async (args, api, ctx) => {
          try {
            const path = workspacePath(args.path);
            const parent = path.slice(0, path.lastIndexOf("/")) || "/workspace";
            const listing = await workspace.list(parent);
            const file = await workspace.download(path, listing.revision);
            if (file.bytes.length > MAX_ATTACHMENT_BYTES)
              throw new InputError("Files must be 8 MiB or smaller.");
            if (!files.publish)
              throw new InputError("Sending files is unavailable.");
            const sent = await files.publish(path, file.bytes);
            const refused = await attach(api, ctx, sent);
            if (refused) throw new InputError(refused);
            const kind = sent.mimeType?.startsWith("image/")
              ? "an image, shown in the reply"
              : "a download";
            return {
              output: [
                {
                  type: "text" as const,
                  text: `Attached ${sent.name} (${fileSize(sent.size)}) to your reply as ${kind}.`,
                },
              ],
            };
          } catch (error) {
            return {
              output: [
                {
                  type: "text" as const,
                  text:
                    error instanceof InputError
                      ? error.message
                      : "The file could not be sent.",
                },
              ],
              isError: true,
            };
          }
        },
      }),
    ],
  });
}
