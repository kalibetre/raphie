import type { AuthService } from "./auth-service.ts";

/** Returned for requests that may continue to the application. */
export type Admission = {
  /** Refreshed session cookies Better Auth wants the browser to store. */
  cookies: string[];
  /** Re-reads the session from the database. Null for public pages. */
  stillValid: (() => Promise<boolean>) | null;
  /** Signed in with a device's token rather than a browser session. */
  native?: boolean;
  /** Which kind of device: the desktop app, or another web host paired
   * with this runtime on behalf of its own signed-in browser. */
  app?: DeviceApp;
};

export type DeviceApp = "desktop" | "web-host";

/** Says which app made a request, for the runtime's records ("approved via
 * desktop app"), and that a device made it. The gateway sets it; a client
 * never can. */
export const APP_HEADER = "x-raphie-app";

/** The routes another runtime reaches with a handoff link's token. */
export const HANDOFF_LINK_ROUTES = "/api/handoff-link/";

/** The name a web host gives itself when it pairs with another runtime. */
export const WEB_HOST_AGENT = "Raphie web host";

/** Which app a device is, from the name it signed in with. */
export const deviceApp = (name: string | undefined): DeviceApp =>
  name === WEB_HOST_AGENT ? "web-host" : "desktop";

/** The request's headers with {@link APP_HEADER} set from the admission alone. */
export function markApp(headers: Headers, admission: Admission) {
  const marked = new Headers(headers);
  marked.delete(APP_HEADER);
  if (admission.native) marked.set(APP_HEADER, admission.app ?? "desktop");
  return marked;
}

const SAFE_METHODS = ["GET", "HEAD"];
const AUTH_BODY_LIMIT = 8 * 1024;
const noStore = { "cache-control": "no-store" };

const json = (
  body: unknown,
  status: number,
  headers: Record<string, string> = {},
) => Response.json(body, { status, headers: { ...noStore, ...headers } });

const isEventStream = (response: Response) =>
  response.body !== null &&
  response.headers
    .get("content-type")
    ?.toLowerCase()
    .startsWith("text/event-stream") === true;

/** Bound input before buffering even when Content-Length is absent or false. */
export async function boundedBody(request: Request): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let result = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return result + decoder.decode();
      size += value.byteLength;
      if (size > AUTH_BODY_LIMIT) {
        await reader.cancel();
        return null;
      }
      result += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * The single front door of the web host. Every request is checked here before
 * the application, runtime proxy or an event stream can see it; the only
 * public surface is the login page, its static assets, and the sign-in and
 * sign-out endpoints. A failure to check is a refusal, never an admission.
 */
