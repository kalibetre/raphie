import { MAX_RUNTIME_NAME } from "@raphie/contracts/install";
import { Hono } from "hono";
import { z } from "zod";

import {
  jsonInput,
  limitBody,
} from "../../../../infrastructure/http/validation.ts";
import type { InstallSettingsStore } from "../../infrastructure/install-settings.ts";

/** Counted in code points, as the desktop counts characters. */
const runtimeName = z
  .string()
  .trim()
  .refine(
    (name) => name.length > 0 && Array.from(name).length <= MAX_RUNTIME_NAME,
    `Name the runtime in 1 to ${MAX_RUNTIME_NAME} characters.`,
  );

/** The install's own settings, which belong to no bot. */
export function installRoutes(settings: InstallSettingsStore) {
  return new Hono()
    .get("/", (c) => c.json(settings.read()))
    .post(
      "/",
      limitBody(1024),
      jsonInput(
        z
          .object({
            telemetryEnabled: z.boolean().optional(),
            name: runtimeName.optional(),
          })
          .strict(),
      ),
      (c) => c.json(settings.update(c.req.valid("json"))),
    );
}
