import { test } from "bun:test";
import assert from "node:assert/strict";

import type { BotProfile } from "@raphie/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { renderToStaticMarkup } from "react-dom/server";

import { BackendWorkspace } from "../src/infrastructure/http/backend-workspace";
import { BotBoundary } from "../src/presentation/workspace/bot-boundary";

const bot: BotProfile = {
  id: "6426355c-cdf2-4904-a75d-9d8997fffbe0",
  name: "Juniper",
  description: "",
  personality: "Be brief.",
  instructions: "",
  replyStyle: {
    length: "short",
    warmth: "default",
    formatting: "default",
    emoji: false,
  },
  selfUpdates: { personality: true, owner: true, skills: true },
  revision: 1,
  createdAt: 1,
  updatedAt: 1,
};

async function render(items: BotProfile[] | Error) {
  const backend = new BackendWorkspace("http://127.0.0.1:4317");
  if (items instanceof Error)
    backend.queries
      .getQueryCache()
      .build(backend.queries, { queryKey: ["bots", ""] })
      .setState({ status: "error", error: items, errorUpdateCount: 1 });
  else backend.queries.setQueryData(["bots", ""], { items });
  const routeTree = createRootRoute({
    component: () => (
      <BotBoundary workspace={backend}>
        <p>The workspace</p>
      </BotBoundary>
    ),
  });
  const router = createRouter({ routeTree, history: createMemoryHistory() });
  await router.load();
  try {
    return renderToStaticMarkup(<RouterProvider router={router} />);
  } finally {
    backend.dispose();
  }
}

test("with no bots, as after the last one is deleted, onboarding takes the window from the welcome", async () => {
  // The welcome says where Raphie runs, from the page's address.
  const original = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL("http://127.0.0.1:4320/"),
  });
  let html: string;
  try {
    html = await render([]);
  } finally {
    if (original) Object.defineProperty(globalThis, "location", original);
    else Reflect.deleteProperty(globalThis, "location");
  }
  assert.match(html, /Welcome to raphie/);
  assert.match(html, /Step 1 of 4/);
  // Nothing to go back to.
  assert.doesNotMatch(html, /onboarding-close/);
  assert.doesNotMatch(html, /The workspace/);
});

test("with a bot, the workspace opens on it", async () => {
  const html = await render([bot]);
  assert.match(html, /The workspace/);
  assert.doesNotMatch(html, /Welcome to raphie/);
});

/** Renders with this browser holding `copy` for the fixture runtime. */
async function renderWithCopy(copy: string | undefined) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => copy ?? null, setItem: () => {} },
  });
  try {
    return await render(new Error("The runtime is unavailable."));
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

test("while the runtime does not answer, the workspace opens on the bots it last listed", async () => {
  const copy = JSON.stringify({
    bots: [{ id: bot.id, name: bot.name, description: "" }],
  });
  assert.match(await renderWithCopy(copy), /The workspace/);

  // With nothing kept, it says so, and an empty copy never starts onboarding.
  for (const kept of [undefined, JSON.stringify({ bots: [] })]) {
    const html = await renderWithCopy(kept);
    assert.match(html, /Could not load your bots/);
    assert.doesNotMatch(html, /Welcome to raphie/);
  }
});
