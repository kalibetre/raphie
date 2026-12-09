import type {
  HandoffGrant,
  LinkDirectory,
  RuntimeRef,
  TurnFailure,
  TurnHandoff,
} from "@raphie/contracts";
import { Hono } from "hono";
import { z } from "zod";

import {
  jsonInput,
  limitBody,
} from "../../../../infrastructure/http/validation.ts";
import type { TranscriptTurn } from "../../infrastructure/bot-handoffs.ts";
import { LINK_UNRECOGNIZED } from "../../infrastructure/handoff-links.ts";

export type LinkedTurn = {
  status: "pending" | "done" | "error";
  answer: string | null;
  cancelled?: boolean;
  failure?: TurnFailure;
};

/**
 * What a runtime that granted a link does for the runtime holding it. Every
 * call after the bot list names a bot of this runtime, and the session or
 * turn must belong to a task that runtime handed off.
 */
export type InboundHandoffs = {
  admit(token: string, from?: RuntimeRef): HandoffGrant | undefined;
  revoke(grantId: string): void;
  directory(): LinkDirectory;
  submit(
    grant: HandoffGrant,
    botId: string,
    input: {
      eventId: string;
      text: string;
      sessionId?: string;
      handoff: TurnHandoff;
    },
  ): Promise<{ id: string; sessionId: string }>;
  turn(
    grant: HandoffGrant,
    botId: string,
    turnId: string,
  ): Promise<LinkedTurn | undefined>;
  waiting(
    grant: HandoffGrant,
    botId: string,
    sessionId: string,
  ): Promise<boolean>;
  stop(grant: HandoffGrant, botId: string, sessionId: string): Promise<void>;
  transcript(
    grant: HandoffGrant,
    botId: string,
    sessionId: string,
  ): Promise<TranscriptTurn[] | undefined>;
};

const id = z.string().min(1).max(128);

const submission = z
  .object({
    eventId: z.string().min(1).max(256),
    text: z.string().min(1).max(4000),
    sessionId: id.optional(),
    handoff: z
      .object({
        id,
        kind: z.literal("task"),
        bot: z.object({ id, name: z.string().min(1).max(80) }).strict(),
        title: z.string().min(1).max(80),
        sessionId: id.optional(),
      })
      .strict(),
  })
  .strict();

const sender = (header: string | undefined): RuntimeRef | undefined => {
  if (!header) return undefined;
  try {
    const value = JSON.parse(decodeURIComponent(header)) as Partial<RuntimeRef>;
    return typeof value.id === "string" && typeof value.name === "string"
      ? { id: value.id, name: value.name }
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The routes another runtime reaches with a link token, at
 * `/api/handoff-link/v1`. Nothing else accepts that token.
 */
export function handoffLinkRoutes(inbound: InboundHandoffs) {
  const app = new Hono<{ Variables: { grant: HandoffGrant } }>();
  app.use("*", async (c, next) => {
    const token = /^Bearer ([^\s]+)$/.exec(
      c.req.header("authorization") ?? "",
    )?.[1];
    const grant =
      token && inbound.admit(token, sender(c.req.header("x-raphie-runtime")));
    if (!grant)
      return c.json(
        { error: "Unrecognized link.", code: LINK_UNRECOGNIZED },
        401,
      );
    c.set("grant", grant);
    await next();
  });
  return app
    .get("/bots", (c) => c.json(inbound.directory()))
    .delete("/self", (c) => {
      inbound.revoke(c.get("grant").id);
      return c.json({ ok: true });
    })
    .post(
      "/bots/:botId/handoffs",
      limitBody(64 * 1024),
      jsonInput(submission),
      async (c) =>
        c.json(
          await inbound.submit(
            c.get("grant"),
            c.req.param("botId"),
            c.req.valid("json"),
          ),
        ),
    )
    .get("/bots/:botId/turns/:turnId", async (c) => {
      const turn = await inbound.turn(
        c.get("grant"),
        c.req.param("botId"),
        c.req.param("turnId"),
      );
      return turn ? c.json(turn) : c.json({ error: "Turn not found." }, 404);
    })
    .get("/bots/:botId/sessions/:sessionId/waiting", async (c) =>
      c.json({
        waiting: await inbound.waiting(
          c.get("grant"),
          c.req.param("botId"),
          c.req.param("sessionId"),
        ),
      }),
    )
    .post("/bots/:botId/sessions/:sessionId/stop", async (c) => {
      await inbound.stop(
        c.get("grant"),
        c.req.param("botId"),
        c.req.param("sessionId"),
      );
      return c.json({ ok: true });
    })
    .get("/bots/:botId/sessions/:sessionId/transcript", async (c) => {
      const turns = await inbound.transcript(
        c.get("grant"),
        c.req.param("botId"),
        c.req.param("sessionId"),
      );
      return turns
        ? c.json({ turns })
        : c.json({ error: "Session not found." }, 404);
    });
}
