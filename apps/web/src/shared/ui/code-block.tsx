import type { ComponentProps, ReactNode } from "react";

import { CopyButton } from "./copy-button";
import { ScrollArea } from "./scroll-area";

/**
 * Monospaced text that scrolls. With `copy`, a Copy button sits in its top
 * right corner and copies that text.
 */
export function CodeBlock({
  children,
  copy,
  ...props
}: ComponentProps<"pre"> & { copy?: string }) {
  const block = (
    <ScrollArea
      className="code-scroll"
      orientation="both"
      viewportLabel="Code and details"
    >
      <pre {...props}>{children}</pre>
    </ScrollArea>
  );
  return copy === undefined ? block : <Copyable text={copy}>{block}</Copyable>;
}

/** `children` with a small Copy button over its top right corner. */
export function Copyable({
  text,
  label = "Copy",
  children,
}: {
  text: string;
  label?: string;
  children: ReactNode;
}) {
  return (
    <div className="copyable">
      {children}
      <CopyButton
        text={text}
        label={label}
        iconOnly
        className="copyable-button"
      />
    </div>
  );
}
