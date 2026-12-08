import type { BotProfile } from "@raphie/contracts";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";

import { keptRoster } from "../../domains/settings/infrastructure/use-runtime-roster";
import { BotTonesProvider } from "../../domains/settings/presentation/bot-tones";
import { BackendContext } from "../../infrastructure/http/backend-context";
import { BackendWorkspace } from "../../infrastructure/http/backend-workspace";
import { Button } from "../../shared/ui/button";
import { TeammateFlow } from "./onboarding";
import { WelcomedContext } from "./onboarding-gate";

/**
 * Opens the bot the address names, or the first bot when it names none or
 * one that no longer exists. With no bots at all, as after the last one is
 * deleted, onboarding creates one.
 */
export function BotBoundary({
  workspace: backend,
  children,
}: {
  workspace: BackendWorkspace;
  children: ReactNode;
}) {
  const search = useSearch({ strict: false });
  const navigate = useNavigate();
  const [welcomed, setWelcomed] = useState(false);
  // The same backend-wide list the settings and sidebar read.
  const bots = useQuery(
    {
      queryKey: ["bots"],
      queryFn: () => backend.api<{ items: BotProfile[] }>("/api/bots"),
      retry: false,
      // A failed list stays failed until the next check: refetching it as a
      // view mounts would report it pending and unmount the workspace.
      retryOnMount: false,
      refetchInterval: 30000,
    },
    backend.queries,
  );
  // While the runtime does not answer, the bots it last listed stand in, so
  // the workspace opens with them offline instead of a dead end.
  const items =
    bots.data?.items ??
    (bots.isError ? keptRoster(backend.url)?.bots : undefined);
  const botId = items?.some((bot) => bot.id === search.bot)
    ? search.bot
    : items?.[0]?.id;
  if (bots.data?.items.length === 0)
    return (
      <BackendContext.Provider
        value={{
          workspace: backend,
          backend,
          selectBot: async (id) => {
            await navigate({ to: "/", search: { bot: id } });
          },
        }}
      >
        <QueryClientProvider client={backend.queries}>
          <BotTonesProvider bots={[]}>
            <TeammateFlow
              mode={{ kind: "start" }}
              onProviders={() => {}}
              onCreated={(id) => {
                setWelcomed(true);
                void navigate({ to: "/", search: { bot: id } });
              }}
            />
          </BotTonesProvider>
        </QueryClientProvider>
      </BackendContext.Provider>
    );
  if (!botId)
    return (
      <div role="status" className="loading-state">
        <p>
          {bots.isError
            ? "Could not load your bots."
            : "Connecting to your workspace…"}
        </p>
        {bots.isError && (
          <Button onClick={() => void bots.refetch()}>Try again</Button>
        )}
      </div>
    );
  return (
    <WelcomedContext.Provider value={welcomed}>
      <BotScope backend={backend} botId={botId}>
        {children}
      </BotScope>
    </WelcomedContext.Provider>
  );
}

/** Bot changes remount every query, observer, composer and configuration form. */
function BotScope({
  backend,
  botId,
  children,
}: {
  backend: BackendWorkspace;
  botId: string;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  // Derived during render (React's pattern for state from props), so a bot
  // change never renders an empty frame; the old scope is disposed after.
  const [scope, setScope] = useState(() => ({
    backend,
    workspace: new BackendWorkspace(backend.url, botId),
  }));
  let current = scope;
  if (scope.backend !== backend || scope.workspace.botId !== botId) {
    current = { backend, workspace: new BackendWorkspace(backend.url, botId) };
    setScope(current);
  }

  const workspace = current.workspace;
  useEffect(() => hold(workspace), [workspace]);
  const selectBot = async (id: string) => {
    await workspace.api(`/api/bots/${encodeURIComponent(id)}/profile`);
    workspace.assertActive();
    await navigate({
      to: "/",
      search: { bot: id },
    });
  };
  return (
    <BackendContext.Provider value={{ workspace, backend, selectBot }}>
      <QueryClientProvider
        key={`${backend.url}:${botId}`}
        client={workspace.queries}
      >
        {children}
      </QueryClientProvider>
    </BackendContext.Provider>
  );
}

// StrictMode runs effect cleanups and re-runs them on mount. Dispose a scope
// on the next microtask only if nothing re-attached it: an actual bot change
// still retires the old scope before any network response can be handled.
const holders = new WeakMap<BackendWorkspace, number>();

function hold(workspace: BackendWorkspace) {
  holders.set(workspace, (holders.get(workspace) ?? 0) + 1);
  return () => {
    holders.set(workspace, holders.get(workspace)! - 1);
    queueMicrotask(() => {
      if (!holders.get(workspace)) workspace.dispose();
    });
  };
}
