import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  type Conversation,
  defineDoc,
  defineExtension,
  defineTask,
  type Extension,
  type Harness,
  type Tx,
} from "@earendil-works/pi-durable";
import type {
  Handoff,
  HandoffBot,
  HandoffOutcome,
  TurnFailure,
  TurnHandoff,
} from "@raphie/contracts";

import { InputError } from "../../../shared/application/input-error.ts";
import { isOpen } from "../../work/domain/work-item.ts";
import {
  sentItem,
  syncSentHandoff,
} from "../../work/infrastructure/handoff-items.ts";
import { WorkItems } from "../../work/infrastructure/work-store.ts";
import { unreachableWait } from "../domain/handoff-link.ts";
import {
  handoffStatus,
  MAX_OPEN_HANDOFFS_PER_BOT,
  openHandoffs,
  resultText,
} from "../domain/handoff.ts";
import { UnreachableError } from "./handoff-links.ts";

/** Another bot; `runtime` names where it runs when that's another runtime. */
export type Peer = HandoffBot;

/** What a bot can do, so another can judge whether to hand it a task. */
export type PeerProfile = Peer & {
  description: string;
  /** Whether its default model connection can search the web. */
  webSearch: boolean;
  /** Its connected integrations, by name. */
  connections: string[];
  /** False while its runtime can't be reached; absent for this runtime's bots. */
  reachable?: boolean;
};

/** How a bot is named to the model: with its runtime when that is another one. */
export const peerLabel = (peer: Peer) =>
  peer.runtime ? `${peer.name} (${peer.runtime.name})` : peer.name;

/** One turn of a handed-off task's session, as the bot that sent it may read it. */
export type TranscriptTurn = {
  /** Who wrote the message: the sending bot's brief, or the owner directly. */
  from: "you" | "owner";
  text: string;
  status: "pending" | "done" | "error";
  answer: string | null;
};

/** The other bots, as the host that holds every bot exposes them to one. */
export type HandoffPeers = {
  self(): Peer;
  /** Every other live bot. */
  others(): Peer[];
  /** Every other live bot, with what it can do. */
  profiles(): PeerProfile[];
  /** Another live bot by ID or name; never this bot. */
  find(idOrName: string): Peer | undefined;
  /** Whether the bot's runtime answered the last call; always true on this runtime. */
  reachable(botId: string): boolean;
  submit(
    botId: string,
    input: {
      eventId: string;
      text: string;
      sessionId?: string;
      handoff: TurnHandoff;
    },
  ): Promise<{ id: string; sessionId: string }>;
  /** Whether the task's session in the other bot waits for an owner approval. */
  waiting(botId: string, sessionId: string): Promise<boolean>;
  /** Stops the task's session in the other bot. */
  stop(botId: string, sessionId: string): Promise<void>;
  /**
   * The session in the other bot that this bot handed a task to, oldest turn
   * first. Undefined when it is gone or this bot did not hand it off.
   */
  transcript(
    botId: string,
    sessionId: string,
  ): Promise<TranscriptTurn[] | undefined>;
  /** Undefined when the bot or the turn no longer exists. Throws while it is unavailable. */
  turn(
    botId: string,
    turnId: string,
  ): Promise<
    | {
        status: "pending" | "done" | "error";
        answer: string | null;
        cancelled?: boolean;
        failure?: TurnFailure;
      }
    | undefined
  >;
};

type Options = {
  root: Conversation;
  harness: Harness;
  install: (extension: Extension) => void;
  uninstall: (extension: Extension) => void;
  /** Tools for this bot, offered only while another bot exists. */
  tools: (handoffs: BotHandoffs) => Extension;
  peers: HandoffPeers;
  /** Delivers a result into this bot's session as a marked turn. */
  report: (input: {
    eventId: string;
    text: string;
    sessionId: string;
    handoff: TurnHandoff;
  }) => Promise<unknown>;
  /** How often a waiting handoff checks the other bot's turn. */
  pollMs?: number;
};

export const Handoffs = defineDoc<{ items: Handoff[] }>({
  kind: "raphie.handoffs",
  version: 1,
  scope: "session",
  checkpointWhen: () => false,
  initial: () => ({ items: [] }),
});

