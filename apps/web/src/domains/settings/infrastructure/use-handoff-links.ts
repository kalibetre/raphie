import type { HandoffLink, HandoffLinks } from "@raphie/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";

import { useBackend } from "../../../infrastructure/http/backend-context";

const LINKS = ["handoff-links"] as const;

/**
 * This runtime's handoff links: the paired runtimes its bots may hand tasks
 * to, and the runtimes that may hand tasks to its bots. Turning a link on
 * goes through the web host, which keeps the token away from the browser.
 */
export function useHandoffLinks() {
  const { backend } = useBackend();
  const client = backend.queries;
  const query = useQuery(
    {
      queryKey: LINKS,
      queryFn: () => backend.api<HandoffLinks>("/api/runtime/handoff-links"),
      refetchInterval: 30_000,
    },
    client,
  );
  const refresh = () => client.invalidateQueries({ queryKey: LINKS });
  const link = useMutation(
    {
      mutationFn: ({
        runtime,
        on,
        unpaired,
      }: {
        runtime: string;
        on: boolean;
        /** A link to a runtime this host isn't paired with: dropped here. */
        unpaired?: string;
      }) =>
        unpaired && !on
          ? backend.api<null>(
              `/api/runtime/handoff-links/${encodeURIComponent(unpaired)}`,
              {},
              "DELETE",
            )
          : backend.api<HandoffLink | null>(
              `/api/web/paired-runtimes/${encodeURIComponent(runtime)}/handoff-link`,
              {},
              on ? "POST" : "DELETE",
            ),
      onSettled: refresh,
    },
    client,
  );
  const revoke = useMutation(
    {
      mutationFn: (grant: string) =>
        backend.api<null>(
          `/api/runtime/handoff-links/grants/${encodeURIComponent(grant)}`,
          {},
          "DELETE",
        ),
      onSettled: refresh,
    },
    client,
  );
  return { ...query, link, revoke };
}
