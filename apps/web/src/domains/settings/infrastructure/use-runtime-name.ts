import type { InstallSettings } from "@raphie/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";

import { useBackend } from "../../../infrastructure/http/backend-context";

/**
 * What the runtime is called where its bots are listed. It is one of the
 * install's own settings, owned by no bot.
 */
export function useRuntimeName() {
  const { backend } = useBackend();
  const client = backend.queries;
  const query = useQuery(
    {
      queryKey: ["install-settings"],
      queryFn: () => backend.api<InstallSettings>("/api/install"),
      retry: false,
    },
    client,
  );
  const rename = useMutation(
    {
      mutationFn: (name: string) =>
        backend.api<InstallSettings>("/api/install", { name }),
      onSuccess: (settings) => {
        client.setQueryData(["install-settings"], settings);
        // What the runtime says about itself carries the name too.
        void client.invalidateQueries({ queryKey: ["install-runtime"] });
      },
    },
    client,
  );
  return { ...query, name: query.data?.name, rename };
}
