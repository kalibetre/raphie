import type { BotProfile } from "@raphie/contracts";
import { useMutation } from "@tanstack/react-query";
import { ArrowLeft, X } from "lucide-react";
import { useState } from "react";

import { botPalette } from "../../domains/settings/application/bot-tone";
import { runtimePlace } from "../../domains/settings/application/team-presence";
import {
  botsKey,
  useBots,
  usePersonalityPresets,
} from "../../domains/settings/infrastructure/use-bots";
import { useRuntimeInfo } from "../../domains/settings/infrastructure/use-runtime-info";
import {
  type TeamRoster,
  useTeam,
} from "../../domains/settings/infrastructure/use-runtime-roster";
import { BotSetup } from "../../domains/settings/presentation/bot-setup";
import { useBackend } from "../../infrastructure/http/backend-context";
import brandMark from "../../shared/favicon.svg?inline";
import { Button } from "../../shared/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../shared/ui/select";
import {
  createRequest,
  MeetStep,
  newTeammate,
  startingPersonality,
  type TeammateDraft,
  WorkStep,
} from "./teammate-steps";

type Step = "welcome" | "meet" | "work" | "provider";

/** A runtime's name to choose it by, or its kind when it has not said. */
const placeName = (team: TeamRoster[], runtime: string) =>
  team.find((roster) => roster.runtime === runtime)?.name ??
  (runtime ? "A paired runtime" : "This runtime");

/** Used when the runtime offers no built-in personalities. */
const starterPersonality =
  "Be thoughtful and candid. Explain uncertainty. Never claim an action succeeded without confirmation.";

/**
 * How a teammate joins, the first one or any later one, through the same
 * steps: meet them (name, what they handle, colour), choose how they work,
 * then give them a way to think. A fresh install says hello first.
 *
 * - `first`: a fresh install's one bot, edited in place.
 * - `start`: no bots at all, as after the last one is deleted; says hello,
 *   then creates the bot like `new`.
 * - `new`: a bot being added; finishing "how they work" creates it, and it
 *   then opens in `setup`.
 * - `setup`: a bot with no model and nothing said yet, on the last step;
 *   `welcomed` when it continues `start`.
 */
export type TeammateFlowMode =
  | { kind: "first"; bot: BotProfile }
  | { kind: "start" }
  | { kind: "new" }
  | { kind: "setup"; bot: BotProfile; welcomed?: boolean };

