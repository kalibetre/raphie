/** A runtime, as another runtime or a client names it. */
export type RuntimeRef = { id: string; name: string };

/** A bot in a handoff. `runtime` names where it runs when that is another runtime. */
export type HandoffBot = { id: string; name: string; runtime?: RuntimeRef };

/** How a handed-off task, or one request in it, ended. */
export type HandoffOutcome = "completed" | "failed" | "cancelled";

/** One brief sent in a handoff: the first, or a follow-up. */
export type HandoffRequest = {
  brief: string;
  /** The turn in the sending session that sent this brief. */
  fromTurnId: string | null;
  sentAt: number;
  /** The turn it started in the other bot, once delivered. */
  turnId: string | null;
  finishedAt: number | null;
  outcome: HandoffOutcome | null;
};

/** A task this bot handed off to another bot, read from the bot that sent it. */
export type Handoff = {
  id: string;
  /** The bot doing the task. */
  to: HandoffBot;
  title: string;
  /** This bot's session the task came from; results return there. */
  fromSessionId: string;
  /** The task's session in the other bot, once delivered. */
  toSessionId: string | null;
  /** Working while any request is unfinished, else how the latest ended. */
  status: "working" | HandoffOutcome;
  createdAt: number;
  requests: HandoffRequest[];
  /** The other bot is waiting for the owner's approval. Read live, never stored. */
  waiting?: boolean;
  /** The other bot's runtime can't be reached; the task waits for it. Read live, never stored. */
  unreachable?: boolean;
};

/**
 * A handoff link this runtime holds: its bots may hand tasks to the bots of
 * the runtime that granted it.
 */
export type HandoffLink = {
  /** The grant's ID on the other runtime. */
  id: string;
  runtime: RuntimeRef;
  /** The other runtime's web address, as this runtime reaches it. */
  address: string;
  /** Whether the last call reached it, or it turned the link away. */
  state: "reachable" | "unreachable" | "refused";
  checkedAt: number | null;
  /** Its bots, as last listed; kept while it can't be reached. */
  bots: { id: string; name: string }[];
};

/** A handoff link this runtime granted: that runtime's bots may hand tasks to this one's. */
export type HandoffGrant = {
  id: string;
  runtime: RuntimeRef;
  createdAt: number;
  usedAt: number | null;
};

/** The links a runtime holds and the ones it granted. */
export type HandoffLinks = { links: HandoffLink[]; grants: HandoffGrant[] };

/** Grants a link to the runtime named; a client paired with both asks for it. */
export type CreateHandoffGrant = { runtime: RuntimeRef };

/** A new grant and its token, shown once. */
export type IssuedHandoffGrant = { grant: HandoffGrant; token: string };

/** Starts using a link another runtime granted. */
export type CreateHandoffLink = { address: string; token: string };

/** One bot a linked runtime may hand tasks to, with what it can do. */
export type LinkedBot = {
  id: string;
  name: string;
  description: string;
  webSearch: boolean;
  connections: string[];
};

/** What a runtime tells a runtime it granted a link: its name and its bots. */
export type LinkDirectory = { runtime: RuntimeRef; bots: LinkedBot[] };
