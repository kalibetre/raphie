import { useBackend } from "../../../infrastructure/http/backend-context";
import { useBots } from "../infrastructure/use-bots";
import { BotForm } from "./bot-profile-form";
import { BotRuntime } from "./bot-runtime";
import { PersonalityHistory } from "./personality-history";
import { SettingsStatus } from "./settings-status";

type Mode = "profile" | "history";

export function BotSettings({ mode = "profile" }: { mode?: Mode }) {
  const { workspace, selectBot } = useBackend();
  const bots = useBots();
  const profile = bots.data?.items.find((b) => b.id === workspace.botId);
  const first = bots.data?.items[0];
  if (!profile)
    return (
      <SettingsStatus
        title="Bot"
        message={
          bots.error
            ? "Bot settings are unavailable."
            : bots.data
              ? "This bot no longer exists."
              : "Loading bot…"
        }
        onRetry={
          first
            ? () => void selectBot(first.id)
            : bots.error
              ? () => void bots.refetch()
              : undefined
        }
        action={first ? `Open ${first.name}` : "Retry"}
      />
    );
  if (mode === "history") return <PersonalityHistory profile={profile} />;
  return (
    <>
      <BotRuntime />
      <BotForm key={profile.id} profile={profile} />
    </>
  );
}
