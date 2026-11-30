import type { AdapterPostableMessage, CardElement } from "chat";

import type { AttachmentStore } from "../../domains/attachments/application/ports.ts";
import type { RenderDelivery } from "../../domains/delivery/application/worker.ts";
import { approvalCard, askCard, toolApprovalCard } from "./cards.ts";
import { splitMarkdown } from "./split-markdown.ts";

type ChatSdkOperation = {
  threadId: string;
  messageId?: string;
  raw?: string;
  markdown?: string;
  card?: CardElement;
  files?: { filename: string; base64: string }[];
  /**
   * Archived files to upload with the message, by reference: their bytes
   * stay in the attachment archive, which never changes them, rather than
   * in the delivery record.
   */
  attachments?: { id: string; filename: string }[];
};

/**
 * Store complete platform payloads before network I/O; bytes survive a restart
 * too. A reply is split into chunks the platform accepts, without leaving a
 * code block open across them, and sent as raw text (Discord renders
 * Markdown itself) or as Markdown for the adapter to convert.
 */
export function chatSdkRenderer(
  files: AttachmentStore,
  reply: { chunk: number; format: "raw" | "markdown" },
): RenderDelivery {
  return async (intent) => {
    const base = { threadId: intent.threadId };
    if (intent.source === "chat") {
      const parts = splitMarkdown(intent.text, reply.chunk);
      const attachments = intent.files?.map((file) => ({
        id: file.id,
        filename: file.name,
      }));
      // The files go with the reply's last part, under all of its text.
      return parts.map((part, index) =>
        JSON.stringify({
          ...base,
          [reply.format]: part,
          ...(attachments?.length && index === parts.length - 1
            ? { attachments }
            : {}),
        }),
      );
    }
    const messageId =
      intent.kind === "resolved"
        ? (intent.originalMessageId ?? undefined)
        : undefined;
    const operation: ChatSdkOperation = { ...base, messageId };
    if (intent.source === "ask") operation.card = askCard(intent.ask);
    else if (intent.source === "tool") {
      operation.card = toolApprovalCard(intent.approval);
      if (!messageId)
        operation.files = [
          {
            filename: `tool-request-${intent.approval.id}.json`,
            base64: Buffer.from(
              JSON.stringify(
                {
                  server: intent.approval.server,
                  tool: intent.approval.tool,
                  arguments: JSON.parse(intent.approval.argumentsJson),
                },
                null,
                2,
              ),
            ).toString("base64"),
          },
        ];
    } else if (intent.kind === "result") {
      operation.raw = `Completed request ${intent.approval.id}.`;
      operation.files = await Promise.all(
        intent.approval.results.map(async (file) => ({
          filename: file.name,
          base64: Buffer.from(await files.read(file.id)).toString("base64"),
        })),
      );
    } else operation.card = approvalCard(intent.approval);
    return [JSON.stringify(operation)];
  };
}

/** A stored operation as the message to post, with its files' bytes read. */
export async function decodeChatSdkOperation(
  payload: string,
  archive?: Pick<AttachmentStore, "read">,
) {
  // Only the trusted renderer writes these durable records, never inbound JSON.
  const operation = JSON.parse(payload) as ChatSdkOperation;
  const inline = (operation.files ?? []).map((file) => ({
    filename: file.filename,
    data: Buffer.from(file.base64, "base64"),
  }));
  const archived = archive
    ? await Promise.all(
        (operation.attachments ?? []).map(async (file) => ({
          filename: file.filename,
          data: Buffer.from(await archive.read(file.id)),
        })),
      )
    : [];
  const all = [...inline, ...archived];
  const files = all.length ? all : undefined;
  const message: AdapterPostableMessage =
    operation.messageId && operation.card
      ? operation.card
      : operation.card
        ? { card: operation.card, files }
        : operation.markdown !== undefined
          ? { markdown: operation.markdown, files }
          : { raw: operation.raw ?? "", files };
  return {
    threadId: operation.threadId,
    messageId: operation.messageId,
    message,
  };
}
