import type { Attachment } from "@raphie/contracts";

import type { Approval } from "../../approvals/domain/file-approval.ts";
import type { ToolApproval } from "../../approvals/domain/tool-approval.ts";
import type { Ask } from "../../asks/domain/ask.ts";

export type DeliveryIntent = { id: string; threadId: string } & (
  | {
      source: "chat";
      text: string;
      /** Files the bot sent with the reply, sent after its text. */
      files?: Attachment[];
    }
  | {
      source: "tool";
      kind: "approval" | "resolved";
      approval: ToolApproval;
      originalMessageId: string | null;
    }
  | {
      source: "ask";
      kind: "question" | "resolved";
      ask: Ask;
      originalMessageId: string | null;
    }
  | {
      source: "file";
      kind: "approval" | "resolved" | "result";
      approval: Approval;
      originalMessageId: string | null;
    }
);

export type DeliveryOperation = {
  id: string;
  payload: string;
  status: "pending" | "sending" | "sent" | "uncertain";
  messageId: string | null;
};

export type DeliveryPlan = {
  id: string;
  source: DeliveryIntent["source"];
  connectionId?: string;
  operations: DeliveryOperation[];
};
