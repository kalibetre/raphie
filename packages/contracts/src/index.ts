/** Public read models. No runtime, framework, or persistence dependencies. */
import type { ChannelPlatform } from "./bots/channels.ts";
import type { HandoffBot } from "./bots/handoffs.ts";

export type {
  BotMcpConnection,
  SaveMcpConnection,
  SaveScheduledJob,
  ScheduledJob,
  ScheduledJobRun,
} from "./bots/automation.ts";

export type {
  ChannelPlatform,
  ChannelSettings,
  DiscordChannel,
  SaveSlackChannel,
  SaveTelegramChannel,
  SlackChannel,
  TelegramChannel,
  TelegramPairingCode,
  TelegramProblem,
} from "./bots/channels.ts";

export type {
  WorkActor,
  WorkItem,
  WorkLink,
  WorkPullRequest,
  WorkStatus,
} from "./bots/work.ts";

export type {
  CreateHandoffGrant,
  CreateHandoffLink,
  Handoff,
  HandoffBot,
  HandoffGrant,
  HandoffLink,
  HandoffLinks,
  HandoffOutcome,
  HandoffRequest,
  IssuedHandoffGrant,
  LinkDirectory,
  LinkedBot,
  RuntimeRef,
} from "./bots/handoffs.ts";

export type {
  SaveSkill,
  SkillChange,
  SkillChangeKind,
  SkillDetail,
  SkillFile,
  SkillImport,
  SkillList,
  SkillSummary,
} from "./skills/views.ts";

export type {
  BotProfile,
  OwnerProfile,
  PersonalityPreset,
  ReplyStyle,
  SaveOwnerProfile,
  CreateBotProfile,
  SaveBotProfile,
  SelfUpdates,
  UpdateBotProfile,
} from "./bots/views.ts";

export type { DiagnosticSpan, TraceDiagnostics } from "./diagnostics/views.ts";

export type Channel = "web" | ChannelPlatform;

export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired";

export type Attachment = {
  id: string;
  name: string;
  size: number;
  path?: string;
  mimeType?: string;
};

/** `provider` identifies the Pi provider instance for a specific connection. */
export type ModelSelection = { provider: string; modelId: string };

export type Session = {
  model?: ModelSelection;
  id: number;
  sessionId: string;
  title: string;
  discordThreadId: string | null;
  createdAt: number;
};

/** Why a reply ended without an answer. */
export type TurnFailure = {
  /** A plain sentence: what happened and what to do next. */
  message: string;
  /** The model provider's own error text, when there is one. */
  detail?: string;
};

export type Turn = {
  id: string;
  requestKey: string;
  fingerprint: string;
  conversationId: number;
  source: Channel;
  text: string;
  attachments?: Attachment[];
  createdAt: number;
  status: "pending" | "done" | "error";
  answer: string | null;
  /** Files the bot sent with its reply, in the order sent. */
  replyFiles?: Attachment[];
  queueMode?: "followUp" | "steer";
  cancelled?: boolean;
  /** Set when the turn failed (`status: "error"`, not cancelled). */
  failure?: TurnFailure;
  /** Set when a scheduled job, not the owner, started this turn. */
  scheduled?: { name: string };
  /** Set when another bot, not the owner, started this turn. */
  handoff?: TurnHandoff;
  /** Set on a work item's brief, result or reminder. */
  work?: TurnWork;
  /** Other bots' sessions this turn's reply read, for tasks it handed off. */
  readSessions?: ReadSession[];
  /** Set when the session's earlier messages were summarized during this turn. */
  compaction?: TurnCompaction;
  /** The earlier message the owner's message quotes. */
  quote?: Quote;
};

/** One earlier message in the same chat that a message quotes. */
export type Quote = {
  /** The turn whose message is quoted. */
  turnId: string;
  /** Whose message: the owner's, or the bot's in that turn. */
  author: "owner" | "bot";
  /** The start of the quoted message, as it read when it was quoted. */
  excerpt: string;
};

/**
 * Earlier messages of a session replaced, in the model's context, by a
 * summary: the bot reads the summary instead of them from then on. The
 * transcript still shows every message.
 */
export type TurnCompaction = {
  at: number;
  /** A size threshold was reached, the model rejected the request as too long, or it was asked for. */
  reason: "threshold" | "overflow" | "manual";
  summary: string;
};

/** Another bot's session a reply read with `handoff_read`. */
export type ReadSession = {
  handoffId: string;
  bot: HandoffBot;
  sessionId: string;
  title: string;
};

/**
 * A turn another bot started: a task it handed off to this bot, or the result
 * of a task this bot handed off, coming back.
 */
