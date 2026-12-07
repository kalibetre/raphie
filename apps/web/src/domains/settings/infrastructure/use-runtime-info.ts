import type { RuntimeInfo } from "@raphie/contracts";
import { useQuery } from "@tanstack/react-query";

import { useBackend } from "../../../infrastructure/http/backend-context";

/**
 * What the runtime says about itself, the same for every bot it runs. It
 * changes only with a release, so it is asked for once.
 */
export function useRuntimeInfo() {
  const { backend } = useBackend();
  return useQuery(
    {
      queryKey: ["install-runtime"],
      queryFn: () => backend.api<RuntimeInfo>("/api/runtime"),
      staleTime: Infinity,
    },
    backend.queries,
  );
}
