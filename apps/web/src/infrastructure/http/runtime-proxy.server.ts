import { webOrigins } from "../auth/auth-storage";
import { APP_HEADER, HANDOFF_LINK_ROUTES } from "../auth/gateway";
import { backendAddress } from "./backend-connection.server";
import {
  forwardPairedRuntime,
  handlePairedRuntimes,
} from "./paired-runtime-routes.server";
import { type PairedRuntimes, pairedRuntimes } from "./paired-runtimes.server";

/** This host's own runtime's identity, so it is never paired with itself. */
async function localRuntimeId(base: string) {
  try {
    const response = await fetch(new URL("/api/runtime", base), {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    const info = (await response.json()) as { identity?: { id?: unknown } };
    return typeof info.identity?.id === "string" ? info.identity.id : undefined;
  } catch {
    return undefined;
  }
}

export async function proxyRuntime(request: Request) {
  const incoming = new URL(request.url);
  const origins = webOrigins(
    process.env.RAPHIE_WEB_ORIGIN,
    Number(process.env.RAPHIE_WEB_PORT ?? 4320),
    process.env.RAPHIE_WEB_ALLOWED_ORIGINS,
  );
  const expectedOrigin = origins.find(
    (value) => new URL(value).host === incoming.host,
  );
  if (!expectedOrigin)
    return new Response("Unrecognized host.", { status: 403 });
  const origin = request.headers.get("origin");
  if (origin && origin !== expectedOrigin)
    return new Response("Unrecognized origin.", { status: 403 });
  if (incoming.pathname === "/api/web/connection") {
    if (request.method !== "GET")
      return new Response("Method not allowed.", { status: 405 });
    try {
      return Response.json(
        { url: backendAddress(request) },
        { headers: { "cache-control": "no-store" } },
      );
    } catch {
      return new Response("Invalid local backend address.", { status: 500 });
    }
  }
  // The web host's own routes for runtimes it is paired with.
  const forwarded = incoming.pathname.startsWith("/api/web/runtimes/");
  if (
    forwarded ||
    incoming.pathname === "/api/web/paired-runtimes" ||
    incoming.pathname.startsWith("/api/web/paired-runtimes/")
  ) {
    let runtimes: PairedRuntimes;
    try {
      runtimes = pairedRuntimes();
    } catch {
      return Response.json(
        { error: "Paired runtimes are unavailable." },
        { status: 503 },
      );
    }
    if (forwarded)
      return forwardPairedRuntime(request, incoming.pathname, { runtimes });
    return handlePairedRuntimes(request, incoming.pathname, {
      runtimes,
      origins,
      localRuntime: async () => localRuntimeId(backendAddress(request)),
      localBase: () => backendAddress(request),
    });
  }
  let base: string;
  try {
    base = backendAddress(request);
  } catch {
    return Response.json(
      { error: "Invalid local backend address." },
      { status: 400 },
    );
  }
  // Reject requests from a workspace opened against an earlier runtime configuration.
  const expected =
    request.headers.get("x-raphie-backend") ??
    incoming.searchParams.get("_raphie_backend");
  if (expected && expected !== base)
    return Response.json(
      {
        error: "The backend selection changed. Reconnect to continue.",
        code: "backend_changed",
      },
      { status: 409 },
    );
  incoming.searchParams.delete("_raphie_backend");
  const target = new URL(incoming.pathname + incoming.search, base);
  const headers = new Headers();
  // A handoff link's token goes to the runtime, which checks it; no other
  // route ever receives a credential.
  const link = incoming.pathname.startsWith(HANDOFF_LINK_ROUTES);
  for (const key of [
    "content-type",
    "x-raphie-client",
    "origin",
    APP_HEADER,
    ...(link ? ["authorization", "x-raphie-runtime"] : []),
  ]) {
    const value = request.headers.get(key);
    if (value) headers.set(key, value);
  }
  try {
    const response = await fetch(target, {
      method: request.method,
      redirect: "error",
      headers,
      signal: request.signal,
      ...(request.method !== "GET" && request.method !== "HEAD"
        ? { body: request.body, duplex: "half" }
        : {}),
    } as RequestInit);
    return new Response(response.body, {
      status: response.status,
      headers: response.headers,
    });
  } catch {
    return Response.json(
      { error: "The runtime is unavailable. Please retry." },
      { status: 503 },
    );
  }
}
