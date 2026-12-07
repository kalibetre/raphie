import type { OwnerProfile, SaveOwnerProfile } from "@raphie/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";

import { useBackend } from "../../../infrastructure/http/backend-context";

/** What the selected bot knows of the owner: each bot keeps its own. */
export function useOwner() {
  const { workspace } = useBackend();
  const client = workspace.queries;
  const query = useQuery(
    {
      queryKey: ["owner"],
      queryFn: () => workspace.api<OwnerProfile>("/api/owner"),
      retry: false,
    },
    client,
  );
  const save = useMutation(
    {
      mutationFn: (input: SaveOwnerProfile) =>
        workspace.api<OwnerProfile>("/api/owner", input, "PUT"),
      onSuccess: (owner) => client.setQueryData(["owner"], owner),
    },
    client,
  );
  return { ...query, save };
}