export function createGateway(options: {
  service: Pick<
    AuthService,
    | "configured"
    | "handle"
    | "handleDevice"
    | "session"
    | "devices"
    | "revokeDevice"
  >;
  origins: string[];
  /** Loopback listener port for the installation health probe. */
  localPort?: number;
  /** How often an open event stream re-reads its session. */
  streamCheckMs?: number;
}) {
  const { service, origins } = options;
  const hosts = origins.map((origin) => new URL(origin).host);

  function denyUnauthenticated(request: Request, url: URL, locked: boolean) {
    const navigation =
      request.method === "GET" &&
      !url.pathname.startsWith("/api/") &&
      (request.headers.get("sec-fetch-mode") === "navigate" ||
        request.headers.get("accept")?.includes("text/html"));
    if (navigation) {
      const next = encodeURIComponent(url.pathname + url.search);
      return new Response(null, {
        status: 303,
        headers: { ...noStore, location: `/login?next=${next}` },
      });
    }
    return locked
      ? json(
          {
            error:
              "Raphie is locked. Create the administrator with `raphie auth setup`.",
            code: "locked",
          },
          503,
        )
      : json({ error: "Sign in to continue.", code: "unauthenticated" }, 401);
  }

  /** Better Auth only sees what it needs; forwarded-address headers are never trusted. */
  async function signInOrOut(request: Request, url: URL) {
    if (!["POST", "GET"].includes(request.method))
      return json({ error: "Method not allowed." }, 405);
    const text = await boundedBody(request);
    if (text === null) return json({ error: "Request too large." }, 413);
    const headers = new Headers({ "x-forwarded-for": "127.0.0.1" });
    for (const name of ["content-type", "cookie", "origin"]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    const response = await service.handle(
      new Request(url, {
        method: request.method,
        headers,
        ...(request.method === "POST" ? { body: text } : {}),
      }),
    );
    const result = new Response(response.body, response);
    result.headers.set("cache-control", "no-store");
    return result;
  }

  async function nativeDeviceRequest(request: Request, url: URL) {
    if (request.method !== "POST")
      return json({ error: "Method not allowed." }, 405);
    if (
      request.headers.has("origin") ||
      request.headers.has("cookie") ||
      request.headers.has("authorization") ||
      request.headers.has("sec-fetch-site")
    )
      return json(
        { error: "Native requests cannot include browser credentials." },
        403,
      );
    if (
      request.headers
        .get("content-type")
        ?.split(";")[0]
        ?.trim()
        .toLowerCase() !== "application/json"
    )
      return json({ error: "Expected JSON." }, 415);
    if (!service.configured()) return denyUnauthenticated(request, url, true);
    const text = await boundedBody(request);
    if (text === null) return json({ error: "Request too large." }, 413);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return json({ error: "Invalid JSON." }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body))
      return json({ error: "Invalid request." }, 400);
    const allowed = url.pathname.endsWith("/code")
      ? ["client_id"]
      : ["client_id", "device_code", "grant_type"];
    if (Object.keys(body).some((key) => !allowed.includes(key)))
      return json({ error: "Invalid request." }, 400);
    const headers = new Headers({
      "content-type": "application/json",
      "x-forwarded-for": "127.0.0.1",
    });
    const agent = request.headers.get("user-agent");
    if (agent) headers.set("user-agent", agent.slice(0, 256));
    const result = await service.handleDevice(
      new Request(url, { method: "POST", headers, body: text }),
    );
    const response = new Response(result.body, result);
    response.headers.set("cache-control", "no-store");
    return response;
  }

  return {
    /** A Response refuses the request; an Admission lets it continue. */
    async check(request: Request): Promise<Response | Admission> {
      try {
        const url = new URL(request.url);
        const path = url.pathname;
        if (!hosts.includes(url.host)) {
          if (
            path === "/_raphie/health" &&
            request.method === "GET" &&
            ["127.0.0.1", "localhost"].includes(url.hostname) &&
            url.port === String(options.localPort ?? 4320)
          )
            return json(
              { status: service.configured() ? "ready" : "locked" },
              200,
            );
          return new Response("Unrecognized host.", { status: 403 });
        }
        // The listener is loopback HTTP behind an HTTPS proxy. Derive the
        // public scheme from the configured host, never forwarded headers.
        const publicOrigin = origins.find(
          (origin) => new URL(origin).host === url.host,
        )!;
        const publicUrl = new URL(url.pathname + url.search, publicOrigin);
        if (
          path === "/api/auth/device/code" ||
          path === "/api/auth/device/token"
        )
          return await nativeDeviceRequest(request, publicUrl);
        // A device's token reaches the API, and the release the host runs,
        // which the desktop app shows under About.
        const native =
          ((path.startsWith("/api/") && !path.startsWith("/api/auth/")) ||
            (path === "/_raphie/version" && request.method === "GET")) &&
          !request.headers.has("origin") &&
          !request.headers.has("cookie") &&
          !request.headers.has("sec-fetch-site") &&
          /^Bearer [^\s]+$/.test(request.headers.get("authorization") ?? "");
        if (!SAFE_METHODS.includes(request.method)) {
          const origin = request.headers.get("origin");
          if (!native && (!origin || origin !== publicOrigin))
            return json({ error: "Unrecognized request origin." }, 403);
        }
        const configured = service.configured();
        if (path === "/auth/status" && request.method === "GET") {
          const session = configured
            ? await service.session(request.headers, publicOrigin)
            : null;
          return json(
            {
              configured,
              authenticated: session !== null,
              ...(session ? { account: session.account } : {}),
            },
            200,
          );
        }
        if (path === "/_raphie/health" && request.method === "GET")
          return json({ status: configured ? "ready" : "locked" }, 200);
        if (path.startsWith("/api/auth/") || path === "/api/auth") {
          if (
            path === "/api/auth/passkey/generate-register-options" ||
            path === "/api/auth/passkey/verify-registration" ||
            path === "/api/auth/passkey/list-user-passkeys" ||
            path === "/api/auth/passkey/delete-passkey" ||
            path === "/api/auth/authorized-devices" ||
            path === "/api/auth/authorized-devices/revoke" ||
            path === "/api/auth/device" ||
            path === "/api/auth/device/approve" ||
            path === "/api/auth/device/deny"
          ) {
            const site = request.headers.get("sec-fetch-site");
            const suppliedOrigin = request.headers.get("origin");
            if (
              (site && site !== "same-origin" && site !== "none") ||
              (suppliedOrigin && suppliedOrigin !== publicOrigin)
            )
              return json({ error: "Unrecognized request origin." }, 403);
            if (
              request.headers.has("authorization") ||
              !request.headers.has("cookie") ||
              !(await service.session(
                new Headers({ cookie: request.headers.get("cookie")! }),
                publicOrigin,
              ))
            )
              return json({ error: "Sign in to continue." }, 401);
            if (!configured) return denyUnauthenticated(request, url, true);
            if (path.startsWith("/api/auth/passkey/"))
              return await signInOrOut(request, publicUrl);
            if (path === "/api/auth/authorized-devices")
              return request.method === "GET"
                ? json(service.devices(), 200)
                : json({ error: "Method not allowed." }, 405);
            if (path === "/api/auth/authorized-devices/revoke") {
              if (request.method !== "POST")
                return json({ error: "Method not allowed." }, 405);
              const text = await boundedBody(request);
              if (text === null)
                return json({ error: "Request too large." }, 413);
              let body: unknown;
              try {
                body = JSON.parse(text);
              } catch {
                return json({ error: "Invalid JSON." }, 400);
              }
              if (
                !body ||
                typeof body !== "object" ||
                Array.isArray(body) ||
                Object.keys(body).join() !== "id" ||
                typeof (body as { id?: unknown }).id !== "string" ||
                (body as { id: string }).id.length > 128
              )
                return json({ error: "Invalid request." }, 400);
              return service.revokeDevice((body as { id: string }).id)
                ? json({ success: true }, 200)
                : json({ error: "Device not found." }, 404);
            }
            if (path === "/api/auth/device" && request.method === "GET") {
              const codes = url.searchParams.getAll("user_code");
              if (
                codes.length !== 1 ||
                !/^[A-Za-z0-9-]{6,32}$/.test(codes[0]!) ||
                [...url.searchParams.keys()].some((key) => key !== "user_code")
              )
                return json({ error: "Invalid device code." }, 400);
              const headers = new Headers({
                cookie: request.headers.get("cookie")!,
                "x-forwarded-for": "127.0.0.1",
              });
              const result = await service.handle(
                new Request(publicUrl, { headers }),
              );
              const response = new Response(result.body, result);
              response.headers.set("cache-control", "no-store");
              return response;
            }
            if (
              path === "/api/auth/device/approve" ||
              path === "/api/auth/device/deny"
            )
              return await signInOrOut(request, publicUrl);
            return json({ error: "Method not allowed." }, 405);
          }
          if (
            path !== "/api/auth/passkey/generate-authenticate-options" &&
            path !== "/api/auth/passkey/verify-authentication" &&
            path !== "/api/auth/sign-in/email" &&
            path !== "/api/auth/sign-out"
          )
            return json({ error: "Not found." }, 404);
          return configured
            ? await signInOrOut(request, publicUrl)
            : denyUnauthenticated(request, url, true);
        }
        if (
          SAFE_METHODS.includes(request.method) &&
          (path === "/login" || path.startsWith("/assets/"))
        )
          return { cookies: [], stillValid: null };
        if (!configured) return denyUnauthenticated(request, url, true);
        // Another runtime's handoff link. Its runtime checks the token, and
        // nothing but these routes accepts it: everywhere else it is no
        // device's session.
        if (path.startsWith(HANDOFF_LINK_ROUTES))
          return native
            ? { cookies: [], stillValid: null }
            : // The code tells the sending runtime the link itself is refused.
              json(
                { error: "Unrecognized link.", code: "link_unrecognized" },
                401,
              );
        if (request.headers.has("authorization") && !native)
          return json({ error: "Unrecognized credentials." }, 403);
        const session = await service.session(request.headers, publicOrigin);
        if (!session) return denyUnauthenticated(request, url, false);
        return {
          native,
          ...(native ? { app: deviceApp(session.device) } : {}),
          cookies: native ? [] : session.cookies,
          stillValid: async () =>
            (await service.session(request.headers, publicOrigin)) !== null,
        };
      } catch {
        return json(
          { error: "Authentication is unavailable.", code: "auth_unavailable" },
          503,
        );
      }
    },

    /** Applies cookie refreshes and ends event streams whose session was revoked. */
    finish(response: Response, admission: Admission): Response {
      if (!admission.cookies.length && !admission.stillValid) return response;
      const result = new Response(response.body, response);
      for (const cookie of admission.cookies)
        result.headers.append("set-cookie", cookie);
      if (admission.stillValid && isEventStream(response))
        return guardEventStream(
          result,
          admission.stillValid,
          options.streamCheckMs ?? 2000,
        );
      return result;
    },
  };
}

export type Gateway = ReturnType<typeof createGateway>;

/** Stops relaying when the session is revoked, even if the upstream is idle. */
export function guardEventStream(
  response: Response,
  stillValid: () => Promise<boolean>,
  intervalMs: number,
): Response {
  const reader = response.body!.getReader();
  let timer: ReturnType<typeof setInterval> | undefined;
  let finished = false;
  let checking = false;
  let stop = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      stop = () => {
        if (finished) return;
        finished = true;
        clearInterval(timer);
        void reader.cancel().catch(() => {});
        try {
          controller.close();
        } catch {
          /* Already closed by the consumer. */
        }
      };
      timer = setInterval(() => {
        if (checking) return;
        checking = true;
        void stillValid()
          .then((valid) => !valid && stop())
          .catch(stop)
          .finally(() => {
            checking = false;
          });
      }, intervalMs);
    },
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (finished) return;
        if (chunk.done) stop();
        else controller.enqueue(chunk.value);
      } catch {
        stop();
      }
    },
    cancel() {
      finished = true;
      clearInterval(timer);
      return reader.cancel();
    },
  });
  return new Response(body, response);
}
