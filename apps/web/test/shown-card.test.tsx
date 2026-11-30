import { expect, test } from "bun:test";

import type { SessionCard } from "@raphie/contracts";
import { renderToStaticMarkup } from "react-dom/server";

import { ShownCard } from "../src/domains/conversations/presentation/shown-card";

const shown = (open?: string): SessionCard => ({
  id: "c-1",
  conversationId: "s-1",
  turnId: "t-1",
  createdAt: Date.UTC(2026, 10, 30, 10),
  card: {
    type: "item",
    title: "Reproduce the checkout timeout",
    key: "5f1c2a90",
    sources: ["T3 Code"],
    fields: [
      { label: "Status", badge: { label: "Completed", tone: "good" } },
      { label: "Runs on", value: "Opus · medium effort · claude work" },
      {
        label: "Pull request",
        value: "acme/shop#42 · open",
        url: "https://github.com/acme/shop/pull/42",
      },
      { label: "Odd", value: "not a link", url: "javascript:alert(1)" },
    ],
    body: "Reproduced it.",
    ...(open ? { open: { label: "Open in T3 Code", url: open } } : {}),
  },
});

test("linked work's card links its pull requests, and its title opens the app", () => {
  const html = renderToStaticMarkup(
    <ShownCard shown={shown("t3-thread://v2/env/5f1c2a90")} />,
  );
  for (const text of [
    "Reproduce the checkout timeout",
    "5f1c2a90 · T3 Code",
    "Completed",
    "Opus · medium effort · claude work",
    'href="https://github.com/acme/shop/pull/42"',
    "Reproduced it.",
    'href="t3-thread://v2/env/5f1c2a90"',
    'title="Open in T3 Code"',
  ])
    expect(html).toContain(text);
  // An app's link opens in place, for the system to hand to the app.
  expect(html).not.toMatch(/href="t3-thread:[^"]*"[^>]*target=/);
  // Only web addresses become links in a field.
  expect(html).not.toContain("javascript:");
});

test("a card opens nothing at an address the browser shouldn't follow", () => {
  const html = renderToStaticMarkup(
    <ShownCard shown={shown("javascript://alert(1)")} />,
  );
  expect(html).not.toContain("Open in T3 Code");
  expect(html).not.toContain("javascript:");
});
