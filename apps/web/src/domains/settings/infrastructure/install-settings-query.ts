import type { InstallSettings, RuntimeInfo } from "@raphie/contracts";
import type { QueryClient } from "@tanstack/react-query";

import type { BackendWorkspace } from "../../../infrastructure/http/backend-workspace";

const path = "/api/install";

/**
 * The install's own settings, shared by every hook that shows one of them.
 * Whenever they arrive, what the runtime says about itself takes their
 * name, so the sidebar never shows an older one than Settings does.
 */
export function installSettingsQuery(backend: BackendWorkspace) {
  return {
    queryKey: ["install-settings"],
    queryFn: async () =>
      followName(backend.queries, await backend.api<InstallSettings>(path)),
    retry: false,
  } as const;
}

/** Saves a change to the install's settings, and keeps both caches in step. */
export async function saveInstallSettings(
  backend: BackendWorkspace,
  change: Partial<InstallSettings>,
) {
  const settings = followName(
    backend.queries,
    await backend.api<InstallSettings>(path, change),
  );
  backend.queries.setQueryData(["install-settings"], settings);
  return settings;
}

function followName(client: QueryClient, settings: InstallSettings) {
  client.setQueryData<RuntimeInfo>(["install-runtime"], (info) =>
    info ? { ...info, name: settings.name } : info,
  );
  return settings;
}
