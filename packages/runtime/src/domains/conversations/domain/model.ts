import type {
  Attachment,
  Channel as Source,
  ChannelOrigin,
  HandoffBot,
  ModelSelection,
  Quote,
  ReadSession,
  TurnCompaction,
  TurnFailure,
  TurnHandoff,
  TurnWork,
} from "@raphie/contracts";

import type { ReplyDestination } from "../../channels/domain/binding.ts";

export type ChatConversation = {
  model?: ModelSelection;
  id: number;
  sessionId: string;
  title: string;
  createdAt: number;
  /** Completed replies the owner has read, in any client; absent means none. */
  readReplyCount?: number;
  /**
   * When the owner archived it, before chats; only choosing the chat reads
   * it, and the runtime clears it on start.
   */
  archivedAt?: number;
  /** The bot that handed this session's task off. Only that bot directs it. */
  handedOffBy?: HandoffBot & { sessionId?: string };
  /** The session behind the bot's one chat with the owner. */
  chat?: true;
  /** The work item whose background session this is. */
  work?: string;
};

/**
 * Where a read marker moves to: never backwards, so a client that read less
 * cannot undo another's reading, and never past the replies that exist.
 */
export function nextReadReplyCount(
  stored: number | undefined,
  reported: number,
  replies: number,
) {
  return Math.max(stored ?? 0, Math.min(reported, replies));
}

export type ChatTurn = {
  id: string;
  requestKey: string;
  fingerprint: string;
  conversationId: number;
  source: Source;
  text: string;
  origin?: ChannelOrigin;
  attachments?: Attachment[];
  createdAt: number;
  status: "pending" | "done" | "error";
  answer: string | null;
  /** Files the bot sent with its reply (`send_file`), in the order sent. */
  replyFiles?: Attachment[];
  submissionId?: string;
  queueMode?: "followUp" | "steer";
  cancelled?: boolean;
  /** Why the reply failed, when it did. */
  failure?: TurnFailure;
  answerEntryId?: string;
  replyTo?: ReplyDestination | null;
  /** The owner's time zone when the message came, for times in the reply's text form. */
  timeZone?: string;
  discordUserId?: string;
  /** Started by a scheduled job; its text is the saved instruction. */
  scheduled?: { name: string };
  scheduledDelivery?: "home" | "web-only" | "home-unavailable";
  /** Started by another bot; its text is that bot's brief or result. */
  handoff?: TurnHandoff;
  /** Started by a work item's background run: its brief, or its result. */
  work?: TurnWork;
  /** Other bots' sessions the reply read, for tasks it handed off. */
  readSessions?: ReadSession[];
  /** Earlier messages were summarized during this turn. */
  compaction?: TurnCompaction;
  /** The earlier message the owner's message quotes. */
  quote?: Quote;
  /**
   * A job's post that arrived while the chat was replying: what the model
   * reads of it, held for the chat's next message so it never lands
   * mid-reply.
   */
  held?: string;
  /** The held posts this turn's message took to the model, ahead of it. */
  carries?: string[];
};

export type ChatDelivery = {
  id: string;
  turnId: string;
  threadId: string;
  connectionId?: string;
  text: string;
  /** The reply's files, sent after its text. */
  files?: Attachment[];
  status: "pending" | "sending" | "sent" | "uncertain";
};
