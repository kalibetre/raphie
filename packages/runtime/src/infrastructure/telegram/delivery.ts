import type { ToolApproval } from "../../domains/approvals/domain/tool-approval.ts";
import {
  type Ask,
  askCallback,
  askChatText,
} from "../../domains/asks/domain/ask.ts";
import type { AttachmentStore } from "../../domains/attachments/application/ports.ts";
import { isSharedTelegramDestination } from "../../domains/channels/domain/binding.ts";
import type { RenderDelivery } from "../../domains/delivery/application/worker.ts";
import { retryRateLimited, type TelegramApi, TelegramApiError } from "./api.ts";

/** Telegram rejects text over 4096 characters; stay well inside it. */
export const CHUNK_SIZE = 4000;

const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;
const PREVIEW_BUDGET = 2400;

export const APPROVE = "ta:";

export const REJECT = "tr:";

export type TelegramOperation = {
  chatId: string;
  /** Present when an earlier message is edited instead of posting a new one. */
  messageId?: string;
  text: string;
  html?: boolean;
  buttons?: { text: string; data: string }[];
  /** Each button on its own row, for answers longer than a word. */
  stacked?: true;
  document?: { filename: string; base64: string; caption: string };
  /**
   * A file the bot sent, by reference to the attachment archive: a photo
   * shows in the chat, anything else is a document to download.
   */
  file?: { id: string; filename: string; photo: boolean };
};

/** The images Telegram shows as a photo; others go as a document. */
const PHOTO_TYPES = new Set(["image/png", "image/jpeg"]);

