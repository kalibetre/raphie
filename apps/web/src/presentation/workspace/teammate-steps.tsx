import type { CreateBotProfile, PersonalityPreset } from "@raphie/contracts";
import { Server, X } from "lucide-react";
import type { ReactNode } from "react";

import {
  botColors,
  botPalette,
} from "../../domains/settings/application/bot-tone";
import { BotAvatar } from "../../domains/settings/presentation/bot-avatar";
import { Input } from "../../shared/ui/input";

/** A teammate as the owner shapes it, first or new. */
export type TeammateDraft = {
  name: string;
  description: string;
  color: string;
  personality: string;
  /** The bot whose owner profile a new one starts with; "" for none. */
  ownerFrom?: string;
};

/**
 * A teammate about to be added: a colour no teammate wears yet, and knowing
 * what the first bot knows of the owner; none to copy without another bot.
 */
export function newTeammate(
  bots: readonly { id: string; color?: string | null }[],
  personality: string,
): TeammateDraft {
  return {
    name: "",
    description: "",
    color:
      botColors([...bots, { id: "new-bot" }]).get("new-bot") ??
      botPalette[1].color,
    personality,
    ownerFrom: bots[0]?.id ?? "",
  };
}

/** What adding `draft` asks the runtime for. */
export function createRequest(draft: TeammateDraft): CreateBotProfile {
  return {
    name: draft.name.trim(),
    description: draft.description.trim(),
    personality: draft.personality.trim(),
    color: draft.color,
    ...(draft.ownerFrom ? { ownerFrom: draft.ownerFrom } : {}),
  };
}

/**
 * Meeting a teammate: a name, what it will handle and a colour. Onboarding
 * and "Add bot" ask the same, so they share this step.
 */
export function MeetStep({
  botId,
  draft,
  heading,
  lede,
  onChange,
  onNext,
  place,
  actions,
}: {
  botId: string;
  draft: TeammateDraft;
  heading: string;
  lede: string;
  onChange: (change: Partial<TeammateDraft>) => void;
  onNext: () => void;
  /** Which runtime they run on, when there is a choice. */
  place?: ReactNode;
  /** Back or Cancel, and Next. */
  actions: ReactNode;
}) {
  return (
    <form
      className="onboarding-card"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.name.trim()) onNext();
      }}
    >
      <div className="onboarding-avatar">
        <BotAvatar id={botId} color={draft.color} />
      </div>
      <h1>{heading}</h1>
      <p>{lede}</p>
      <label className="onboarding-field">
        <span>Name</span>
        <Input
          value={draft.name}
          maxLength={60}
          placeholder="Researcher"
          autoFocus
          onChange={(event) => onChange({ name: event.target.value })}
        />
      </label>
      <label className="onboarding-field">
        <span>What will they handle?</span>
        <Input
          value={draft.description}
          maxLength={200}
          placeholder="Reads up on things and writes them down"
          onChange={(event) => onChange({ description: event.target.value })}
        />
        <small>
          Your other teammates read this to know when to hand work over.
        </small>
      </label>
      <div className="onboarding-colors" role="radiogroup" aria-label="Colour">
        {botPalette.map((tone) => (
          <button
            key={tone.color}
            type="button"
            role="radio"
            aria-checked={draft.color === tone.color}
            aria-label={tone.name}
            title={tone.name}
            style={{ background: tone.color }}
            onClick={() => onChange({ color: tone.color })}
          />
        ))}
      </div>
      {place}
      {actions}
    </form>
  );
}

/** How a teammate works: a built-in personality to start from. */
export function WorkStep({
  botId,
  draft,
  presets,
  knows,
  onChange,
  error,
  actions,
}: {
  botId: string;
  draft: TeammateDraft;
  presets: readonly PersonalityPreset[] | undefined;
  /** Bots a new one can start knowing the owner from; none when editing. */
  knows?: readonly { id: string; name: string; color?: string | null }[];
  onChange: (change: Partial<TeammateDraft>) => void;
  error?: string;
  /** Back, and the step that finishes. */
  actions: ReactNode;
}) {
  return (
    <div className="onboarding-card">
      <div className="onboarding-avatar">
        <BotAvatar id={botId} color={draft.color} />
      </div>
      <h1>How should {draft.name.trim()} work?</h1>
      <p>
        Pick a starting personality. You can put it in your own words later in
        Settings.
      </p>
      {presets?.length ? (
        <div
          className="onboarding-presets"
          role="radiogroup"
          aria-label="Personality"
        >
          {presets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              role="radio"
              className="onboarding-preset"
              aria-checked={preset.personality === draft.personality.trim()}
              onClick={() => onChange({ personality: preset.personality })}
            >
              <strong>{preset.name}</strong>
              <span>{preset.summary}</span>
            </button>
          ))}
        </div>
      ) : null}
      {knows?.length ? (
        <div className="onboarding-field">
          <span id="onboarding-owner-from">
            Start with what another bot knows about you
          </span>
          <div
            className="onboarding-knows"
            role="radiogroup"
            aria-labelledby="onboarding-owner-from"
          >
            <button
              type="button"
              role="radio"
              className="onboarding-knows-item"
              aria-checked={!draft.ownerFrom}
              onClick={() => onChange({ ownerFrom: "" })}
            >
              <span className="onboarding-knows-nothing" aria-hidden="true">
                <X />
              </span>
              <span className="onboarding-knows-name">Nothing</span>
            </button>
            {knows.map((bot) => (
              <button
                key={bot.id}
                type="button"
                role="radio"
                className="onboarding-knows-item"
                aria-checked={draft.ownerFrom === bot.id}
                onClick={() => onChange({ ownerFrom: bot.id })}
              >
                <BotAvatar id={bot.id} color={bot.color ?? undefined} />
                <span className="onboarding-knows-name">{bot.name}</span>
              </button>
            ))}
          </div>
          <small>
            Your name, time zone and a few lines about you, copied once. Each
            bot keeps its own from then on.
          </small>
        </div>
      ) : null}
      {error && (
        <p className="onboarding-error" role="alert">
          {error}
        </p>
      )}
      {actions}
    </div>
  );
}

/**
 * Where a new teammate runs, chosen from the runtimes this one is paired
 * with: a segmented control for a few, pills once there are more.
 */
export function RunsOn({
  choices,
  value,
  onChange,
}: {
  choices: readonly { runtime: string; name: string }[];
  value: string;
  onChange: (runtime: string) => void;
}) {
  return (
    <div className="onboarding-field">
      <span id="onboarding-runs-on">Runs on</span>
      <div
        className="onboarding-runs-on"
        data-many={choices.length > 3 || undefined}
        role="radiogroup"
        aria-labelledby="onboarding-runs-on"
      >
        {choices.map((choice) => (
          <button
            key={choice.runtime}
            type="button"
            role="radio"
            className="onboarding-runs-on-item"
            aria-checked={choice.runtime === value}
            title={choice.name}
            onClick={() => onChange(choice.runtime)}
          >
            <Server aria-hidden="true" />
            <span className="onboarding-runs-on-name">{choice.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * The personality to start from: the draft's own when it is a built-in
 * one, else the first built-in, else the draft unchanged.
 */
export function startingPersonality(
  personality: string,
  presets: readonly PersonalityPreset[] | undefined,
) {
  const current = personality.trim();
  if (!presets?.length || presets.some((p) => p.personality === current))
    return personality;
  return presets[0].personality;
}
