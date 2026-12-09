import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import { webOrigins } from "../../../../shared/web-origins.ts";
import { BUILT_IN_INSTRUCTIONS } from "../domains/bots/domain/instructions.ts";
import { botRoutes } from "../domains/bots/presentation/http/routes.ts";
import {
  noTraces,
  type TraceReader,
} from "../domains/diagnostics/application/trace-reader.ts";
import { diagnosticsRoutes } from "../domains/diagnostics/presentation/http/routes.ts";
import { handoffLinkAdminRoutes } from "../domains/handoffs/presentation/http/link-admin-routes.ts";
import { handoffLinkRoutes } from "../domains/handoffs/presentation/http/link-routes.ts";
import type { MemoryService } from "../domains/memory/application/ports.ts";
import type { SettingsService } from "../domains/settings/application/ports.ts";
import type { InstallSettingsStore } from "../domains/settings/infrastructure/install-settings.ts";
import { installRoutes } from "../domains/settings/presentation/http/install-routes.ts";
import {
  browserCors,
  localAccess,
} from "../infrastructure/http/local-origin.ts";
import { limitBody } from "../infrastructure/http/validation.ts";
import { InputError } from "../shared/application/input-error.ts";
import {
  noTelemetry,
  type Telemetry,
} from "../shared/application/telemetry.ts";
import { releaseVersion } from "../shared/infrastructure/release-version.ts";
import type { Gateway } from "./agent-runtime.ts";
import { BotHost } from "./bot-host.ts";
import { runtimeRoutes } from "./runtime-http-routes.ts";

/**
 * Serves every bot of `target`, each under `/api/bots/:botId/*`, and the
 * install's own routes. Given one gateway instead, as tests do, it serves
 * that gateway's routes at `/api/*`.
 */
export async function startServer(
  target: BotHost | Gateway,
  options: {
    port?: number;
    discordConfigured?: boolean;
    webOrigin?: string;
    webOrigins?: string[];
    webhook?: (request: Request) => Promise<Response>;
    diagnostics?: TraceReader;
    /** One gateway's settings and memory, when serving only it. */
    settings?: SettingsService;
    memory?: MemoryService;
    install?: InstallSettingsStore;
    telemetry?: Telemetry;
    /** The install's identity, which `/api/runtime` reports. */
    identity?: { id: string; directory: string; kind?: "fixture" };
    /** The release `/api/runtime` reports; this build's own by default. */
    version?: string;
  } = {},
) {
  const bots = target instanceof BotHost ? target : undefined;
  const runtime = target instanceof BotHost ? undefined : target;
  const telemetry = options.telemetry ?? runtime?.telemetry ?? noTelemetry;
  const app = new Hono();
  const version = options.version ?? releaseVersion();
  let port = options.port ?? 4315;
  app.use("*", async (c, next) => {
    // Polling telemetry must not create a feedback stream of diagnostic spans,
    // whichever bot's routes the poll goes through.
    if (/^\/api\/diagnostics\//.test(c.req.path)) return next();
    // One server fronts every bot: a request belongs to the bot it addresses.
    const addressed = /^\/api\/bots\/([a-z0-9-]{1,64})\//.exec(c.req.path)?.[1];
    return telemetry.run(
      "http.request",
      {
        "http.method": c.req.method,
        ...(addressed ? { "bot.id": addressed } : {}),
      },
      async (annotate) => {
        await next();
        annotate({
          "http.route": c.req.routePath,
          "http.status_code": c.res.status,
        });
      },
    );
  });
  app.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
      },
    }),
  );
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.onError((error, c) =>
    c.json(
      {
        code: error instanceof InputError ? error.code : "invalid_request",
        error:
          error instanceof InputError
            ? error.message
            : error instanceof HTTPException
              ? error.message
              : "Request failed. Check the request and try again.",
      },
      (error instanceof InputError || error instanceof HTTPException
        ? error.status
        : 400) as ContentfulStatusCode,
    ),
  );
  if (options.webhook) {
    const webhook = options.webhook;
    app.post("/webhooks/discord", limitBody(1024 * 1024), async (c) =>
      webhook(new Request(c.req.raw, { body: await c.req.arrayBuffer() })),
    );
  }
  app.use(
    "*",
    localAccess(
      () => port,
      options.webOrigins ??
        (options.webOrigin ? webOrigins(options.webOrigin) : []),
    ),
    browserCors(
      options.webOrigins ??
        (options.webOrigin ? webOrigins(options.webOrigin) : []),
    ),
  );
  app.get("/", (c) =>
    c.json({
      service: "Raphie runtime",
      web: options.webOrigin ?? "http://127.0.0.1:4320",
    }),
  );
  // One trace store serves the whole install.
  app.route(
    "/api/diagnostics",
    diagnosticsRoutes(options.diagnostics ?? noTraces),
  );
  if (options.install)
    app.route("/api/install", installRoutes(options.install));
  if (bots) {
    // Whether the runtime answers, and for which install: `raphie status`,
    // the service's health check and the desktop app ask it.
    app.get("/api/runtime", (c) =>
      c.json({
        ...(options.identity ? { identity: options.identity } : {}),
        ...(options.install ? { name: options.install.name } : {}),
        version,
        builtInInstructions: BUILT_IN_INSTRUCTIONS,
      }),
    );
    if (bots.links) {
      app.route(
        "/api/runtime/handoff-links",
        handoffLinkAdminRoutes(bots.links),
      );
      // Reached by another runtime with a link token; the web host lets that
      // token through to these routes alone.
      app.route("/api/handoff-link/v1", handoffLinkRoutes(bots.inbound()));
    }
    app.route("/api/bots", botRoutes(bots));
    // Cached routes must not keep a deleted bot's closed runtime alive.
    const scoped = new WeakMap<
      ReturnType<BotHost["runtime"]>,
      ReturnType<typeof runtimeRoutes>
    >();
    app.all("/api/bots/:botId/*", async (c) => {
      const id = c.req.param("botId");
      const bot = bots.runtime(id);
      let routes = scoped.get(bot);
      if (!routes) {
        routes = runtimeRoutes(bot.gateway, bot);
        scoped.set(bot, routes);
      }
      const url = new URL(c.req.url);
      url.pathname = `/api/${c.req.path.split("/").slice(4).join("/")}`;
      return routes.fetch(new Request(url, c.req.raw));
    });
  }
  if (runtime) app.route("/", runtimeRoutes(runtime, options));
  app.notFound((c) => c.json({ error: "Not found." }, 404));

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    // SSE viewers can remain idle while durable work waits for an approval.
    idleTimeout: 0,
    maxRequestBodySize: 4 * 8 * 1024 * 1024 + 64 * 1024,
    fetch: app.fetch,
  });
  port = server.port!;
  return {
    server,
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      await server.stop(true);
    },
  };
}

export { snapshot } from "../infrastructure/pi/workspace-snapshot.ts";