type Checkpoint =
  | { phase: "deliver"; attempts?: number; misses?: number }
  | { phase: "wait"; turnId: string; misses?: number }
  | {
      phase: "report";
      outcome: HandoffOutcome;
      text: string;
      attempts?: number;
    };

const MAX_ATTEMPTS = 4;

const retryable = (error: unknown) =>
  !(error instanceof InputError) || error.status >= 500;

/**
 * Tasks this bot hands to other bots. Each request is a durable task in this
 * bot: it delivers the brief, waits for the other bot's turn to settle, and
 * returns the result to the session the task came from.
 */
export class BotHandoffs {
  private options: Options;
  private task: ReturnType<typeof this.createTask>;
  private tools: Extension;
  private offered = false;

  private constructor(options: Options) {
    this.options = options;
    this.task = this.createTask();
    // Tasks stay registered so unfinished work recovers after a restart.
    options.install(
      defineExtension({ name: "raphie.handoffs", tasks: [this.task] }),
    );
    this.tools = options.tools(this);
  }

  static open(options: Options) {
    const handoffs = new BotHandoffs(options);
    handoffs.refresh();
    return handoffs;
  }

  /** The bots this bot may hand tasks to: every other bot, as they are now. */
  targets(): Peer[] {
    return this.options.peers.others();
  }

  /** The other bots with their descriptions and connections, for the model. */
  directory(): PeerProfile[] {
    return this.options.peers.profiles();
  }

  self() {
    return this.options.peers.self();
  }

  /** Offers the tools while another bot exists. The host calls this as bots come and go. */
  refresh() {
    const offer = this.targets().length > 0;
    if (offer === this.offered) return;
    if (offer) this.options.install(this.tools);
    else this.options.uninstall(this.tools);
    this.offered = offer;
  }

  async read(): Promise<Handoff[]> {
    return structuredClone(
      (await this.options.harness.snapshot(Handoffs, context))?.items ?? [],
    );
  }

  /** Handoffs with whether each open one waits for the owner, newest first. */
  async list(): Promise<Handoff[]> {
    const items = (await this.read()).reverse();
    await Promise.all(
      items.map(async (item) => {
        if (item.status !== "working") return;
        if (item.to.runtime && !this.options.peers.reachable(item.to.id))
          item.unreachable = true;
        if (!item.toSessionId) return;
        try {
          item.waiting = await this.options.peers.waiting(
            item.to.id,
            item.toSessionId,
          );
        } catch {
          // An unavailable bot is not known to be waiting.
        }
      }),
    );
    return items;
  }

  /**
   * The other bot's session for a handoff, including what the owner wrote
   * there directly, oldest turn first.
   */
  async transcript(id: string) {
    const handoff = (await this.read()).find((item) => item.id === id);
    if (!handoff) throw new InputError("Handoff not found.", 404);
    if (!handoff.toSessionId)
      throw new InputError(
        `${handoff.to.name} has not received the task yet. Try again in a moment.`,
        409,
      );
    const turns = await this.options.peers.transcript(
      handoff.to.id,
      handoff.toSessionId,
    );
    if (!turns)
      throw new InputError(
        `${handoff.to.name}'s session for this task is no longer available.`,
        404,
      );
    return { handoff, turns };
  }

  /**
   * Stops the other bot's work on a handoff. The waiting request then sees the
   * stopped turn and reports the cancellation back like any other result.
   */
  async cancel(id: string) {
    const handoff = (await this.read()).find((item) => item.id === id);
    if (!handoff) throw new InputError("Handoff not found.", 404);
    if (handoff.status !== "working")
      throw new InputError("This task has already finished.", 409);
    if (handoff.toSessionId)
      try {
        await this.options.peers.stop(handoff.to.id, handoff.toSessionId);
        return;
      } catch (error) {
        if (!(handoff.to.runtime && error instanceof UnreachableError))
          throw error;
      }
    else if (!handoff.to.runtime)
      throw new InputError(
        `${handoff.to.name} has not received the task yet. Try again in a moment.`,
        409,
      );
    // Another runtime that can't be reached, or hasn't had the brief yet:
    // the task ends here, and its waiting request stops when it next wakes.
    await this.options.root.commit(async (tx) => {
      const stored = (await tx.doc(Handoffs)).items.find(
        (item) => item.id === id,
      );
      const request = stored?.requests.at(-1);
      if (!stored || !request || request.outcome !== null) return;
      request.outcome = "cancelled";
      request.finishedAt = Date.now();
      stored.status = handoffStatus(stored);
      await syncSentHandoff(tx, stored);
    }, context);
  }

