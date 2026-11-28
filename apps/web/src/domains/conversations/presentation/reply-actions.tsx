import { Check, Copy, Reply } from "lucide-react";
import { useEffect, useState } from "react";

import { copyText } from "../../../shared/browser/clipboard";
import { Button } from "../../../shared/ui/button";

/**
 * Under a message (a finished reply or the owner's own), shown while it is
 * pointed at: copy its text, reply to it (the next message quotes it), and
 * when it was said, with what it cost on hover.
 */
export function ReplyActions({
  text,
  at,
  time,
  title,
  onReply,
}: {
  /** The reply's words; with none, only the time shows. */
  text: string;
  at?: number;
  /** `at` as the conversation shows times. */
  time?: string;
  /** What the reply cost, for the curious. */
  title?: string;
  onReply?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <div className="reply-actions">
      {text.trim() && (
        <Button
          variant="ghost"
          size="icon-xs"
          className="reply-action"
          aria-label={copied ? "Copied" : "Copy"}
          title={copied ? "Copied" : "Copy"}
          onClick={() => {
            void copyText(text).then(setCopied);
          }}
        >
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        </Button>
      )}
      {onReply && text.trim() && (
        <Button
          variant="ghost"
          size="icon-xs"
          className="reply-action"
          aria-label="Reply"
          title="Reply"
          onClick={onReply}
        >
          <Reply aria-hidden="true" />
        </Button>
      )}
      {at && time && (
        <time
          className="reply-time"
          dateTime={new Date(at).toISOString()}
          title={title}
        >
          {time}
        </time>
      )}
    </div>
  );
}
