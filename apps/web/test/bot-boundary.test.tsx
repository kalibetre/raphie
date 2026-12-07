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

async function render(items: BotProfile[]) {
  const backend = new BackendWorkspace("http://127.0.0.1:4317");
  backend.queries.setQueryData(["bots"], { items });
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