  /**
   * Records a new handoff and starts delivering it, in the caller's
   * transaction. One from the bot's chat opens a work item that follows it.
   */
  async create(
    tx: Tx,
    input: { id: string; to: string; title: string; brief: string },
    from: { sessionId: string; turnId: string | null; chat?: boolean },
  ) {
    const doc = await tx.doc(Handoffs);
    const existing = doc.items.find((item) => item.id === input.id);
    if (existing) return existing;
    const to = this.options.peers.find(input.to);
    if (!to)
      throw new InputError(
        `There is no other bot named ${input.to}. You can hand tasks to: ${this.targets()
          .map(peerLabel)
          .join(", ")}.`,
      );
    if (openHandoffs(doc.items, to.id) >= MAX_OPEN_HANDOFFS_PER_BOT)
      throw new InputError(
        `${to.name} already has ${MAX_OPEN_HANDOFFS_PER_BOT} open tasks from you. Wait for one to finish.`,
      );
    const handoff: Handoff = {
      id: input.id,
      to,
      title: input.title,
      fromSessionId: from.sessionId,
      toSessionId: null,
      status: "working",
      createdAt: Date.now(),
      requests: [
        {
          brief: input.brief,
          fromTurnId: from.turnId,
          sentAt: Date.now(),
          turnId: null,
          finishedAt: null,
          outcome: null,
        },
      ],
    };
    doc.items.push(handoff);
    await syncSentHandoff(tx, handoff, { open: from.chat, started: true });
    await this.start(tx, handoff.id, 0);
    return handoff;
  }

  /** Sends a further brief into a handoff's session, in the caller's transaction. */
  async followUp(
    tx: Tx,
    id: string,
    brief: string,
    from: { sessionId: string; turnId: string | null },
  ) {
    const doc = await tx.doc(Handoffs);
    const handoff = doc.items.find((item) => item.id === id);
    if (!handoff || handoff.fromSessionId !== from.sessionId)
      throw new InputError("No task with that ID was handed off from here.");
    if (!handoff.toSessionId)
      throw new InputError(
        `${handoff.to.name} has not received the task yet. Wait for it to arrive.`,
      );
    if (!this.options.peers.find(handoff.to.id))
      throw new InputError(`${handoff.to.name} no longer exists.`);
    handoff.requests.push({
      brief,
      fromTurnId: from.turnId,
      sentAt: Date.now(),
      turnId: null,
      finishedAt: null,
      outcome: null,
    });
    handoff.status = "working";
    await syncSentHandoff(tx, handoff, { started: true });
    await this.start(tx, handoff.id, handoff.requests.length - 1);
    return handoff;
  }

  private async start(tx: Tx, handoffId: string, request: number) {
    await tx.createTask(
      this.task,
      { handoffId, request },
      {
        conversationId: this.options.root.id,
        ownership: { kind: "conversation" },
        background: true,
      },
    );
  }

