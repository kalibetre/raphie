import { Hono } from "hono";
import { z } from "zod";

import {
  jsonInput,
  limitBody,
} from "../../../../infrastructure/http/validation.ts";
import type { InstallSettingsStore } from "../../infrastructure/install-settings.ts";

/** The install's own settings, which belong to no bot. */
export function installRoutes(settings: InstallSettingsStore) {
  return new Hono()
    .get("/", (c) => c.json(settings.read()))
    .post(
      "/",
      limitBody(1024),
      jsonInput(
        z.object({ telemetryEnabled: z.boolean().optional() }).strict(),
      ),
      (c) => c.json(settings.update(c.req.valid("json"))),
    );
}
