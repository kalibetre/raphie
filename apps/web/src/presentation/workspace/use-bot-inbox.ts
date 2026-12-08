import type { Page, SessionSummary } from "@raphie/contracts";
import { useQueries } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  mergeReplyLedgers,
  parseReplyLedger,
  readReplies,
  unreadReplies,
} from "../../domains/conversations/application/reply-ledger";
import { useBots } from "../../domains/settings/infrastructure/use-bots";
import { useTeam } from "../../domains/settings/infrastructure/use-runtime-roster";
import { useBackend } from "../../infrastructure/http/backend-context";
import {
  readLocal,
  writeLocal,
} from "../../infrastructure/preferences/storage";

/**
 * A bot across the owner's runtimes: its id alone on this host's own, and
 * qualified by its runtime on a paired one, where the same id may recur.
 */
export const teamKey = (runtime: string, botId: string) =>
  runtime ? `${runtime}/${botId}` : botId;

const inboxKey = (runtime: string, botId: string) =>
  ["bot-inbox", runtime, botId] as const;

/**
 * Every bot's sessions, for the sidebar's badges and requests. The current
 * bot's come from its existing stream; other bots poll without holding
 * browser connections.
 */
export function useBotInbox(currentSessions?: SessionSummary[]) {
  const { workspace, backend } = useBackend();
  const bots = useBots();
  const { team, retry } = useTeam();
  const here = workspace.runtime;
  // A new team array each render; its members change far less often.
  const signature = JSON.stringify(
    team.flatMap((roster) =>
      roster.reachable
        ? roster.bots.map((bot) => [roster.runtime, bot.id])
        : [],
    ),
  );
  const members = useMemo(
    () =>
      (JSON.parse(signature) as [string, string][]).map(([runtime, id]) => ({
        runtime,
        id,
      })),
    [signature],
  );
  const key = `raphie:read-replies:${encodeURIComponent(backend.home)}`;
  const [ledger, setLedger] = useState(() => parseReplyLedger(readLocal(key)));
  // Backend-wide cache: badges survive bot changes. The current bot is fed
  // from its live stream below instead of being polled.
  const summaries = useQueries(
    {
      queries: members.map(({ runtime, id }) => ({
        queryKey: inboxKey(runtime, id),
        queryFn: () =>
          backend
            .paired(runtime)
            .api<Page<SessionSummary>>(`/api/bots/${id}/sessions?limit=100`),
        enabled: !(runtime === here && id === workspace.botId),
        refetchInterval: 15000,
      })),
    },
    backend.queries,
  );
  useEffect(() => {
    if (!currentSessions) return;
    const inbox = inboxKey(here, workspace.botId);
    const page = backend.queries.getQueryData<Page<SessionSummary>>(inbox);
    // The list is rebuilt on every render, and writing even an equal copy
    // notifies every observer, which renders it again.
    if (page && JSON.stringify(page.items) === JSON.stringify(currentSessions))
      return;
    backend.queries.setQueryData<Page<SessionSummary>>(inbox, {
      items: currentSessions,
      next: page?.next ?? null,
    });
  }, [backend, here, workspace.botId, currentSessions]);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== key) return;
      setLedger((current) => {
        const stored = readLocal(key);
        const next = mergeReplyLedgers(
          current,
          parseReplyLedger(stored),
          parseReplyLedger(event.newValue),
        );
        const serialized = JSON.stringify(next);
        if (stored !== serialized) writeLocal(key, serialized);
        return serialized === JSON.stringify(current) ? current : next;
      });
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);
  // The highest count already sent per bot and session, so each read is
  // reported to the runtime once.
  const reported = useRef(new Map<string, number>());
  /** Marks a session of a bot on the selected bot's runtime as read. */
  const markRead = useCallback(
    (botId: string, sessionId: string, count: number) => {
      const member = teamKey(here, botId);
      const shared =
        backend.queries
          .getQueryData<Page<SessionSummary>>(inboxKey(here, botId))
          ?.items.find((s) => s.sessionId === sessionId)?.readReplyCount ?? 0;
      const sent = reported.current.get(`${member}:${sessionId}`) ?? 0;
      if (count > Math.max(shared, sent)) {
        reported.current.set(`${member}:${sessionId}`, count);
        // Shared with the other clients; the local cursor below already
        // holds it if the runtime cannot be reached.
        void backend
          .paired(here)
          .api(
            `/api/bots/${encodeURIComponent(botId)}/sessions/${encodeURIComponent(sessionId)}/read`,
            { replyCount: count },
          )
          .catch(() => reported.current.delete(`${member}:${sessionId}`));
      }
      setLedger((current) => {
        const next = mergeReplyLedgers(
          readReplies(current, member, sessionId, count),
          parseReplyLedger(readLocal(key)),
        );
        if (JSON.stringify(next) === JSON.stringify(current)) return current;
        writeLocal(key, JSON.stringify(next));
        return next;
      });
    },
    [key, backend, here],
  );
  /** Every bot's sessions, by `teamKey`. */
  const byMember = new Map(
    members.map(({ runtime, id }, i) => [
      teamKey(runtime, id),
      runtime === here && id === workspace.botId
        ? (currentSessions ?? summaries[i]?.data?.items ?? [])
        : (summaries[i]?.data?.items ?? []),
    ]),
  );
  /** The sessions of the selected bot's runtime's bots, by bot id. */
  const byBot = new Map(
    (bots.data?.items ?? []).map((bot) => [
      bot.id,
      byMember.get(teamKey(here, bot.id)) ?? [],
    ]),
  );
  return {
    bots,
    team,
    retryTeam: retry,
    byBot,
    byMember,
    markRead,
    unread: (runtime: string, botId: string, session: SessionSummary) =>
      unreadReplies(ledger, teamKey(runtime, botId), session),
  };
}
