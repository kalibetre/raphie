import { Hono } from "hono";
import { z } from "zod";

import {
  jsonInput,
  limitBody,
} from "../../../../infrastructure/http/validation.ts";
import type { HandoffLinks } from "../../infrastructure/handoff-links.ts";

const runtime = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9-]{8,128}$/),
    name: z.string().trim().min(1).max(80),
  })
  .strict();

/**
 * The owner's routes for handoff links, at `/api/runtime/handoff-links`: the
 * links this runtime holds and the ones it granted.
 */
export function handoffLinkAdminRoutes(links: HandoffLinks) {
  return new Hono()
    .get("/", (c) => c.json(links.view()))
    .post(
      "/grants",
      limitBody(4 * 1024),
      jsonInput(z.object({ runtime }).strict()),
      (c) => c.json(links.grant(c.req.valid("json").runtime)),
    )
    .delete("/grants/:id", (c) => {
      links.revokeGrant(c.req.param("id"));
      return c.json({ ok: true });
    })
    .post(
      "/",
      limitBody(4 * 1024),
      jsonInput(
        z
          .object({
            address: z.string().min(1).max(512),
            token: z.string().min(1).max(512),
          })
          .strict(),
      ),
      async (c) => c.json(await links.add(c.req.valid("json"))),
    )
    .delete("/:id", async (c) => {
      await links.remove(c.req.param("id"));
      return c.json({ ok: true });
    });
}
