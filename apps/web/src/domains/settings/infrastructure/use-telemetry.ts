import type { InstallSettings } from "@raphie/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";

import { useBackend } from "../../../infrastructure/http/backend-context";

/** Trace collection is one switch for the whole install, owned by no bot. */
const path = "/api/install";

export function useTelemetry() {
  const { backend } = useBackend();
  // Install-wide, so it survives bot changes.
  const client = backend.queries;
  const query = useQuery(
    {
      queryKey: ["install-settings"],
      queryFn: () => backend.api<InstallSettings>(path),
      retry: false,
    },
    client,
  );
  const update = useMutation(
    {
      mutationFn: (telemetryEnabled: boolean) =>
        backend.api<InstallSettings>(path, { telemetryEnabled }),
      onSuccess: (settings) => {
        client.setQueryData(["install-settings"], settings);
      },
    },
    client,
  );
  return { ...query, update };
}
