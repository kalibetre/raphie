import type { Context } from "@earendil-works/chord/context";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { toLlmContent } from "@earendil-works/pi-mcp";
import type { WorkItem, WorkLink } from "@raphie/contracts";

import type { McpClient } from "../../../infrastructure/mcp/client.ts";
import { Chats } from "../../conversations/infrastructure/pi-conversation-service.ts";
import {
  asksToMessage,
  BACKGROUND_MESSAGE_REFUSAL,
  type LinkedApp,
  linkedAppFor,
  type LinkedStatus,
  reportKey,
  settledBrief,
  UNASKED_MESSAGE_REFUSAL,
} from "../domain/linked-apps.ts";
import { clip, isOpen, LIMITS } from "../domain/work-item.ts";
import type { WorkService } from "./work-items.ts";
import { WorkItems } from "./work-store.ts";

/** How often linked work is checked. */
const EVERY_MS = 30_000;

/** How much of the app's latest message an item keeps. */
const LATEST_KEPT = 1_500;

/** How long one check may take before it is given up until the next. */
const CHECK_TIMEOUT_MS = 20_000;

type Options = {
  work: WorkService;
  /** The bot's connected services, as they are now. */
  clients: () => readonly McpClient[];
  everyMs?: number;
};

/** The app and connection that follow `link`, when one is connected. */
function follower(
  clients: readonly McpClient[],
  link: WorkLink,
): { app: LinkedApp; client: McpClient } | undefined {
  for (const client of clients) {
    const app = linkedAppFor(client.tools.map((tool) => tool.name));
    if (app?.app === link.app) return { app, client };
  }
  return undefined;
}

function samePulls(a: WorkLink["pullRequests"], b: WorkLink["pullRequests"]) {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

/**
 * Follows linked work: every half minute, each open item linked to an app
 * that is connected is checked with that app's reading tool. Its state,
 * branch and pull requests are kept on the link. When the work stops,
 * finished, failed or waiting on the owner, the item's background run
 * reports it to the chat, once for each run and state. Checks only read,
 * so they don't ask for approval; a check that fails waits for the next.
 */
export class LinkedWorkFollower {
  private options: Options;
  private timer?: ReturnType<typeof setInterval>;
  private checking?: Promise<void>;

  constructor(options: Options) {
    this.options = options;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.check();
    }, this.options.everyMs ?? EVERY_MS);
    this.timer.unref?.();
  }

  async stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.checking;
  }

  /** Checks every open linked item once; a check already under way is joined. */
  check() {
    this.checking ??= this.checkAll().finally(() => {
      this.checking = undefined;
    });
    return this.checking;
  }

  private async checkAll() {
    const items = (await this.options.work.state()).items.filter(
      (item) => isOpen(item.status) && item.link,
    );
    for (const item of items) {
      try {
        await this.checkOne(item);
      } catch (error) {
        console.warn(
          "Could not check linked work.",
          item.id,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  }

  private async checkOne(item: WorkItem) {
    const link = item.link!;
    const found = follower(this.options.clients(), link);
    if (!found) return;
    const { app, client } = found;
    const answer = await client.call(
      app.follow.tool,
      app.follow.args(link),
      AbortSignal.timeout(CHECK_TIMEOUT_MS),
    );
    if (answer.isError) return;
    const status = app.follow.read({
      text: toLlmContent(answer)
        .map((part) => (part.type === "text" ? part.text : ""))
        .join(""),
      structured: answer.structuredContent,
    });
    if (!status) return;
    const started = await this.options.work.app.root.commit(
      (tx) =>
        this.options.work.follow(tx, item.id, link.ref, (stored) =>
          applyStatus(stored, status),
        ),
      context,
    );
    if (started) this.options.work.app.harness.resume();
  }
}

/**
 * Brings `status` onto `item`'s link, in place. Returns the brief to report
 * it with when the work just stopped in a way not yet reported and the item
 * is free to run; undefined otherwise.
 */
export function applyStatus(
  item: WorkItem,
  status: LinkedStatus,
): { brief?: string; changed: boolean } {
  const link = item.link!;
  let changed = false;
  if (link.state !== status.state) {
    link.state = status.state;
    changed = true;
  }
  if (!!link.needsOwner !== status.needsOwner) {
    if (status.needsOwner) link.needsOwner = true;
    else delete link.needsOwner;
    changed = true;
  }
  // The latest message is kept short: the card and work_read show its start.
  const latest = status.latest && clip(status.latest, LATEST_KEPT);
  for (const [key, value] of [
    ["model", status.model],
    ["profile", status.profile],
    ["latest", latest],
  ] as const)
    if (value && link[key] !== value) {
      link[key] = value;
      changed = true;
    }
  if (status.branch && link.branch !== status.branch) {
    link.branch = status.branch;
    changed = true;
  }
  if (
    status.pullRequests &&
    !samePulls(link.pullRequests, status.pullRequests)
  ) {
    link.pullRequests = status.pullRequests;
    changed = true;
  }
  if (!status.settled) {
    // Running again, such as after a follow-up: the item waits on it again.
    if (!item.run && item.status === "active") {
      item.status = "waiting";
      item.waitingOn = clip(link.app, LIMITS.waitingOn);
      changed = true;
    }
    return { changed };
  }
  const key = reportKey(status);
  if (link.reported === key || item.run || item.status === "deferred")
    return { changed };
  link.reported = key;
  return { brief: settledBrief(link, status), changed: true };
}

/**
 * Why a call that messages `ref` in `app` must not be sent, or undefined
 * when it may go ahead. Work Raphie follows there is never messaged from a
 * background run, such as the run that reports it. From the chat it is sent
 * only when the owner's own message, in the turn being answered, asks to
 * send something to it: never to check on it.
 */
export async function linkedMessageRefusal(
  api: Pick<ToolExecutionApi, "conversationId" | "snapshot">,
  ctx: Context,
  app: string,
  ref: string,
) {
  const followed = (await api.snapshot(WorkItems, ctx))?.items.some(
    (item) =>
      isOpen(item.status) && item.link?.app === app && item.link.ref === ref,
  );
  if (!followed) return undefined;
  const chats = await api.snapshot(Chats, ctx);
  const conversation = chats?.conversations.find(
    (c) => c.id === api.conversationId,
  );
  if (!conversation?.chat) return BACKGROUND_MESSAGE_REFUSAL;
  // Only the owner's own messages count: not a job's prompt, a handoff or a
  // background run's result arriving in the chat.
  const asked = chats?.turns.some(
    (turn) =>
      turn.conversationId === conversation.id &&
      turn.status === "pending" &&
      !turn.work &&
      !turn.scheduled &&
      !turn.handoff &&
      asksToMessage(turn.text),
  );
  return asked ? undefined : UNASKED_MESSAGE_REFUSAL;
}
