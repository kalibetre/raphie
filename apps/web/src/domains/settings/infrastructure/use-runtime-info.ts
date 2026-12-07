import type { RuntimeInfo } from "@raphie/contracts";
import { useQuery } from "@tanstack/react-query";

import { useBackend } from "../../../infrastructure/http/backend-context";

/**
 * What the runtime says about itself, the same for every bot it runs. Its
 * name can change from any client, so it is asked again now and then, as
 * the desktop app's check does.
 */
export function useRuntimeInfo() {
  const { backend } = useBackend();
  return useQuery(
    {
      queryKey: ["install-runtime"],
      queryFn: () => backend.api<RuntimeInfo>("/api/runtime"),
      staleTime: 10_000,
      refetchInterval: 30_000,
    },
    backend.queries,
  );
}
