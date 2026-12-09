import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";

import { copyText } from "../browser/clipboard";
import { Button } from "./button";
import { cn } from "./utils";

/**
 * Copies `text`, then shows a check and "Copied" for a moment. With
 * `iconOnly` it is a small ghost icon whose name is `label`; otherwise an
 * outline button that says `label`.
 */
export function CopyButton({
  text,
  label = "Copy",
  iconOnly = false,
  size = "sm",
  className,
}: {
  text: string;
  label?: string;
  iconOnly?: boolean;
  /** The labelled button's size, to match the buttons beside it. */
  size?: "sm" | "default";
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const name = copied ? "Copied" : label;
  const glyph = copied ? (
    <Check aria-hidden="true" />
  ) : (
    <Copy aria-hidden="true" />
  );
  const copy = () => void copyText(text).then(setCopied);
  if (iconOnly)
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className={cn("copy-button", className)}
        aria-label={name}
        title={name}
        onClick={copy}
      >
        {glyph}
      </Button>
    );
  return (
    <Button
      type="button"
      variant="outline"
      size={size}
      className={cn("copy-button", className)}
      onClick={copy}
    >
      {glyph}
      {name}
    </Button>
  );
}
