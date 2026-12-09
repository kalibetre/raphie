import type { SessionSummary } from "@raphie/contracts";
import { Plus, Settings } from "lucide-react";
import { Fragment, type ReactElement } from "react";

import { ScrollArea } from "../../../shared/ui/scroll-area";
import { useSidebar } from "../../../shared/ui/sidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../../../shared/ui/tooltip";
import {
  presence,
  waitingLine,
  waitingOnOwner,
} from "../application/team-presence";
import type { TeamRoster } from "../infrastructure/use-runtime-roster";
import { BotAvatar } from "./bot-avatar";
import { useBotStyle } from "./bot-tones";

export function BotSidebar({
  team,
  runtime,
  botId,
  sessions,
  unread,
  onSelect,
  onOpen,
  onSettings,
  onCreate,
  connected,
  onRetry,
  needsSetup = false,
}: {
  /** Each runtime's bots, and whether it answers. */
  team: TeamRoster[];
  /** The selected bot, and the runtime it runs on. */
  runtime: string;
  botId: string;
  sessions: (runtime: string, botId: string) => SessionSummary[];
  unread: (runtime: string, botId: string, session: SessionSummary) => number;
  onSelect: (id: string, runtime: string) => void;
  /** Opens one of a bot's sessions, such as one waiting for an approval. */
  onOpen: (botId: string, sessionId: string, runtime: string) => void;
  onSettings: () => void;
  onCreate: () => void;
  connected: boolean;
  onRetry: () => void;
  /** The selected bot has no model yet; others are not known here. */
  needsSetup?: boolean;
}) {
  const botStyle = useBotStyle();
  // One list, whichever runtime each bot runs on: where it runs is on its
  // About page, not here.
  const bots = team.flatMap((roster) =>
    roster.bots.map((bot) => ({
      ...bot,
      runtime: roster.runtime,
      reachable: roster.reachable,
      key: `${roster.runtime}/${bot.id}`,
    })),
  );
  const missing = team.length > 0 && team.every((roster) => roster.missing);
  const { isMobile, state } = useSidebar();
  // Collapsed on a desktop, the roster is a rail of avatars named on hover.
  const rail = !isMobile && state === "collapsed";
  const tip = (key: string, label: string, trigger: ReactElement) =>
    rail ? (
      <Tooltip key={key}>
        <TooltipTrigger render={trigger} />
        <TooltipContent side="right">{label}</TooltipContent>
      </Tooltip>
    ) : (
      <Fragment key={key}>{trigger}</Fragment>
    );
  // What waits on the owner, one line per teammate, pinned on top. Not
  // from a runtime out of reach: what it last said may be done.
  const requests = bots
    .filter((b) => b.reachable)
    .flatMap((b) => {
      const waiting = waitingOnOwner(sessions(b.runtime, b.id));
      return waiting ? [{ bot: b, ...waiting }] : [];
    })
    .sort((a, b) => b.lastAt - a.lastAt)
    .slice(0, 3);
  return (
    <div className="bot-roster">
      {requests.length > 0 && (
        <section className="roster-requests" aria-label="Needs you">
          {requests.map(({ bot, session: s, questions, approvals, title }) =>
            tip(
              bot.key,
              waitingLine(bot.name, { questions, approvals }),
              <button
                className="roster-request"
                style={botStyle(bot.id)}
                onClick={() => onOpen(bot.id, s.sessionId, bot.runtime)}
              >
                <BotAvatar id={bot.id} />
                <span className="roster-request-copy">
                  <strong>
                    {waitingLine(bot.name, { questions, approvals })}
                  </strong>
                  <span>{title}</span>
                </span>
              </button>,
            ),
          )}
        </section>
      )}
      <ScrollArea
        className="bot-roster-scroll [&_[data-slot=scroll-area-scrollbar]]:hidden"
        viewportLabel="Bots"
      >
        <nav className="bot-roster-list" aria-label="Bots">
          {bots.map((b) => {
            const selected = b.id === botId && b.runtime === runtime;
            const status = presence(
              sessions(b.runtime, b.id),
              (s) => unread(b.runtime, b.id, s),
              needsSetup && selected,
              !b.reachable,
            );
            return tip(
              b.key,
              `${b.name} · ${status.label}`,
              <button
                data-bot-nav
                className="bot-roster-item"
                style={botStyle(b.id)}
                aria-current={selected ? "page" : undefined}
                onClick={() => onSelect(b.id, b.runtime)}
                aria-label={`${b.name}, ${status.label}`}
              >
                <span className="roster-avatar">
                  <BotAvatar id={b.id} />
                  <span
                    className={`roster-presence ${status.state}`}
                    aria-hidden="true"
                  />
                </span>
                <span className="bot-roster-copy">
                  <span className="bot-roster-title">{b.name}</span>
                  <span className={`bot-roster-status ${status.state}`}>
                    {status.label}
                  </span>
                </span>
              </button>,
            );
          })}
          {missing && (
            <button className="sidebar-empty" onClick={onRetry}>
              Couldn’t load your bots. Retry
            </button>
          )}
          {!missing && !bots.length && (
            <p className="sidebar-empty">Loading your bots…</p>
          )}
          {tip(
            "add",
            "Add bot",
            <button
              className="bot-roster-item roster-add"
              aria-label="Add bot"
              onClick={onCreate}
            >
              <span className="roster-avatar roster-add-icon">
                <Plus size={15} />
              </span>
              <span className="bot-roster-copy">Add bot</span>
            </button>,
          )}
        </nav>
      </ScrollArea>
      {/* Settings for the selected bot. No brand or bot name here: a name
          beside the gear read as the bot it would open. */}
      <footer className="roster-footer">
        {tip(
          "settings",
          "Settings",
          <button
            className="bot-roster-item roster-settings"
            aria-label="Settings"
            onClick={onSettings}
          >
            <span className="roster-avatar" aria-hidden="true">
              <Settings size={17} />
            </span>
            <span className="bot-roster-copy">Settings</span>
            <span className="runtime-status" role="status">
              {!connected && (
                <>
                  <span className="status-dot offline" />
                  <span className="runtime-status-text">Reconnecting…</span>
                </>
              )}
            </span>
          </button>,
        )}
      </footer>
    </div>
  );
}
