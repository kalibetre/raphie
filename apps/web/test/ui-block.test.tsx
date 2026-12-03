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
  const html = renderToStaticMarkup(<UiBlock nodes={nodes} at={0} />);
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
      at={0}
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

test("a timeline the runtime laid out is drawn as a day, in its own frame", () => {
  const html = renderToStaticMarkup(
    <UiBlock
      at={Date.UTC(2026, 11, 2, 6)}
      nodes={
        [
          { type: "badge", text: "before" },
          {
            type: "timeline",
            title: "Next week",
            children: [],
            schedule: {
              sources: ["Work"],
              items: [
                { kind: "day", date: "2030-01-07" },
                {
                  kind: "event",
                  title: "Planning",
                  start: Date.UTC(2030, 0, 7, 9),
                  end: Date.UTC(2030, 0, 7, 10),
                  sources: [0],
                },
                { kind: "day", date: "2030-01-08" },
                {
                  kind: "event",
                  title: "Review",
                  start: Date.UTC(2030, 0, 8, 9),
                  end: Date.UTC(2030, 0, 8, 10),
                  sources: [0],
                },
              ],
            },
          },
          { type: "badge", text: "after" },
        ] as UiNode[]
      }
    />,
  );
  // Two frames of components around the day view.
  expect(html.match(/class="ui-block"/g)).toHaveLength(2);
  expect(html).toContain('class="shown-card"');
  expect(html).toContain("Planning");
  expect(html).toContain("Review");
  expect(html.indexOf("before")).toBeLessThan(html.indexOf("Planning"));
  expect(html.indexOf("Review")).toBeLessThan(html.indexOf("after"));
});

test("a section Raphie made for linked work opens its app from the title", () => {
  const html = renderToStaticMarkup(
    <UiBlock
      at={0}
      nodes={
        [
          {
            type: "section",
            title: "5f1c2a90 · Reproduce the checkout timeout",
            open: {
              text: "Open in T3 Code",
              url: "t3-thread://v2/fixture/5f1c2a90",
            },
            children: [{ type: "text", text: "Reproduced it." }],
          },
        ] as UiNode[]
      }
    />,
  );
  expect(html).toContain('href="t3-thread://v2/fixture/5f1c2a90"');
  expect(html).toContain('title="Open in T3 Code"');
  // An app's link is handed to the system, not opened in a tab.
  expect(html).not.toContain(
    'target="_blank" rel="noopener noreferrer">5f1c2a90',
  );
});

test("a section's app link opens nothing at an address the browser shouldn't follow", () => {
  const html = renderToStaticMarkup(
    <UiBlock
      at={0}
      nodes={
        [
          {
            type: "section",
            title: "Odd",
            open: { text: "Open in T3 Code", url: "javascript://alert(1)" },
            children: [{ type: "text", text: "x" }],
          },
        ] as UiNode[]
      }
    />,
  );
  expect(html).not.toContain("javascript:");
  expect(html).not.toContain("Open in T3 Code");
});
