import { useQueries } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";

import { useBackend } from "../../../infrastructure/http/backend-context";
import {
  readLocal,
  writeLocal,
} from "../../../infrastructure/preferences/storage";
import {
  parseRosterCopy,
  rosterCopy,
  type RuntimeRoster,
  runtimeRoster,
} from "../application/runtime-roster";
import { botsQuery } from "./use-bots";
import { usePairedRuntimes } from "./use-paired-runtimes";
import { useRuntimeInfo } from "./use-runtime-info";

const copyKey = (home: string) =>
  `raphie:runtime-roster:${encodeURIComponent(home)}`;

/** This browser's copy of the bots the runtime at `home` last listed. */
export function keptRoster(home: string) {
  return parseRosterCopy(readLocal(copyKey(home)));
}

/** One runtime's bots for the sidebar, and which runtime that is. */
export type TeamRoster = RuntimeRoster & {
  /** The paired runtime's id; `""` for this host's own. */
  runtime: string;
};

/**
 * Every bot the owner can reach, runtime by runtime: this host's own, then
 * each paired runtime. Every list a runtime gives is kept in this browser,
 * so while one cannot be reached its bots still show, offline.
 */
export function useTeam() {
  const { backend } = useBackend();
  const paired = usePairedRuntimes();
  const info = useRuntimeInfo();
  const others = paired.data;
  const runtimes = useMemo(
    () => [
      {
        runtime: "",
        runtimeId: info.data?.identity?.id,
        name: info.data?.name,
      },
      ...(others ?? []).map((other) => ({
        runtime: other.id,
        runtimeId: other.id,
        name: other.name,
      })),
    ],
    [others, info.data?.identity?.id, info.data?.name],
  );
  const lists = useQueries(
    { queries: runtimes.map(({ runtime }) => botsQuery(backend, runtime)) },
    backend.queries,
  );
  const homes = runtimes.map(({ runtime }) => backend.paired(runtime).home);
  const homesKey = homes.join("\n");
  // Read once per set of runtimes; later copies are only written.
  const copies = useMemo(
    () =>
      homesKey
        .split("\n")
        .map((home) => parseRosterCopy(readLocal(copyKey(home)))),
    [homesKey],
  );
  const team: TeamRoster[] = runtimes.map((place, index) => {
    const list = lists[index];
    return {
      runtime: place.runtime,
      ...runtimeRoster(
        {
          bots: list?.data?.items,
          failed: list?.isError ?? false,
          runtimeId: place.runtimeId,
          name: place.name,
        },
        copies[index],
      ),
    };
  });
  const kept = runtimes.map((place, index) => {
    const list = lists[index];
    return list?.data && !list.isError
      ? JSON.stringify(
          rosterCopy(list.data.items, {
            runtimeId: place.runtimeId,
            name: place.name,
          }),
        )
      : undefined;
  });
  const keptKey = JSON.stringify(kept);
  useEffect(() => {
    const serialized: (string | undefined)[] = JSON.parse(keptKey);
    homesKey.split("\n").forEach((home, index) => {
      const copy = serialized[index];
      if (copy && readLocal(copyKey(home)) !== copy)
        writeLocal(copyKey(home), copy);
    });
  }, [homesKey, keptKey]);
  return {
    team,
    retry: () => {
      for (const list of lists) void list.refetch();
    },
  };
}
