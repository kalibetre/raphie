import type { Page } from "@raphie/contracts";
import { useQuery } from "@tanstack/react-query";

import type { ActivityEvent } from "../../../infrastructure/http/api-client";
import { useBackend } from "../../../infrastructure/http/backend-context";

/**
 * The selected bot's recent activity across all of its conversations, or
 * with `run`, that run's events however old.
 */
export function useBotActivity(run?: string) {
  const { workspace } = useBackend();
  return useQuery({
    queryKey: ["bot-activity", run ?? null],
    queryFn: () =>
      workspace.api<Page<ActivityEvent>>(
        `/api/inspection/activity?limit=100${run ? `&run=${encodeURIComponent(run)}` : ""}`,
      ),
    refetchInterval: 5000,
  });
}