export function escapeHtml(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Never splits a surrogate pair; prefers a paragraph, line or word boundary. */
export function chunkText(text: string, size = CHUNK_SIZE) {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > size) {
    let cut = size;
    const window = rest.slice(0, size);
    const boundary = Math.max(
      window.lastIndexOf("\n\n"),
      window.lastIndexOf("\n"),
      window.lastIndexOf(" "),
    );
    if (boundary > size / 2) cut = boundary + 1;
    else if (/[\uD800-\uDBFF]/.test(rest[cut - 1] ?? "")) cut--;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  parts.push(rest);
  return parts;
}

/** Escaped prefix whose HTML length stays within the budget. */
function escapedPrefix(text: string, budget: number) {
  let html = "";
  let used = 0;
  for (const char of text) {
    const next = escapeHtml(char);
    if (used + next.length > budget) return { html, truncated: true };
    html += next;
    used += next.length;
  }
  return { html, truncated: false };
}

function toolOperation(
  chatId: string,
  approval: ToolApproval,
  messageId?: string,
): TelegramOperation[] {
  const pending =
    approval.status === "pending" && Date.now() < approval.expiresAt;
  const title = escapeHtml(
    pending
      ? `Approve ${approval.server.slice(0, 80)}: ${approval.tool.slice(0, 120)}`
      : `Tool request ${approval.status}`,
  );
  const json = JSON.stringify(JSON.parse(approval.argumentsJson), null, 2);
  const preview = escapedPrefix(json, PREVIEW_BUDGET);
  const full = Buffer.from(json);
  const attach = preview.truncated && full.length <= MAX_DOCUMENT_BYTES;
  const note = !preview.truncated
    ? ""
    : attach
      ? "\nArguments are truncated here. The complete JSON follows in the next message; review it before approving."
      : "\nArguments are truncated here and too large to attach. Review them in the web workspace before approving.";
  const text =
    `<b>${title}</b>\n` +
    (pending && approval.summary
      ? `${escapeHtml(approval.summary.slice(0, 200))}\n`
      : "") +
    "Review the exact arguments below. Approval permits one call, which may change external data.\n" +
    `<pre>${preview.html}${preview.truncated ? "\n…" : ""}</pre>${escapeHtml(note)}\n` +
    `Expires: ${new Date(approval.expiresAt).toISOString()}\nRequest: ${escapeHtml(approval.id)}`;
  const operation: TelegramOperation = {
    chatId,
    messageId,
    text,
    html: true,
    ...(pending
      ? {
          buttons: [
            { text: "Approve once", data: `${APPROVE}${approval.id}` },
            { text: "Decline", data: `${REJECT}${approval.id}` },
          ],
        }
      : {}),
  };
  return !messageId && attach
    ? [
        operation,
        {
          chatId,
          text: "Full arguments",
          document: {
            filename: `tool-request-${approval.id}.json`,
            base64: full.toString("base64"),
            caption: `Full arguments for request ${approval.id}`,
          },
        },
      ]
    : [operation];
}

/** A bot's question with one button per answer, or the settled question. */
function askOperation(
  chatId: string,
  ask: Ask,
  messageId?: string,
): TelegramOperation {
  const pending = ask.status === "pending" && Date.now() < ask.expiresAt;
  return {
    chatId,
    ...(messageId ? { messageId } : {}),
    text: askChatText(ask),
    ...(pending
      ? {
          stacked: true as const,
          buttons: ask.options.map((option, choice) => ({
            text: option.label,
            data: askCallback(ask, choice),
          })),
        }
      : {}),
  };
}

/** Store complete platform payloads before network I/O, as the Discord renderer does. */
export function telegramRenderer(): RenderDelivery {
  return async (intent) => {
    const chatId = intent.threadId.replace(/^telegram:/, "");
    // Defense in depth: no card, argument document or decision buttons may go to a group.
    if (
      intent.source === "tool" &&
      isSharedTelegramDestination({
        provider: "telegram",
        conversation: intent.threadId,
      })
    )
      return [
        JSON.stringify({
          chatId,
          text: "Open the web workspace to review this tool request. Approval details are not posted to groups.",
        }),
      ];
    const operations: TelegramOperation[] =
      intent.source === "chat"
        ? [
            ...chunkText(intent.text || "(empty reply)").map((text) => ({
              chatId,
              text,
            })),
            // The files the bot sent, each a message of its own after the text.
            ...(intent.files ?? []).map((file) => ({
              chatId,
              text: "",
              file: {
                id: file.id,
                filename: file.name,
                photo: PHOTO_TYPES.has(file.mimeType ?? ""),
              },
            })),
          ]
        : intent.source === "ask"
          ? [
              askOperation(
                chatId,
                intent.ask,
                intent.kind === "resolved"
                  ? (intent.originalMessageId ?? undefined)
                  : undefined,
              ),
            ]
          : intent.source === "tool"
            ? toolOperation(
                chatId,
                intent.approval,
                intent.kind === "resolved"
                  ? (intent.originalMessageId ?? undefined)
                  : undefined,
              )
            : [
                {
                  chatId,
                  text: "File approvals are not supported in Telegram. Use the web workspace.",
                },
              ];
    return operations.map((operation) => JSON.stringify(operation));
  };
}

export function decodeTelegramOperation(payload: string) {
  // Only the trusted renderer writes these durable records, never inbound JSON.
  return JSON.parse(payload) as TelegramOperation;
}

/** Returns the platform message ID. Waits out 429 replies, which prove nothing was sent. */
export async function sendTelegramOperation(
  api: TelegramApi,
  operation: TelegramOperation,
  sleep?: (ms: number) => Promise<unknown>,
  archive?: Pick<AttachmentStore, "read">,
) {
  if (operation.file) {
    const { id, filename, photo } = operation.file;
    if (!archive) throw new Error("Telegram file sending is unavailable.");
    const data = await archive.read(id);
    const document = () =>
      retryRateLimited(
        () => api.sendDocument(operation.chatId, filename, data),
        sleep,
      );
    if (!photo) return String((await document()).message_id);
    try {
      const sent = await retryRateLimited(
        () => api.sendPhoto(operation.chatId, filename, data),
        sleep,
      );
      return String(sent.message_id);
    } catch (error) {
      // Telegram refuses some images as photos (too large, or an extreme
      // shape) without sending anything; the file still goes, as a document.
      if (error instanceof TelegramApiError && error.status === 400)
        return String((await document()).message_id);
      throw error;
    }
  }
  const keyboard = operation.buttons?.map((button) => ({
    text: button.text,
    callback_data: button.data,
  }));
  const rows = keyboard
    ? operation.stacked
      ? keyboard.map((button) => [button])
      : [keyboard]
    : [];
  const message = {
    chat_id: operation.chatId,
    text: operation.text,
    ...(operation.html ? { parse_mode: "HTML" as const } : {}),
  };
  if (operation.messageId) {
    try {
      await retryRateLimited(
        () =>
          api.editMessageText({
            ...message,
            message_id: Number(operation.messageId),
            // An empty keyboard removes the buttons from a settled request.
            reply_markup: { inline_keyboard: rows },
          }),
        sleep,
      );
    } catch (error) {
      // The message already shows this state, so the edit's goal is met.
      if (
        !(error instanceof TelegramApiError) ||
        !/message is not modified/i.test(error.message)
      )
        throw error;
    }
    return operation.messageId;
  }
  const sent = operation.document
    ? await retryRateLimited(
        () =>
          api.sendDocument(
            operation.chatId,
            operation.document!.filename,
            Buffer.from(operation.document!.base64, "base64"),
            operation.document!.caption,
          ),
        sleep,
      )
    : await retryRateLimited(
        () =>
          api.sendMessage({
            ...message,
            ...(keyboard ? { reply_markup: { inline_keyboard: rows } } : {}),
          }),
        sleep,
      );
  return String(sent.message_id);
}
