import type { Context } from "@earendil-works/chord/context";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { arr, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { Attachment, ChannelPlatform } from "@raphie/contracts";

import { InputError } from "../../../shared/application/input-error.ts";
import {
  Activity,
  record,
} from "../../activity/infrastructure/pi-activity-journal.ts";
import type { AttachmentStore } from "../../attachments/application/ports.ts";
import { MAX_ATTACHMENT_BYTES } from "../../attachments/domain/policy.ts";
import { MAX_REPLY_FILES } from "../../attachments/infrastructure/send-file-tools.ts";
import { Chats } from "../../conversations/infrastructure/pi-conversation-service.ts";
import type { RuntimeWorkspace } from "../../workspaces/infrastructure/runtime-workspace.ts";
import { workspacePath } from "../../workspaces/infrastructure/workspace-reader.ts";
import { channelNames } from "../domain/binding.ts";
import { ChannelHomes, type HomeAddress } from "./pi-home.ts";

/** Room for a long answer; each platform splits it into messages it accepts. */
const MAX_TEXT = 20_000;

/**
 * Puts the message in the outbox of the owner's private chat on `platform`,
 * once: a replayed call finds the message it already queued. The platform's
 * delivery worker sends it, as it sends replies.
 */
function queue(
  api: ToolExecutionApi,
  ctx: Context,
  platform: ChannelPlatform,
  text: string,
  files: Attachment[],
  available: (address: HomeAddress) => boolean,
) {
  return api.commit(
    async (tx): Promise<{ sent: true } | { refused: string }> => {
      const chats = await tx.doc(Chats);
      const id = `send:${api.taskId}`;
      if (chats.deliveries.some((d) => d.id === id)) return { sent: true };
      const name = channelNames(platform).name;
      const known = ((await tx.doc(ChannelHomes)).direct ?? []).filter(
        (address) => address.provider === platform,
      );
      if (!known.length)
        return {
          refused: `I don't know the owner's private chat on ${name} yet. Ask them to send the bot a direct message on ${name} once, then try again.`,
        };
      const address = known.find(available);
      if (!address)
        return {
          refused: `${name} isn't connected for the owner right now, or they are no longer allowed to use it. Check Settings → Channels.`,
        };
      const turn = chats.turns.findLast(
        (t) =>
          t.conversationId === api.conversationId && t.status === "pending",
      );
      chats.deliveries.push({
        id,
        turnId: turn?.id ?? "",
        threadId: address.conversation,
        connectionId: address.connectionId,
        text,
        ...(files.length ? { files } : {}),
        status: "pending",
      });
      record(
        await tx.doc(Activity),
        "channel.sent",
        `Sent a message to ${name}`,
        {
          conversationId: api.conversationId,
          ...(turn ? { runId: turn.id } : {}),
          operationId: id,
          details: { platform, files: files.length },
        },
      );
      return { sent: true };
    },
    ctx,
  );
}

/**
 * `send_to_channel`: the bot sends the owner a message, with any files, in
 * their own private chat with it on Slack, Telegram or Discord. It reaches
 * only that chat, which the owner last wrote to the bot from, never a
 * channel or another person.
 */
export function createSendToChannelTools(
  workspace: Pick<RuntimeWorkspace, "list" | "download">,
  files: Pick<AttachmentStore, "publish">,
  available: (address: HomeAddress) => boolean,
) {
  return defineExtension({
    name: "raphie.send-to-channel",
    tools: [
      defineTool({
        name: "send_to_channel",
        description: `Send the owner a message in their own private chat with you on Slack, Telegram or Discord, such as "send this to Slack". Put the whole message in text, as it should read there; when they point at an earlier message, copy it in full. To include files, give their workspace paths (up to ${MAX_REPLY_FILES}, 8 MiB each). It reaches only the owner, never a channel or anyone else.`,
        parameters: obj({
          platform: oneOf(["slack", "telegram", "discord"]),
          text: str({ minLength: 1 }),
          paths: opt(arr(str({ minLength: 1, maxLength: 1024 }))),
        }),
        replay: "safe",
        execute: async (args, api, ctx) => {
          try {
            const text = args.text.trim();
            if (!text) throw new InputError("Write the message to send.");
            if (text.length > MAX_TEXT)
              throw new InputError(
                `Messages are limited to ${MAX_TEXT.toLocaleString("en-US")} characters. Send a shorter one, or a file.`,
              );
            const paths = [...new Set(args.paths ?? [])];
            if (paths.length > MAX_REPLY_FILES)
              throw new InputError(
                `A message can carry ${MAX_REPLY_FILES} files. Send the rest in another message.`,
              );
            if (paths.length && !files.publish)
              throw new InputError("Sending files is unavailable.");
            const sent: Attachment[] = [];
            for (const each of paths) {
              const path = workspacePath(each);
              const parent =
                path.slice(0, path.lastIndexOf("/")) || "/workspace";
              const listing = await workspace.list(parent);
              const file = await workspace.download(path, listing.revision);
              if (file.bytes.length > MAX_ATTACHMENT_BYTES)
                throw new InputError("Files must be 8 MiB or smaller.");
              sent.push(await files.publish!(path, file.bytes));
            }
            const platform = args.platform as ChannelPlatform;
            const result = await queue(
              api,
              ctx,
              platform,
              text,
              sent,
              available,
            );
            if ("refused" in result) throw new InputError(result.refused);
            const name = channelNames(platform).name;
            return {
              output: [
                {
                  type: "text" as const,
                  text: `Sent to the owner's private chat on ${name}${sent.length ? `, with ${sent.length === 1 ? "1 file" : `${sent.length} files`}` : ""}. Tell them it is on its way; don't repeat the message here.`,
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
                      : "The message could not be sent.",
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
