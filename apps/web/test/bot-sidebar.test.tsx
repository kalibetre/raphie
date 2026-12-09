import { test } from "bun:test";
import assert from "node:assert/strict";

import { renderToStaticMarkup } from "react-dom/server";

import type { TeamRoster } from "../src/domains/settings/infrastructure/use-runtime-roster";
import { BotSidebar } from "../src/domains/settings/presentation/bot-sidebar";
import { BotTonesProvider } from "../src/domains/settings/presentation/bot-tones";
import { SidebarProvider } from "../src/shared/ui/sidebar";

const team: TeamRoster[] = [
  {
    runtime: "",
    name: "homelab",
    reachable: true,
    missing: false,
    bots: [{ id: "raphie", name: "Raphie", description: "", color: null }],
  },
  {
    runtime: "attic-id",
    name: "attic",
    reachable: false,
    missing: false,
    // The same id as a bot here: a different bot on another runtime.
    bots: [{ id: "raphie", name: "Archivist", description: "", color: null }],
  },
];

function render(runtime: string, connected = true) {
  return renderToStaticMarkup(
    <SidebarProvider>
      <BotTonesProvider bots={[]}>
        <BotSidebar
          team={team}
          runtime={runtime}
          botId="raphie"
          sessions={() => []}
          unread={() => 0}
          onSelect={() => {}}
          onOpen={() => {}}
          onSettings={() => {}}
          onCreate={() => {}}
          connected={connected}
          onRetry={() => {}}
        />
      </BotTonesProvider>
    </SidebarProvider>,
  );
}

test("the sidebar lists every runtime's bots in one list, without saying where they run", () => {
  const html = render("");
  assert.match(html, /aria-label="Raphie, Available"/);
  // Only the bots of the runtime that does not answer are offline.
  assert.match(html, /aria-label="Archivist, Offline"/);
  // No runtime names, headings or labels.
  assert.doesNotMatch(html, /homelab|attic/);
  // The selected bot is the one on the selected runtime, not its namesake.
  assert.equal(html.match(/aria-current="page"/g)?.length, 1);
  assert.match(
    render("attic-id"),
    /aria-current="page"[^>]*aria-label="Archivist, Offline"/,
  );
});

test("the footer is a Settings row, not a name that could be read as the bot", () => {
  const html = render("");
  const footer = html.slice(html.indexOf("<footer"));
  assert.match(footer, /aria-label="Settings"/);
  assert.match(footer, />Settings</);
  assert.doesNotMatch(footer, /raphie/i);
  assert.doesNotMatch(footer, /Reconnecting/);
  const offline = render("", false);
  assert.match(offline.slice(offline.indexOf("<footer")), /Reconnecting…/);
});
