import { useEffect, useMemo } from "react";

import { useBackend } from "../../../infrastructure/http/backend-context";
import {
  readLocal,
  writeLocal,
} from "../../../infrastructure/preferences/storage";
import {
  parseRosterCopy,
  rosterCopy,
  runtimeRoster,
} from "../application/runtime-roster";
import { useBots } from "./use-bots";
import { useRuntimeInfo } from "./use-runtime-info";

const copyKey = (url: string) =>
  `raphie:runtime-roster:${encodeURIComponent(url)}`;

/** This browser's copy of the bots the runtime at `url` last listed. */
export function keptRoster(url: string) {
  return parseRosterCopy(readLocal(copyKey(url)));
}

/**
 * The runtime's bots for the sidebar. Every list the runtime gives is kept
 * in this browser, so while the runtime cannot be reached its bots still
 * show, offline.
 */
export function useRuntimeRoster() {
  const { backend } = useBackend();
  const bots = useBots();
  const info = useRuntimeInfo();
  const key = copyKey(backend.url);
  // Read once per runtime address; later copies are only written.
  const copy = useMemo(() => parseRosterCopy(readLocal(key)), [key]);
  const live = bots.data?.items;
  const runtimeId = info.data?.identity?.id;
  const name = info.data?.name;
  useEffect(() => {
    if (!live || bots.isError) return;
    const serialized = JSON.stringify(rosterCopy(live, { runtimeId, name }));
    if (readLocal(key) !== serialized) writeLocal(key, serialized);
  }, [key, live, bots.isError, runtimeId, name]);
  const roster = useMemo(
    () =>
      runtimeRoster(
        { bots: live, failed: bots.isError, runtimeId, name },
        copy,
      ),
    [live, bots.isError, runtimeId, name, copy],
  );
  return { roster, retry: () => void bots.refetch() };
}
