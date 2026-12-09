import type { RuntimeInfo } from "@raphie/contracts";
import { shownVersion, versionGap } from "@raphie/contracts/versions";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw, TriangleAlert, X } from "lucide-react";
import { useState } from "react";

import { useBackend } from "../../../infrastructure/http/backend-context";
import { Button } from "../../../shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../../../shared/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../../shared/ui/popover";
import { useRuntimeInfo } from "../infrastructure/use-runtime-info";

/** This page's own release, stamped at build time; tests have none. */
function clientVersion() {
  return typeof __RAPHIE_VERSION__ === "string"
    ? __RAPHIE_VERSION__
    : "development";
}

/** How this host's own runtime stands to this page, with what to call it. */
function useHomeGap() {
  const info = useRuntimeInfo().data;
  const runtime = info?.version;
  return {
    gap: versionGap(clientVersion(), runtime),
    name: info?.name ?? "Your runtime",
    runtime: runtime ?? "",
  };
}

/**
 * Stops the page when its runtime is a newer release than it: it no longer
 * speaks the runtime's API, and reloading fetches the page that does.
 */
export function RuntimeNewerGate() {
  const { gap, name, runtime } = useHomeGap();
  if (gap !== "runtime-newer") return null;
  return (
    <Dialog open disablePointerDismissal>
      <DialogContent
        showCloseButton={false}
        className="version-gate sm:max-w-md"
      >
        <span className="version-gate-icon" aria-hidden>
          <RefreshCw size={18} />
        </span>
        <DialogTitle>Raphie was updated</DialogTitle>
        <DialogDescription>
          {name} now runs Raphie {shownVersion(runtime)}, and this page is{" "}
          {shownVersion(clientVersion())}. To keep using Raphie, reload to get
          the new version.
        </DialogDescription>
        <Button
          className="justify-self-start"
          onClick={() => window.location.reload()}
        >
          Reload
        </Button>
        <p className="version-gate-hint">
          Still here after a reload? Restart Raphie on {name}, so its web host
          serves the new version too.
        </p>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A warning in the header when this host's own runtime is an older release
 * than the page. On a phone's bot list, which has no header, `band` gives
 * it a row of its own.
 */
export function RuntimeOlderPill({ band = false }: { band?: boolean }) {
  const { gap, name, runtime } = useHomeGap();
  if (gap !== "runtime-older") return null;
  const pill = (
    <Popover>
      <PopoverTrigger
        className="runtime-version-pill"
        aria-label={`${name} needs an update`}
      >
        <TriangleAlert size={13} aria-hidden />
        <span>Update runtime</span>
      </PopoverTrigger>
      <PopoverContent
        className="runtime-version-popover rounded-xl p-3"
        align="end"
        sideOffset={6}
        collisionPadding={8}
      >
        <strong>{name} needs an update</strong>
        <p>
          It runs Raphie {shownVersion(runtime)}, older than this page (
          {shownVersion(clientVersion())}). Newer features can fail until it is
          updated.
        </p>
        <p>On {name}, run:</p>
        <code>raphie update</code>
        <p className="runtime-version-popover-hint">
          A system service updates with <code>sudo raphie update</code>.
        </p>
      </PopoverContent>
    </Popover>
  );
  return band ? <div className="runtime-version-band">{pill}</div> : pill;
}

/**
 * How the selected bot's paired runtime stands to this page; no gap for a
 * bot on this host's own runtime.
 */
export function usePairedRuntimeGap() {
  const { backend, workspace } = useBackend();
  const runtime = workspace.runtime;
  const info = useQuery(
    {
      queryKey: ["paired-runtime-info", runtime],
      queryFn: () => backend.paired(runtime).api<RuntimeInfo>("/api/runtime"),
      enabled: Boolean(runtime),
      staleTime: 10_000,
      refetchInterval: 60_000,
    },
    backend.queries,
  ).data;
  const version = info?.version;
  return {
    runtime,
    version,
    name: info?.name ?? "Its runtime",
    gap: runtime ? versionGap(clientVersion(), version) : undefined,
  };
}

/**
 * Above the composer, when the bot runs on a paired runtime of another
 * release than this page. An older one may not do everything the page
 * asks, and the owner can close the warning. A newer one may not
 * understand the page at all, so the composer is off until Raphie here is
 * updated, and this says why.
 */
export function PairedRuntimeVersionAlert({ botName }: { botName?: string }) {
  const { runtime, version, name, gap } = usePairedRuntimeGap();
  const [dismissed, setDismissed] = useState<string>();
  if (!gap || !version || dismissed === `${runtime}:${version}`) return null;
  const bot = botName ?? "this bot";
  const client = shownVersion(clientVersion());
  return (
    <div className="runtime-version-alert" role="alert">
      <TriangleAlert size={15} aria-hidden />
      <p>
        <strong>{name}</strong> runs Raphie {shownVersion(version)},{" "}
        {gap === "runtime-older"
          ? `older than this page (${client}). Some things may not work with ${bot} until ${name} is updated.`
          : `newer than this page (${client}). Update Raphie here to message ${bot} again.`}
      </p>
      {gap === "runtime-older" && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss"
          title="Dismiss"
          onClick={() => setDismissed(`${runtime}:${version}`)}
        >
          <X size={14} />
        </Button>
      )}
    </div>
  );
}
