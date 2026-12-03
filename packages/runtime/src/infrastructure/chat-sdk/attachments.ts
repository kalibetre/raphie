import type { Attachment as ChatAttachment } from "chat";

import type { AttachmentStore } from "../../domains/attachments/application/ports.ts";
import { MAX_ATTACHMENT_BYTES } from "../../domains/attachments/domain/policy.ts";
import { InputError } from "../../shared/application/input-error.ts";

/** The most files one message can carry, as in the web workspace. */
export const MAX_MESSAGE_FILES = 4;

/** A file's name, or one made from its kind when the platform gives none. */
function nameOf(file: ChatAttachment, n: number) {
  const name = file.name?.trim();
  if (name) return name;
  const extension = file.mimeType?.split("/")[1]?.replace(/[^a-z0-9]/gi, "");
  return `${file.type}-${n + 1}${extension ? `.${extension}` : ""}`;
}

/**
 * Downloads the files of a message from a chat platform and keeps each as
 * an upload in the bot's workspace, as a file sent from the web workspace
 * is. Returns their ids for the turn. Refuses, with what to do, a message
 * with too many or too large files, or one whose files can't be read:
 * `unreadable` says how to fix that on the platform.
 */
export async function receiveFiles(
  files: readonly ChatAttachment[],
  store: AttachmentStore,
  unreadable: string,
): Promise<string[]> {
  if (!files.length) return [];
  if (files.length > MAX_MESSAGE_FILES)
    throw new InputError(
      `Send at most ${MAX_MESSAGE_FILES} files in one message.`,
    );
  if (!store.upload)
    throw new InputError("This bot can't receive files right now.", 503);
  const ids: string[] = [];
  for (const [n, file] of files.entries()) {
    const name = nameOf(file, n);
    if (file.size !== undefined && file.size > MAX_ATTACHMENT_BYTES)
      throw new InputError(`${name} is larger than 8 MiB.`);
    let data: Buffer | ArrayBuffer | Blob | undefined;
    try {
      data = file.data ?? (await file.fetchData?.());
    } catch {
      data = undefined;
    }
    if (!data)
      throw new InputError(`I couldn't download ${name}. ${unreadable}`);
    const bytes =
      data instanceof Blob
        ? new Uint8Array(await data.arrayBuffer())
        : new Uint8Array(data);
    if (bytes.byteLength > MAX_ATTACHMENT_BYTES)
      throw new InputError(`${name} is larger than 8 MiB.`);
    ids.push((await store.upload(name, bytes)).id);
  }
  // The same file twice is one upload: a turn takes each file once.
  return [...new Set(ids)];
}
