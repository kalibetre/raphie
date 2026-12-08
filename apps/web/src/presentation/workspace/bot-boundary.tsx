import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";

import { botsQuery } from "../../domains/settings/infrastructure/use-bots";
import { keptRoster } from "../../domains/settings/infrastructure/use-runtime-roster";
import { BotTonesProvider } from "../../domains/settings/presentation/bot-tones";
import { BackendContext } from "../../infrastructure/http/backend-context";
import type { BackendWorkspace } from "../../infrastructure/http/backend-workspace";
import { Button } from "../../shared/ui/button";
import { TeammateFlow } from "./onboarding";
import { WelcomedContext } from "./onboarding-gate";

/**
 * Opens the bot the address names, on the runtime it names (this host's
 * own when it names none), or the first bot when it names none or one that
 * no longer exists. With no bots at all, as after the last one is deleted,
 * onboarding creates one.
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
  // The runtime the bot runs on: this host's own, or one paired with it.
  const home = backend.paired(search.runtime ?? "");
  // The same backend-wide list the settings and sidebar read.
  const bots = useQuery(
    botsQuery(backend, search.runtime ?? ""),
    backend.queries,
  );
  // While the runtime does not answer, the bots it last listed stand in, so
  // the workspace opens with them offline instead of a dead end.
  const items =
    bots.data?.items ??
    (bots.isError ? keptRoster(home.home)?.bots : undefined);
  const botId = items?.some((bot) => bot.id === search.bot)
    ? search.bot
    : items?.[0]?.id;
  // Its own runtime with no bots yet: onboarding. Another with none: back
  // to this host's own.
  const emptyElsewhere = bots.data?.items.length === 0 && home !== backend;
  useEffect(() => {
    if (emptyElsewhere) void navigate({ to: "/", search: {}, replace: true });
  }, [emptyElsewhere, navigate]);
  if (emptyElsewhere) return null;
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
      <BotScope backend={backend} home={home} botId={botId}>
        {children}
      </BotScope>
    </WelcomedContext.Provider>
  );
}

/** Bot changes remount every query, observer, composer and configuration form. */
function BotScope({
  backend,
  home,
  botId,
  children,
}: {
  backend: BackendWorkspace;
  /** The runtime the bot runs on, for its bots as a whole. */
  home: BackendWorkspace;
  botId: string;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  // Derived during render (React's pattern for state from props), so a bot
  // change never renders an empty frame; the old scope is disposed after.
  const [scope, setScope] = useState(() => ({
    home,
    workspace: home.scoped(botId),
  }));
  let current = scope;
  if (scope.home !== home || scope.workspace.botId !== botId) {
    current = { home, workspace: home.scoped(botId) };
    setScope(current);
  }

  const workspace = current.workspace;
  useEffect(() => hold(workspace), [workspace]);
  const selectBot = async (id: string, runtime = workspace.runtime) => {
    await backend
      .paired(runtime)
      .api(`/api/bots/${encodeURIComponent(id)}/profile`);
    workspace.assertActive();
    await navigate({
      to: "/",
      search: { bot: id, runtime: runtime || undefined },
    });
  };
  return (
    <BackendContext.Provider value={{ workspace, backend, selectBot }}>
      <QueryClientProvider
        key={`${workspace.home}:${botId}`}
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
