import { test } from "bun:test";
import assert from "node:assert/strict";

import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";

import { markdownComponents } from "../src/domains/conversations/presentation/markdown-components";
import { plainCode } from "../src/shared/syntax/highlighted-code";
import { CodeBlock } from "../src/shared/ui/code-block";
import { CopyButton } from "../src/shared/ui/copy-button";

const copies = (markup: string) =>
  markup.match(/copyable-button/g)?.length ?? 0;

test("a code block offers Copy only when given the text to copy", () => {
  assert.equal(copies(renderToStaticMarkup(<CodeBlock>{"{}"}</CodeBlock>)), 0);
  const markup = renderToStaticMarkup(<CodeBlock copy="{}">{"{}"}</CodeBlock>);
  assert.equal(copies(markup), 1);
  assert.match(markup, /aria-label="Copy"/);
});

test("every fenced block in a reply has Copy, with or without a language", () => {
  const markup = renderToStaticMarkup(
    <ReactMarkdown components={markdownComponents}>
      {"```rust\nfn main() {}\n```\n\n```\nplain text\n```"}
    </ReactMarkdown>,
  );
  assert.equal(copies(markup), 2);
});

test("a fence with no language copies its text without the last newline", () => {
  assert.equal(plainCode(<code>{"ls -la\n"}</code>), "ls -la");
  assert.equal(plainCode("loose"), undefined);
});

test("a labelled Copy button says what it copies", () => {
  const markup = renderToStaticMarkup(
    <CopyButton text="/pair K7Q2-M9XD" label="Copy /pair message" />,
  );
  assert.match(markup, /Copy \/pair message/);
  assert.doesNotMatch(markup, /aria-label/);
});
