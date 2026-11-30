/** A file as Slack describes it on a message. */
export type SlackFile = {
  name?: string;
  mimetype?: string;
  size?: number;
  url_private?: string;
};

/** A message forwarded or linked into another, as Slack attaches it. */
type SlackShare = {
  is_share?: boolean;
  is_msg_unfurl?: boolean;
  author_name?: string;
  author_subname?: string;
  text?: string;
  fallback?: string;
  files?: SlackFile[];
};

/** Slack's markup in plain words: `<@U1|ana>` is "@ana", `<url|text>` is "text (url)". */
function plain(text: string) {
  return text
    .replace(/<@([A-Z0-9]+)\|([^>]+)>/g, "@$2")
    .replace(/<@([A-Z0-9]+)>/g, "@$1")
    .replace(/<#[A-Z0-9]+\|([^>]+)>/g, "#$1")
    .replace(/<!(here|channel|everyone)>/g, "@$1")
    .replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/g, "$2 ($1)")
    .replace(/<(https?:\/\/[^>]+)>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/**
 * The messages forwarded into a Slack message, which Slack sends as
 * attachments rather than text: each as a quoted note naming its author,
 * and the files it carried. Link previews of web pages are left out.
 */
export function forwarded(raw: unknown): { text: string; files: SlackFile[] } {
  const attachments = (raw as { attachments?: unknown } | undefined)
    ?.attachments;
  if (!Array.isArray(attachments)) return { text: "", files: [] };
  const shares = (attachments as SlackShare[]).filter(
    (each) => each && (each.is_share || each.is_msg_unfurl),
  );
  const text = shares
    .map((share) => {
      const author = share.author_name ?? share.author_subname;
      const said = plain(share.text ?? share.fallback ?? "").trim();
      const quoted = said
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
      return [
        `[Forwarded message${author ? ` from ${plain(author)}` : ""}]`,
        ...(said ? [quoted] : []),
      ].join("\n");
    })
    .join("\n\n");
  return { text, files: shares.flatMap((share) => share.files ?? []) };
}
