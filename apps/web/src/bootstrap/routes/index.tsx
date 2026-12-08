import { createFileRoute } from "@tanstack/react-router";

import { activityId } from "../../domains/activity/presentation/activity-focus";
import {
  isSection,
  type Section,
} from "../../domains/settings/presentation/settings";
import { Workspace } from "../../presentation/workspace/workspace";

export const Route = createFileRoute("/")({
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    conversation?: number;
    view?: "settings" | "notifications";
    section?: Section;
    /** A skill to open under Settings → Skills. */
    skill?: string;
    /** A work item to show under Settings → Work. */
    item?: string;
    /** A run whose events Settings → Activity shows. */
    run?: string;
    /** The step of that run to open, by the id its events carry. */
    step?: string;
    bot?: string;
    /** The paired runtime the bot runs on; none for this host's own. */
    runtime?: string;
  } => ({
    bot:
      typeof search.bot === "string" && /^[a-zA-Z0-9-]{1,80}$/.test(search.bot)
        ? search.bot
        : undefined,
    runtime:
      typeof search.runtime === "string" &&
      /^[a-zA-Z0-9-]{1,80}$/.test(search.runtime)
        ? search.runtime
        : undefined,
    conversation:
      Number.isSafeInteger(Number(search.conversation)) &&
      Number(search.conversation) > 0
        ? Number(search.conversation)
        : undefined,
    // Older links used view=plugins and view=diagnostics before both moved
    // into Settings.
    view:
      search.view === "notifications"
        ? "notifications"
        : ["diagnostics", "plugins", "settings"].includes(search.view as string)
          ? "settings"
          : undefined,
    section:
      search.view === "diagnostics"
        ? "telemetry"
        : search.view === "plugins"
          ? "plugins"
          : isSection(search.section)
            ? search.section
            : undefined,
    skill:
      search.section === "skills" &&
      typeof search.skill === "string" &&
      /^[a-z0-9-]{1,64}$/.test(search.skill)
        ? search.skill
        : undefined,
    item:
      search.section === "work" &&
      typeof search.item === "string" &&
      /^w-[0-9]{1,9}$/.test(search.item)
        ? search.item
        : undefined,
    run: activityId(search, search.run),
    step: search.run ? activityId(search, search.step) : undefined,
  }),
  component: IndexPage,
});

function IndexPage() {
  const { conversation, ...search } = Route.useSearch();
  return <Workspace legacyConversationId={conversation} {...search} />;
}
