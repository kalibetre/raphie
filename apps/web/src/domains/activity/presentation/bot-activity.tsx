import { useBotActivity } from "../infrastructure/use-bot-activity";
import { Activity } from "./activity";

/**
 * Settings → Activity: every step this bot took, across conversations, or
 * one run's steps when a reply links here.
 */
export function BotActivity({
  run,
  step,
  onShowAll,
}: {
  run?: string;
  step?: string;
  onShowAll: () => void;
}) {
  const activity = useBotActivity(run);
  if (activity.isPending)
    return (
      <p className="activity-status" role="status">
        Loading activity…
      </p>
    );
  if (activity.error)
    return (
      <p className="activity-status" role="status">
        Couldn’t load activity. It will retry automatically.
      </p>
    );
  return (
    <Activity
      key={run ?? "all"}
      events={activity.data?.items ?? []}
      focus={run ? { run, step } : undefined}
      onShowAll={onShowAll}
    />
  );
}
