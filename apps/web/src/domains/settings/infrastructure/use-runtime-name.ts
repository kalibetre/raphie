import { useMutation, useQuery } from "@tanstack/react-query";

import { useBackend } from "../../../infrastructure/http/backend-context";
import {
  installSettingsQuery,
  saveInstallSettings,
} from "./install-settings-query";

/**
 * What the runtime is called where its bots are listed. It is one of the
 * install's own settings, owned by no bot.
 */
export function useRuntimeName() {
  const { backend } = useBackend();
  const client = backend.queries;
  const query = useQuery(installSettingsQuery(backend), client);
  const rename = useMutation(
    { mutationFn: (name: string) => saveInstallSettings(backend, { name }) },
    client,
  );
  return { ...query, name: query.data?.name, rename };
}