export function TeammateFlow({
  mode,
  onProviders,
  onClose,
  onCreated,
}: {
  mode: TeammateFlowMode;
  /** Opens the bot's provider settings, for a connection that needs care. */
  onProviders: () => void;
  /** Leaves the flow: skips setting the bot up, or cancels adding one. Not offered on `start`, which has nothing to go back to. */
  onClose?: () => void;
  /** The new bot, and the paired runtime it runs on (`""`: this host's own). */
  onCreated: (botId: string, runtime: string) => void;
}) {
  const bots = useBots();
  const { workspace, backend } = useBackend();
  const { team } = useTeam();
  // With several runtimes, a new teammate may run on any of them; it starts
  // on the open bot's.
  const [runsOn, setRunsOn] = useState(workspace.runtime);
  // A runtime copies what a bot knows only from its own bots.
  const placeBots =
    team.find((roster) => roster.runtime === runsOn)?.bots ??
    bots.data?.items ??
    [];
  const elsewhere = useMutation({
    mutationFn: (input: ReturnType<typeof createRequest>) =>
      backend.paired(runsOn).api<BotProfile>("/api/bots", input),
    onSuccess: () =>
      void backend.queries.invalidateQueries({ queryKey: botsKey(runsOn) }),
  });
  const presets = usePersonalityPresets().data?.items;
  const bot = "bot" in mode ? mode.bot : undefined;
  const botId = bot?.id ?? "new-bot";
  const welcomes =
    mode.kind === "first" ||
    mode.kind === "start" ||
    (mode.kind === "setup" && !!mode.welcomed);
  const steps: Step[] = welcomes
    ? ["welcome", "meet", "work", "provider"]
    : ["meet", "work", "provider"];
  const [step, setStep] = useState<Step>(
    mode.kind === "setup"
      ? "provider"
      : mode.kind === "new"
        ? "meet"
        : "welcome",
  );
  const [draft, setDraft] = useState<TeammateDraft>(() =>
    bot
      ? {
          name: bot.name,
          description: bot.description,
          color: bot.color ?? botPalette[0].color,
          personality: bot.personality,
        }
      : newTeammate(bots.data?.items ?? [], starterPersonality),
  );
  const change = (next: Partial<TeammateDraft>) =>
    setDraft((current) => ({ ...current, ...next }));
  const at = steps.indexOf(step);
  const pending =
    bots.save.isPending || bots.create.isPending || elsewhere.isPending;
  const error = (bots.save.error ?? bots.create.error ?? elsewhere.error)
    ?.message;

  /** Leaving "how they work": creates the new bot, or saves what changed. */
  async function finishWork() {
    const { ownerFrom: _, ...input } = createRequest(draft);
    if (!bot) {
      const created =
        runsOn === workspace.runtime
          ? await bots.create.mutateAsync(createRequest(draft))
          : await elsewhere.mutateAsync(createRequest(draft));
      onCreated(created.id, runsOn);
      return;
    }
    const changed =
      input.name !== bot.name ||
      input.description !== bot.description ||
      input.color !== (bot.color ?? botPalette[0].color) ||
      input.personality !== bot.personality.trim();
    if (changed)
      await bots.save.mutateAsync({ ...input, revision: bot.revision });
    setStep("provider");
  }

  return (
    <main className="onboarding">
      <ol
        className="onboarding-progress"
        aria-label={`Step ${at + 1} of ${steps.length}`}
      >
        {steps.map((s, i) => (
          <li key={s} data-done={i <= at || undefined} />
        ))}
      </ol>
      {onClose && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="onboarding-close"
          aria-label="Close"
          title="Close"
          onClick={onClose}
        >
          <X />
        </Button>
      )}
      <section className="onboarding-step">
        {step === "welcome" && <Welcome onNext={() => setStep("meet")} />}
        {step === "meet" && (
          <MeetStep
            botId={botId}
            draft={draft}
            heading="Meet your new teammate"
            lede="Give them a name, a colour and something to look after."
            onChange={change}
            place={
              mode.kind === "new" && team.length > 1 ? (
                <label className="onboarding-field">
                  <span>Runs on</span>
                  <Select
                    value={runsOn}
                    onValueChange={(value) => {
                      const next = value ?? "";
                      setRunsOn(next);
                      change({
                        ownerFrom:
                          team.find((roster) => roster.runtime === next)
                            ?.bots[0]?.id ?? "",
                      });
                    }}
                  >
                    <SelectTrigger aria-label="Runs on">
                      <SelectValue>{placeName(team, runsOn)}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {team.map((roster) => (
                        <SelectItem key={roster.runtime} value={roster.runtime}>
                          {placeName(team, roster.runtime)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
              ) : undefined
            }
            onNext={() => {
              change({
                personality: startingPersonality(draft.personality, presets),
              });
              setStep("work");
            }}
            actions={
              <div className="onboarding-actions">
                {welcomes ? (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setStep("welcome")}
                  >
                    <ArrowLeft />
                    Back
                  </Button>
                ) : (
                  <Button type="button" variant="ghost" onClick={onClose}>
                    Cancel
                  </Button>
                )}
                <Button type="submit" size="lg" disabled={!draft.name.trim()}>
                  Next
                </Button>
              </div>
            }
          />
        )}
        {step === "work" && (
          <WorkStep
            botId={botId}
            draft={draft}
            presets={presets}
            knows={bot ? undefined : placeBots}
            onChange={change}
            error={error}
            actions={
              <div className="onboarding-actions">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setStep("meet")}
                >
                  <ArrowLeft />
                  Back
                </Button>
                <Button
                  size="lg"
                  disabled={pending}
                  onClick={() => void finishWork()}
                >
                  {pending ? "Saving…" : "Next"}
                </Button>
              </div>
            }
          />
        )}
        {step === "provider" && bot && (
          <>
            <BotSetup
              botId={bot.id}
              name={bot.name}
              onProviders={onProviders}
            />
            <div className="onboarding-actions onboarding-actions-end">
              <Button variant="link" onClick={onClose}>
                Skip for now
              </Button>
            </div>
          </>
        )}
      </section>
    </main>
  );
}

/** The app greets the owner as raphie, before any bot appears. */
function Welcome({ onNext }: { onNext: () => void }) {
  const place = runtimePlace(location.href, useRuntimeInfo().data?.name);
  return (
    <div className="onboarding-card">
      <img className="onboarding-mark" src={brandMark} alt="" />
      <h1>Welcome to raphie</h1>
      <p>A small team of assistants that work for you, on your own machine.</p>
      <p className="onboarding-place">
        <span className="status-dot" aria-hidden="true" />
        Running on {place === "This computer" ? "this computer" : place}
      </p>
      <Button size="lg" onClick={onNext} autoFocus>
        Continue
      </Button>
    </div>
  );
}
