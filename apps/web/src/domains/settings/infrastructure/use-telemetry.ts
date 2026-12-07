import { useMutation, useQuery } from "@tanstack/react-query";

import { useBackend } from "../../../infrastructure/http/backend-context";
import {
  installSettingsQuery,
  saveInstallSettings,
} from "./install-settings-query";

/** Trace collection is one switch for the whole install, owned by no bot. */
export function useTelemetry() {
  const { backend } = useBackend();
  // Install-wide, so it survives bot changes.
  const client = backend.queries;
  const query = useQuery(installSettingsQuery(backend), client);
  const update = useMutation(
    {
      mutationFn: (telemetryEnabled: boolean) =>
        saveInstallSettings(backend, { telemetryEnabled }),
    },
    client,
  );
  return { ...query, update };
}
