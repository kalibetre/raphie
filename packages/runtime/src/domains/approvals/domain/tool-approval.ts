import type { Channel as Source } from "@raphie/contracts";

import type { ReplyDestination } from "../../channels/domain/binding.ts";

export type ToolResult = { text: string; isError: boolean };

export type ToolApproval = {
  id: string;
  taskId: number;
  conversationId: number;
  replyTo?: ReplyDestination | null;
  discordUserId?: string;
  fingerprint: string;
  connectionIdentity?: string;
  grantId?: string;
  fullAccess?: boolean;
  /** Asked in a task another bot handed off: each call is approved on its
   * own, never for the rest of the session. */
  eachCall?: true;
  server: string;
  tool: string;
  argumentsJson: string;
  /** What the call does, in words, when Raphie can tell from its arguments. */
  summary?: string;
  createdAt: number;
  expiresAt: number;
  status: "pending" | "approved" | "rejected" | "expired";
  decidedVia: Source | null;
  /** Decided in the desktop app, which reaches Raphie through the web host. */
  decidedApp?: "desktop";
  execution: "waiting" | "running" | "done" | "uncertain";
  result: ToolResult | null;
};

export type ToolDelivery = {
  id: string;
  approvalId: string;
  threadId: string;
  connectionId?: string;
  kind: "approval" | "resolved";
  status: "pending" | "sending" | "sent" | "uncertain";
  messageId: string | null;
};
