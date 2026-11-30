/** Who opened, changed or closed a work item. */
export type WorkActor = "bot" | "owner";

/**
 * Where a work item stands: `active` while the bot works on it, `waiting`
 * while blocked on `waitingOn`, `deferred` while parked, and `done` or
 * `dropped` once closed.
 */
export type WorkStatus = "active" | "waiting" | "deferred" | "done" | "dropped";

/**
 * Linked work: work a bot started in another agent app, such as a T3 Code
 * thread, that the item follows while it runs there.
 */
export type WorkLink = {
  /** The app, as the owner knows it, such as "T3 Code". */
  app: string;
  /** The app's own id for the work. */
  ref: string;
  /** What the app calls it. */
  title: string;
  /** Where the app opens it. It may use the app's own scheme, not http. */
  url?: string;
  /** The app's last known state for it, in its own words, such as "running". */
  state?: string;
  /** The app is waiting on the owner: a question or an approval. */
  needsOwner?: true;
  /** The model it runs on, as the app names it, such as "claude-opus-5-5". */
  model?: string;
  /** How hard the model works, such as "medium", when it was chosen. */
  effort?: string;
  /** The app's profile or account it runs under, such as "claude work". */
  profile?: string;
  /** The branch the work is on, when the app names one. */
  branch?: string;
  /** The start of the app's latest message about it. */
  latest?: string;
  /** Pull requests the work opened or linked. */
  pullRequests?: WorkPullRequest[];
  /**
   * The run and state last brought back to the chat, so each finish is
   * reported once.
   */
  reported?: string;
};

/** A pull request linked work opened or points at. */
export type WorkPullRequest = {
  /** Its repository and number, such as "acme/shop#42". */
  label: string;
  url: string;
  /** Its state on its host, such as "open" or "merged". */
  state?: string;
};

/** Something a bot is keeping track of for longer than one turn. */
export type WorkItem = {
  /** Short and stable, such as "w-12". */
  id: string;
  title: string;
  status: WorkStatus;
  /** While waiting: on whom or what, in a few words. */
  waitingOn?: string;
  /** The chat message (turn) that started it, when there is one. */
  sourceTurnId?: string;
  /** The bot's short running notes. */
  notes: string;
  /**
   * The latest result, and the chat turn that carried it. `outcome` is how
   * the run behind it ended; a result the bot or owner wrote has none.
   */
  result?: {
    text: string;
    at: number;
    turnId?: string;
    outcome?: "completed" | "failed" | "cancelled";
  };
  /**
   * Where it came from, when not from the chat: a scheduled job, or a task
   * handed to another bot (`handoff-sent`) or from one (`handoff-received`).
   */
  origin?:
    | { kind: "job"; jobId: string }
    | {
        kind: "handoff-sent" | "handoff-received";
        handoffId: string;
        /** The other bot: the one it was handed to, or the one it came from. */
        bot: { id: string; name: string };
      };
  /** The work it follows in another agent app, once it has started there. */
  link?: WorkLink;
  /** When it next wakes on its own: a job's next run. */
  nextAt?: number;
  /** When to remind the owner about this item, in epoch milliseconds. */
  reminderAt?: number;
  /** Its own background session, once work has run there. */
  sessionId?: string;
  /** The run in progress, if any: which, since when, and its turn once delivered. */
  run?: { id?: string; startedAt: number; turnId?: string };
  opened: { at: number; by: WorkActor };
  /** When it last changed. */
  updatedAt: number;
  closed?: { at: number; by: WorkActor };
};
