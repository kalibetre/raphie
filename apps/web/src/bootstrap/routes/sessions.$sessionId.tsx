import { createFileRoute } from "@tanstack/react-router";

import { activityId } from "../../domains/activity/presentation/activity-focus";
import {
  isSection,
  type Section,
} from "../../domains/settings/presentation/settings";
import { Workspace } from "../../presentation/workspace/workspace";

export const Route = createFileRoute("/sessions/$sessionId")({
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    view?: "settings" | "notifications";
    section?: Section;
    bot?: string;
    /** The paired runtime the bot runs on; none for this host's own. */
    runtime?: string;
    message?: string;
    /** A work item to show under Settings → Work. */
    item?: string;
    /** A run whose events Settings → Activity shows. */
    run?: string;
    /** The step of that run to open, by the id its events carry. */
    step?: string;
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
    // Diagnostics moved into Settings → Diagnostics.
    view:
      search.view === "notifications"
        ? "notifications"
        : search.view === "diagnostics" || search.view === "settings"
          ? "settings"
          : undefined,
    message:
      typeof search.message === "string" &&
      /^[a-zA-Z0-9-]{1,100}$/.test(search.message)
        ? search.message
        : undefined,
    section:
      search.view === "diagnostics"
        ? "telemetry"
        : isSection(search.section)
          ? search.section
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
  component: SessionPage,
});

function SessionPage() {
  return (
    <Workspace sessionId={Route.useParams().sessionId} {...Route.useSearch()} />
  );
}
