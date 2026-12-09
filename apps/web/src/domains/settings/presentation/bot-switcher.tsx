import type { SessionSummary } from "@raphie/contracts";
import { Check, ChevronDown, Settings, Users } from "lucide-react";
import { createContext, type ReactNode, useContext, useState } from "react";

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../../shared/ui/popover";
import {
  othersNeedingYou,
  type Presence,
  presence,
  waitingOnOwner,
  waitingReason,
} from "../application/team-presence";
import type { TeamRoster } from "../infrastructure/use-runtime-roster";
import { BotAvatar } from "./bot-avatar";
import { useBotStyle } from "./bot-tones";

export type BotSwitcherProps = {
  /** Each runtime's bots, and whether it answers. */
  team: TeamRoster[];
  /** The open bot, and the runtime it runs on. */
  runtime: string;
  botId: string;
  sessions: (runtime: string, botId: string) => SessionSummary[];
  unread: (runtime: string, botId: string, session: SessionSummary) => number;
  /** The open bot has no model yet; others are not known here. */
  needsSetup: boolean;
  onSelect: (id: string, runtime: string) => void;
  /** Opens one of a bot's sessions, such as one waiting for an approval. */
  onOpen: (botId: string, sessionId: string, runtime: string) => void;
  /** Every bot, with Settings and Add bot: a phone's home. */
  onAll: () => void;
  onBotSettings: () => void;
};

type Entry = {
  key: string;
  id: string;
  name: string;
  runtime: string;
  state: Presence;
  /** What it is doing, or what it waits on the owner for. */
  line: string;
  /** The waiting conversation to open in place of its chat. */
  waiting?: string;
};

const SwitcherContext = createContext<{
  entries: Entry[];
  current: string;
  others: Entry[];
  attention: boolean;
} | null>(null);

const keyOf = (runtime: string, id: string) => `${runtime}/${id}`;

/**
 * On a phone, the bar's way between bots: the open bot's name opens a list of
 * them all, and a pill beside the bell shows which others need the owner.
 * Its triggers are rendered by `children`, anywhere inside the bar.
 */
export function BotSwitcher({
  children,
  ...props
}: BotSwitcherProps & { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const botStyle = useBotStyle();
  const current = keyOf(props.runtime, props.botId);
  const entries: Entry[] = props.team.flatMap((roster) =>
    roster.bots.map((bot) => {
      const sessions = props.sessions(roster.runtime, bot.id);
      const key = keyOf(roster.runtime, bot.id);
      const status = presence(
        sessions,
        (s) => props.unread(roster.runtime, bot.id, s),
        props.needsSetup && key === current,
        !roster.reachable,
      );
      const waiting =
        status.state === "needs-you" ? waitingOnOwner(sessions) : undefined;
      const reason = waiting && waitingReason(waiting);
      return {
        key,
        id: bot.id,
        name: bot.name,
        runtime: roster.runtime,
        state: status.state,
        line: reason
          ? `${reason[0]?.toUpperCase()}${reason.slice(1)} · ${waiting.title}`
          : status.label,
        waiting: waiting?.session.sessionId,
      };
    }),
  );
  const { items: others, attention } = othersNeedingYou(entries, current);
  const waitingKeys = new Set(others.map((e) => e.key));
  const rest = entries.filter((e) => !waitingKeys.has(e.key));
  const choose = (entry: Entry) => {
    setOpen(false);
    if (entry.waiting) props.onOpen(entry.id, entry.waiting, entry.runtime);
    else if (entry.key !== current) props.onSelect(entry.id, entry.runtime);
  };
  const row = (entry: Entry) => {
    const selected = entry.key === current;
    return (
      <button
        key={entry.key}
        className="bot-switcher-item"
        style={botStyle(entry.id)}
        aria-current={selected ? "page" : undefined}
        onClick={() => choose(entry)}
      >
        <BotAvatar id={entry.id} />
        <span className="bot-switcher-copy">
          <strong>{entry.name}</strong>
          <span className={`bot-switcher-status ${entry.state}`}>
            {entry.line}
          </span>
        </span>
        {selected ? (
          <Check className="bot-switcher-check" size={16} aria-hidden="true" />
        ) : (
          (entry.state === "needs-you" || entry.state === "replied") && (
            <span
              className={`bot-switcher-dot ${entry.state}`}
              aria-hidden="true"
            />
          )
        )}
      </button>
    );
  };
  return (
    <SwitcherContext.Provider value={{ entries, current, others, attention }}>
      <Popover open={open} onOpenChange={setOpen}>
        {children}
        <PopoverContent
          className="bot-switcher rounded-xl p-1.5"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          aria-label="Switch bot"
        >
          {others.length > 0 && (
            <section aria-label="Needs you">
              <p className="bot-switcher-label">Needs you</p>
              {others.map(row)}
            </section>
          )}
          <section aria-label="Bots">
            {others.length > 0 && <p className="bot-switcher-label">Bots</p>}
            {rest.map(row)}
          </section>
          <footer className="bot-switcher-footer">
            <button
              onClick={() => {
                setOpen(false);
                props.onAll();
              }}
            >
              <Users size={14} aria-hidden="true" />
              All bots
            </button>
            <button
              onClick={() => {
                setOpen(false);
                props.onBotSettings();
              }}
            >
              <Settings size={14} aria-hidden="true" />
              Bot settings
            </button>
          </footer>
        </PopoverContent>
      </Popover>
    </SwitcherContext.Provider>
  );
}

/** The open bot's avatar and name, which open the list of bots. */
export function BotSwitcherTrigger() {
  const context = useContext(SwitcherContext);
  const bot = context?.entries.find((e) => e.key === context.current);
  if (!context || !bot) return null;
  return (
    <PopoverTrigger
      className="bot-switcher-trigger"
      aria-label={`${bot.name}. Switch bot`}
    >
      <BotAvatar id={bot.id} />
      <strong>{bot.name}</strong>
      <ChevronDown className="bot-switcher-chevron" size={14} />
    </PopoverTrigger>
  );
}

/**
 * Which other bots need the owner: their avatars and how many, amber when
 * one waits on an answer. Nothing when none do.
 */
export function NeedsYouPill() {
  const context = useContext(SwitcherContext);
  if (!context?.others.length) return null;
  const { others, attention } = context;
  const label =
    others.length === 1
      ? `${others[0]?.name} needs you`
      : `${others.length} bots need you`;
  return (
    <PopoverTrigger
      className={`needs-you-pill${attention ? " attention" : ""}`}
      aria-label={label}
      title={label}
    >
      <span className="needs-you-pill-faces" aria-hidden="true">
        {others.slice(0, 3).map((e) => (
          <BotAvatar key={e.key} id={e.id} />
        ))}
      </span>
      <span aria-hidden="true">{others.length}</span>
    </PopoverTrigger>
  );
}
