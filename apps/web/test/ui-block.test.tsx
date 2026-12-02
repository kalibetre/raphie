import { expect, test } from "bun:test";

import type { UiNode } from "@raphie/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";

import { markdownComponents } from "../src/domains/conversations/presentation/markdown-components";
import {
  pendingUi,
  UiBlock,
} from "../src/domains/conversations/presentation/ui-block";

const nodes = [
  {
    type: "section",
    title: "Waiting on you",
    source: "GitHub",
    warning: "Bitbucket could not be read.",
    children: [
      {
        type: "row",
        children: [
          { type: "key", text: "#88" },
          {
            type: "link",
            text: "Fix token refresh",
            url: "https://github.com/acme/api/pull/88",
          },
          { type: "badge", text: "CI failing", tone: "bad" },
          { type: "people", names: ["Kalkidan Betre"] },
        ],
      },
      {
        type: "table",
        columns: ["Check", "Result"],
        children: [
          {
            type: "table-row",
            children: [
              { type: "text", text: "lint" },
              { type: "badge", text: "passing", tone: "good" },
            ],
          },
        ],
      },
    ],
    omitted: 3,
  },
] as UiNode[];

test("a block draws its components, with links out in a new tab", () => {
  const html = renderToStaticMarkup(<UiBlock nodes={nodes} />);
  expect(html).toContain('aria-label="Waiting on you"');
  expect(html).toContain(
    '<a class="ui-block-link" href="https://github.com/acme/api/pull/88" target="_blank" rel="noopener noreferrer">Fix token refresh</a>',
  );
  expect(html).toContain('role="note">Bitbucket could not be read.</p>');
  expect(html).toContain(">CI failing</span>");
  expect(html).toContain('aria-label="Kalkidan Betre"');
  expect(html).toContain(">KB</span>");
  expect(html).toContain('<th scope="col" class="ui-block-th">Result</th>');
  expect(html).toContain(">and 3 more</p>");
});

test("a component that only stands inside its parent is not drawn alone", () => {
  const html = renderToStaticMarkup(
    <UiBlock
      nodes={
        [{ type: "event", title: "Stray", start: "2026-12-02" }] as UiNode[]
      }
    />,
  );
  expect(html).not.toContain("Stray");
});

test("while a reply is written, a ui block is a placeholder and other code is code", () => {
  const writing = renderToStaticMarkup(
    <ReactMarkdown components={pendingUi(markdownComponents)}>
      {'Here.\n\n```ui\n{"type": "sect'}
    </ReactMarkdown>,
  );
  expect(writing).toContain("Preparing a block…");
  expect(writing).not.toContain("sect");

  const code = renderToStaticMarkup(
    <ReactMarkdown components={pendingUi(markdownComponents)}>
      {"```json\n{}\n```"}
    </ReactMarkdown>,
  );
  expect(code).not.toContain("Preparing a block");
  expect(code).toContain("{}");
});
