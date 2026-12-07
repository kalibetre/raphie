import type { RuntimeInfo } from "@raphie/contracts";
import { useQuery } from "@tanstack/react-query";

import { useBackend } from "../../../infrastructure/http/backend-context";

/** What the selected bot's runtime says about itself. */
export function useRuntimeInfo() {
  const { workspace } = useBackend();
  return useQuery(
    {
      queryKey: ["runtime-info"],
      queryFn: () => workspace.api<RuntimeInfo>("/api/runtime"),
    },
    workspace.queries,
  );
}