export type TurnHandoff = {
  id: string;
  kind: "task" | "result";
  /** The other bot: the one that handed the task off, or the one that did it. */
  bot: HandoffBot;
  title: string;
  /** On a task: the sending bot's session it was handed off from. */
  sessionId?: string;
  /** How the task ended. Only on results. */
  outcome?: "completed" | "failed" | "cancelled";
};

/**
 * A work item's brief, result or reminder in the chat transcript.
 */
export type TurnWork = {
  itemId: string;
  title: string;
  kind: "brief" | "result" | "reminder";
  /** How the run ended. Only on results. */
  outcome?: "completed" | "failed" | "cancelled";
  /**
   * The start of the owner's message that opened the item, one line, when it
   * came from the chat. Only on results; never on a scheduled job's.
   */
  request?: string;
  /** The bot that handed this task off. Only on a received handoff's result. */
  from?: string;
};

export type ConversationDelivery = {
  id: string;
  turnId: string;
  threadId: string;
  text: string;
  status: "pending" | "sending" | "sent" | "uncertain";
};

export type ToolApprovalView = {
  connectionIdentity?: string;
  id: string;
  conversationId: number;
  server: string;
  tool: string;
  argumentsJson: string;
  /** What the call does, in words, when Raphie can tell from its arguments. */
  summary?: string;
  createdAt: number;
  expiresAt: number;
  status: ApprovalStatus;
  decidedVia: Channel | null;
  /** Decided in the desktop app rather than the browser. */
  decidedApp?: "desktop";
  /** Asked in a task another bot handed off, so it cannot be approved for
   * the session. */
  eachCall?: true;
  execution: "waiting" | "running" | "done" | "uncertain";
};

export type ActivityEvent = {
  id: number;
  at: number;
  attemptId: string;
  conversationId: number | null;
  runId: string | null;
  operationId: string | null;
  pluginId: string | null;
  type: string;
  summary: string;
  detailsJson: string;
};

export type LiveConversation = {
  text: string;
  generating: boolean;
  usage: unknown;
};

export type WorkspaceSnapshot = {
  conversations: Session[];
  turns: Turn[];
  deliveries: ConversationDelivery[];
  model: { provider: string; modelId: string } | null;
  mcp: {
    connected: boolean;
    error: boolean;
    server: string | null;
    toolCount: number;
  };
  toolApprovals: ToolApprovalView[];
  uncertainToolDeliveries: string[];
  live: Record<number, LiveConversation>;
  activity: ActivityEvent[];
};

export type {
  SessionSummary,
  SessionTurn,
  SessionApproval,
  SessionActivity,
  Page,
  RunPhase,
  SessionObservation,
  BackgroundRequest,
  RuntimeInfo,
  ClientWorkspace,
} from "./sessions/views.ts";

export type {
  AskAnswer,
  AskOption,
  AskStatus,
  SessionAsk,
} from "./sessions/asks.ts";

export type {
  Card,
  CardBadge,
  CardColor,
  CardColumn,
  CardDay,
  CardEvent,
  CardField,
  CardGap,
  CardGroup,
  CardLink,
  CardProgress,
  CardRow,
  CardStat,
  CardSteps,
  CardTimelineItem,
  CardTone,
} from "./sessions/cards.ts";

export type {
  ReplyPart,
  UiChildren,
  UiColor,
  UiComponentSpec,
  UiLink,
  UiMore,
  UiNode,
  UiNodeOf,
  UiPlace,
  UiPropKind,
  UiPropSpec,
  UiSchedule,
  UiTone,
  UiType,
} from "./sessions/ui-blocks.ts";

export type {
  InstallSettings,
  UpdateInstallSettings,
  RuntimeSettings,
  UpdateRuntimeSettings,
  ProviderConnection,
  SaveProviderConnection,
  EditProviderConnection,
  ConnectionAuth,
  ConnectionProvider,
  SignInPrompt,
  SignInEvent,
  ProviderSignIn,
  StartProviderSignIn,
  PairedRuntimeView,
  RuntimePairingStart,
  RuntimePairingPoll,
} from "./settings/views.ts";

export type {
  MemoryProvider,
  MemoryConfiguration,
  SaveMemoryConfiguration,
  MemoryEvidence,
  MemoryRecall,
  MemoryPage,
  MemoryReflection,
  MemoryStatus,
} from "./memory/views.ts";

export type {
  SandboxInfo,
  SandboxProvider,
  SandboxProviderInfo,
  SandboxSettings,
  SaveSandboxSettings,
  WorkspaceEntry,
  WorkspaceListing,
} from "./workspaces/views.ts";

export type {
  ChannelOrigin,
  HomeDestination,
  ChannelHomeSettings,
} from "./bots/channels.ts";