  private createTask() {
    const pollMs = this.options.pollMs ?? 2000;
    const find = async (tx: Tx, id: string) =>
      (await tx.doc(Handoffs)).items.find((item) => item.id === id);
    return defineTask<{ handoffId: string; request: number }, Checkpoint, null>(
      {
        name: "raphie.handoff",
        version: 1,
        initial: () => ({ phase: "deliver" }),
        phases: {
          deliver: async (task, runtime, ctx) => {
            const { handoffId, request: n } = task.input;
            const handoff = (await runtime.snapshot(Handoffs, ctx))?.items.find(
              (item) => item.id === handoffId,
            );
            const request = handoff?.requests[n];
            // Cancelled here while the other runtime couldn't be reached.
            if (!handoff || !request || request.outcome !== null) {
              await runtime.commit(
                () => ({
                  status: "terminal",
                  outcome: { status: "completed", result: null },
                }),
                ctx,
              );
              return;
            }
            // Its item was closed before the brief went out: send nothing.
            const item = sentItem(
              await runtime.snapshot(WorkItems, ctx),
              handoffId,
            );
            if (item && !isOpen(item.status)) {
              await runtime.commit(async (tx) => {
                const stored = await find(tx, handoffId);
                const pending = stored?.requests[n];
                if (stored && pending && pending.outcome === null) {
                  pending.outcome = "cancelled";
                  pending.finishedAt = Date.now();
                  stored.status = handoffStatus(stored);
                  await syncSentHandoff(tx, stored);
                }
                return {
                  status: "terminal",
                  outcome: { status: "completed", result: null },
                };
              }, ctx);
              // An earlier request may still be running there: closing the
              // item stops the whole task.
              if (handoff.toSessionId)
                await this.options.peers
                  .stop(handoff.to.id, handoff.toSessionId)
                  .catch(() => {});
              return;
            }
            // Each handoff has its own session on the other side; its
            // follow-ups continue there.
            const sessionId = handoff.toSessionId;
            try {
              // A retry reuses the event ID, so the other bot admits one turn.
              const receipt = await this.options.peers.submit(handoff.to.id, {
                eventId: `handoff:${handoffId}:${n}`,
                text: request.brief,
                ...(sessionId ? { sessionId } : {}),
                handoff: {
                  id: handoffId,
                  kind: "task",
                  bot: this.options.peers.self(),
                  title: handoff.title,
                  sessionId: handoff.fromSessionId,
                },
              });
              let closed = false;
              await runtime.commit(async (tx) => {
                const stored = await find(tx, handoffId);
                if (stored) {
                  stored.toSessionId = receipt.sessionId;
                  stored.requests[n]!.turnId = receipt.id;
                  closed = (await syncSentHandoff(tx, stored)) === false;
                  // Cancelled here while the brief was on its way.
                  closed ||= stored.requests[n]!.outcome !== null;
                }
                return {
                  status: "running",
                  checkpoint: { phase: "wait", turnId: receipt.id },
                };
              }, ctx);
              // Its item was closed while the brief went out: stop the task.
              if (closed)
                await this.options.peers
                  .stop(handoff.to.id, receipt.sessionId)
                  .catch(() => {});
            } catch (error) {
              const { attempts: tried = 0, misses = 0 } = task.state.checkpoint;
              // Another runtime that can't be reached is waited for, however
              // long, apart from the tries other failures get.
              if (error instanceof UnreachableError) {
                await runtime.sleepUntil(
                  runtime.now() + unreachableWait(misses + 1),
                  { phase: "deliver", attempts: tried, misses: misses + 1 },
                  ctx,
                );
                return;
              }
              const attempts = tried + 1;
              if (retryable(error) && attempts < MAX_ATTEMPTS) {
                await runtime.sleepUntil(
                  runtime.now() + 1000 * 2 ** (attempts - 1),
                  { phase: "deliver", attempts, misses },
                  ctx,
                );
                return;
              }
              await runtime.commit(
                () => ({
                  status: "running",
                  checkpoint: {
                    phase: "report",
                    outcome: "failed",
                    text: resultText(
                      handoff.to.name,
                      "failed",
                      null,
                      `The task could not be delivered: ${error instanceof Error ? error.message : String(error)}`,
                    ),
                  },
                }),
                ctx,
              );
            }
          },
          wait: async (task, runtime, ctx) => {
            const handoff = (await runtime.snapshot(Handoffs, ctx))?.items.find(
              (item) => item.id === task.input.handoffId,
            );
            const settled = handoff?.requests[task.input.request]?.outcome;
            const ended = settled !== undefined && settled !== null;
            if (!handoff || ended) {
              await runtime.commit(
                () => ({
                  status: "terminal",
                  outcome: { status: "completed", result: null },
                }),
                ctx,
              );
              // Cancelled here while the other runtime couldn't be reached.
              if (handoff?.toSessionId)
                await this.options.peers
                  .stop(handoff.to.id, handoff.toSessionId)
                  .catch(() => {});
              return;
            }
            let turn: Awaited<ReturnType<HandoffPeers["turn"]>>;
            const { turnId, misses = 0 } = task.state.checkpoint;
            try {
              turn = await this.options.peers.turn(handoff.to.id, turnId);
            } catch (error) {
              // The other bot is restarting or unavailable; its turn survives.
              // Another runtime that can't be reached is asked less often.
              if (error instanceof UnreachableError) {
                await runtime.sleepUntil(
                  runtime.now() + Math.max(pollMs, unreachableWait(misses + 1)),
                  { phase: "wait", turnId, misses: misses + 1 },
                  ctx,
                );
                return;
              }
              turn = { status: "pending", answer: null };
            }
            if (turn?.status === "pending") {
              await runtime.sleepUntil(
                runtime.now() + pollMs,
                { phase: "wait", turnId },
                ctx,
              );
              return;
            }
            const outcome: HandoffOutcome = !turn
              ? "failed"
              : turn.cancelled
                ? "cancelled"
                : turn.status === "done" && turn.answer
                  ? "completed"
                  : "failed";
            await runtime.commit(
              async (tx) =>
                (await find(tx, handoff.id))?.requests[task.input.request]
                  ?.outcome !== null
                  ? // Cancelled here while the other runtime was asked.
                    {
                      status: "terminal",
                      outcome: { status: "completed", result: null },
                    }
                  : {
                      status: "running",
                      checkpoint: {
                        phase: "report",
                        outcome,
                        text: resultText(
                          handoff.to.name,
                          outcome,
                          outcome === "completed"
                            ? (turn?.answer ?? null)
                            : null,
                          turn
                            ? turn.failure?.message
                            : `${handoff.to.name} is no longer available.`,
                        ),
                      },
                    },
              ctx,
            );
          },
          report: async (task, runtime, ctx) => {
            const checkpoint = task.state.checkpoint;
            const { handoffId, request: n } = task.input;
            const handoff = (await runtime.snapshot(Handoffs, ctx))?.items.find(
              (item) => item.id === handoffId,
            );
            // The sender's item learns the result before the chat hears of
            // it, so the result's turn sees the item as it now stands.
            let open: boolean | undefined;
            let ended = false;
            await runtime.commit(async (tx) => {
              const stored = await find(tx, handoffId);
              // Cancelled here before the result came: report nothing.
              ended = stored?.requests[n]?.outcome !== null;
              if (ended)
                return {
                  status: "terminal",
                  outcome: { status: "completed", result: null },
                };
              open = await syncSentHandoff(tx, stored!, {
                finished: n,
                result: checkpoint.text,
              });
              return { status: "running", checkpoint };
            }, ctx);
            if (ended) return;
            // A closed item keeps its result but tells the chat nothing.
            if (handoff && open !== false)
              try {
                await this.options.report({
                  eventId: `handoff:${handoffId}:${n}:result`,
                  text: checkpoint.text,
                  sessionId: handoff.fromSessionId,
                  handoff: {
                    id: handoffId,
                    kind: "result",
                    bot: handoff.to,
                    title: handoff.title,
                    outcome: checkpoint.outcome,
                  },
                });
              } catch (error) {
                const attempts = (checkpoint.attempts ?? 0) + 1;
                if (retryable(error) && attempts < MAX_ATTEMPTS) {
                  await runtime.sleepUntil(
                    runtime.now() + 1000 * 2 ** (attempts - 1),
                    { ...checkpoint, attempts },
                    ctx,
                  );
                  return;
                }
                // The record below still shows how the task ended.
              }
            await runtime.commit(async (tx) => {
              const stored = await find(tx, handoffId);
              const request = stored?.requests[n];
              if (stored && request && request.outcome === null) {
                request.outcome = checkpoint.outcome;
                request.finishedAt = Date.now();
                stored.status = handoffStatus(stored);
                await syncSentHandoff(tx, stored, { result: checkpoint.text });
              }
              return {
                status: "terminal",
                outcome: { status: "completed", result: null },
              };
            }, ctx);
          },
        },
        abort: (task, runtime, ctx) =>
          runtime.commit(async (tx) => {
            const stored = await find(tx, task.input.handoffId);
            const request = stored?.requests[task.input.request];
            if (stored && request && request.outcome === null) {
              request.outcome = "cancelled";
              request.finishedAt = Date.now();
              stored.status = handoffStatus(stored);
              await syncSentHandoff(tx, stored);
            }
            return { status: "terminal", outcome: { status: "aborted" } };
          }, ctx),
      },
    );
  }
}
