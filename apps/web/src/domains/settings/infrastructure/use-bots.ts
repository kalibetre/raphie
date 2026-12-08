import type {
  BotProfile,
  CreateBotProfile,
  PersonalityPreset,
  UpdateBotProfile,
} from "@raphie/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";

import { useBackend } from "../../../infrastructure/http/backend-context";
import type { BackendWorkspace } from "../../../infrastructure/http/backend-workspace";

/** Where one runtime's bot list is cached; `""` is this host's own. */
export const botsKey = (runtime: string) => ["bots", runtime] as const;

/**
 * One runtime's bot list, in the backend-wide cache so it survives bot
 * changes without a refetch.
 */
export const botsQuery = (backend: BackendWorkspace, runtime: string) => ({
  queryKey: botsKey(runtime),
  queryFn: () =>
    backend.paired(runtime).api<{ items: BotProfile[] }>("/api/bots"),
  retry: false,
  // A failed list stays failed until the next check: refetching it as a
  // view mounts would report it pending and unmount the workspace.
  retryOnMount: false,
  refetchInterval: 30000,
});

/** The bots of the runtime the selected bot runs on. */
export function useBots() {
  const { workspace, backend } = useBackend();
  const client = backend.queries;
  const key = botsKey(workspace.runtime);
  const query = useQuery(botsQuery(backend, workspace.runtime), client);
  const save = useMutation({
    mutationFn: (input: UpdateBotProfile) =>
      workspace.api<BotProfile>(`/api/bots/${workspace.botId}/profile`, input),
    onSuccess: (profile) => {
      client.setQueryData<{ items: BotProfile[] }>(key, (current) => ({
        items: current?.items.map((bot) =>
          bot.id === profile.id ? profile : bot,
        ) ?? [profile],
      }));
      void workspace.queries.invalidateQueries({
        queryKey: ["bot-history", profile.id],
      });
    },
  });
  const create = useMutation({
    mutationFn: (input: CreateBotProfile) =>
      workspace.api<BotProfile>("/api/bots", input),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["bots"] });
    },
  });
  const remove = useMutation({
    mutationFn: (profile: BotProfile) =>
      workspace.api<void>(
        `/api/bots/${encodeURIComponent(profile.id)}`,
        { name: profile.name, revision: profile.revision },
        "DELETE",
      ),
    onSuccess: (_, profile) => {
      workspace.clearBotDrafts();
      client.setQueryData<{ items: BotProfile[] }>(key, (current) => ({
        items: current?.items.filter((bot) => bot.id !== profile.id) ?? [],
      }));
      client.removeQueries({
        queryKey: ["bot-inbox", workspace.runtime, profile.id],
      });
    },
  });
  return { ...query, save, create, remove };
}

/** The built-in personalities a bot can start from; the same for every bot. */
export function usePersonalityPresets() {
  const { backend } = useBackend();
  return useQuery(
    {
      queryKey: ["personality-presets"],
      queryFn: () =>
        backend.api<{ items: PersonalityPreset[] }>("/api/bots/personalities"),
      retry: false,
      staleTime: Infinity,
    },
    backend.queries,
  );
}
