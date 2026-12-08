import type {
  PairedRuntimeView,
  RuntimePairingPoll,
  RuntimePairingStart,
} from "@raphie/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";

import { useBackend } from "../../../infrastructure/http/backend-context";

const PAIRED = ["paired-runtimes"] as const;

/**
 * The other runtimes this web host is paired with. The host keeps their
 * tokens; the browser only lists them, pairs and forgets.
 */
export function usePairedRuntimes() {
  const { backend } = useBackend();
  const client = backend.queries;
  const list = useQuery(
    {
      queryKey: PAIRED,
      queryFn: () =>
        backend.api<{ items: PairedRuntimeView[] }>("/api/web/paired-runtimes"),
      select: (data) => data.items,
    },
    client,
  );
  const forget = useMutation(
    {
      mutationFn: (id: string) =>
        backend.api<null>(
          `/api/web/paired-runtimes/${encodeURIComponent(id)}`,
          {},
          "DELETE",
        ),
      onSuccess: (_, id) =>
        client.setQueryData<{ items: PairedRuntimeView[] }>(
          PAIRED,
          (data) =>
            data && {
              items: data.items.filter((runtime) => runtime.id !== id),
            },
        ),
    },
    client,
  );
  return {
    ...list,
    forget,
    start: (address: string) =>
      backend.api<RuntimePairingStart>("/api/web/paired-runtimes/pairings", {
        address,
      }),
    poll: (pairing: string) =>
      backend.api<RuntimePairingPoll>(
        `/api/web/paired-runtimes/pairings/${encodeURIComponent(pairing)}`,
        {},
      ),
    /**
     * A pairing finished: show the runtime at once, or reload the list when
     * it never loaded, so the others are not hidden behind this one.
     */
    paired: (runtime: PairedRuntimeView) => {
      if (!client.getQueryData(PAIRED)) {
        void client.invalidateQueries({ queryKey: PAIRED });
        return;
      }
      client.setQueryData<{ items: PairedRuntimeView[] }>(
        PAIRED,
        (data) =>
          data && {
            items: [
              ...data.items.filter(
                (item) =>
                  item.id !== runtime.id && item.address !== runtime.address,
              ),
              runtime,
            ],
          },
      );
    },
  };
}
