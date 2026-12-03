import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { Tx } from "@earendil-works/pi-durable";
import type { Card } from "@raphie/contracts";

import type { DurableContext } from "../../../shared/infrastructure/durable-context.ts";
import {
  Activity,
  record,
} from "../../activity/infrastructure/pi-activity-journal.ts";
import { Chats } from "../../conversations/infrastructure/pi-conversation-service.ts";
import type { StoredCard } from "../domain/card.ts";
import { Cards, type CardState } from "./card-store.ts";

/**
 * Shows what Raphie made itself under chat turn `turnId`, in the caller's
 * transaction, such as linked work's: never a bot's own, which a bot writes
 * as UI blocks in its reply. Clients receive it as components after the
 * reply. Nothing is shown under a turn that isn't in the chat or answers
 * another bot. Returns whether it was shown.
 */
export async function attachCard(
  tx: Tx,
  turnId: string | undefined,
  card: Card,
  text: string,
) {
  if (!turnId) return false;
  const chats = await tx.doc(Chats);
  const turn = chats.turns.find((t) => t.id === turnId);
  const chat = chats.conversations.find((c) => c.id === turn?.conversationId);
  if (!turn || !chat?.chat || turn.handoff?.kind === "task") return false;
  const stored: StoredCard = {
    id: crypto.randomUUID(),
    conversationId: chat.id,
    turnId: turn.id,
    createdAt: Date.now(),
    card,
    text,
  };
  (await tx.doc(Cards)).cards.push(stored);
  record(await tx.doc(Activity), "card.shown", "Showed a card", {
    conversationId: stored.conversationId,
    runId: turn.id,
    operationId: stored.id,
    details: { title: card.title, type: card.type },
  });
  return true;
}

/**
 * What was shown under turns outside their replies: Raphie's own, such as
 * linked work's, and cards bots showed before they wrote UI blocks.
 */
export class CardService {
  app: DurableContext;

  constructor(app: DurableContext) {
    this.app = app;
  }

  /** Every one shown; empty before the first. */
  async state(): Promise<Readonly<CardState>> {
    return (await this.app.harness.snapshot(Cards, context)) ?? { cards: [] };
  }
}
