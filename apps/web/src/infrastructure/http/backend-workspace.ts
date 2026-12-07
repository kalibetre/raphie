import { QueryClient } from "@tanstack/react-query";

import { api, ApiError } from "./api-client";
import { redirectToSignIn, sessionEnded } from "./session";

/** Routes of the install as a whole, which belong to no bot. */
const INSTALL_PATHS = [
  "/api/bots",
  "/api/web/",
  "/api/owner",
  "/api/install",
  "/api/diagnostics/",
];

/** A retired workspace can never issue commands against a newly selected backend. */
export class BackendWorkspace {
  readonly queries = new QueryClient({
    defaultOptions: { queries: { retry: 1, staleTime: 1000 } },
  });
  private readonly lifetime = new AbortController();
  private readonly observations = new Set<() => void>();

  /** The bot this workspace speaks for; none for the install as a whole. */
  readonly botId: string;

  constructor(
    readonly url: string,
    botId = "",
  ) {
    this.botId = botId;
  }

  private scopedPath(path: string) {
    if (!this.botId || INSTALL_PATHS.some((prefix) => path.startsWith(prefix)))
      return path;
    if (!path.startsWith("/api/"))
      throw new Error("Bot requests must use the runtime API.");
    return `/api/bots/${encodeURIComponent(this.botId)}${path.slice(4)}`;
  }

  readonly api = async <T>(
    path: string,
    data?: unknown,
    method?: string | AbortSignal,
  ): Promise<T> => {
    this.assertActive();
    const result = await api<T>(
      this.scopedPath(path),
      data,
      this.lifetime.signal,
      this.url || undefined,
      typeof method === "string" ? method : undefined,
    );
    // Even a response already queued before abort must not resume an old action.
    this.assertActive();
    return result;
  };

  /** Binary downloads retain the same bot/backend scope and cancellation as JSON reads. */
  readonly download = async (path: string): Promise<Blob> => {
    this.assertActive();
    const response = await fetch(this.scopedPath(path), {
      signal: this.lifetime.signal,
      headers: this.url ? { "x-raphie-backend": this.url } : {},
    });
    if (!response.ok) {
      const result = await response.json();
      this.assertActive();
      if (response.status === 401 && result.code === "unauthenticated")
        redirectToSignIn();
      throw new ApiError(
        result.error ?? "File download failed.",
        response.status,
        result.code ?? "request_failed",
      );
    }
    const blob = await response.blob();
    this.assertActive();
    return blob;
  };

  assertActive() {
    this.lifetime.signal.throwIfAborted();
  }

  observe(
    path: string,
    handlers: {
      open?: () => void;
      error?: () => void;
      message: (event: MessageEvent) => void;
    },
  ) {
    this.assertActive();
    const address = new URL(this.scopedPath(path), "http://localhost");
    if (this.url) address.searchParams.set("_raphie_backend", this.url);
    let events: EventSource | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = 1000;
    let stopped = false;
    const stop = () => {
      stopped = true;
      clearTimeout(retry);
      events?.close();
      this.observations.delete(stop);
    };
    const connect = () => {
      if (stopped || this.lifetime.signal.aborted) return;
      const stream = new EventSource(address.pathname + address.search);
      events = stream;
      const active = () =>
        !stopped && !this.lifetime.signal.aborted && events === stream;
      stream.onopen = () => {
        if (!active()) return;
        retryDelay = 1000;
        handlers.open?.();
      };
      stream.onerror = () => {
        if (!active()) return;
        handlers.error?.();
        // EOF uses native retries, but a non-SSE response (such as a 503
        // during restart) permanently closes EventSource. Replace that one.
        if (stream.readyState === EventSource.CLOSED && retry === undefined) {
          stream.close();
          // A revoked session closes the stream with a 401; do not retry forever.
          void sessionEnded().then((ended) => ended && redirectToSignIn());
          retry = setTimeout(() => {
            retry = undefined;
            connect();
          }, retryDelay);
          retryDelay = Math.min(retryDelay * 2, 15_000);
        }
      };
      stream.onmessage = (event) => {
        if (active()) handlers.message(event);
      };
    };
    this.observations.add(stop);
    connect();
    return stop;
  }

  draftKey(sessionId?: string) {
    const bot = `bot:${this.botId}:`;
    return `raphie:draft:${encodeURIComponent(this.url)}:${bot}${sessionId ?? "new"}`;
  }

  clearBotDrafts() {
    const prefix = this.draftKey("");
    try {
      for (const key of Object.keys(localStorage))
        if (key.startsWith(prefix)) localStorage.removeItem(key);
      localStorage.removeItem(
        `raphie:last-session:${encodeURIComponent(this.url)}:${this.botId}`,
      );
      localStorage.removeItem(`raphie:inspector-open:${this.botId}`);
    } catch {
      // Storage can be disabled; deletion still succeeds on the runtime.
    }
  }

  dispose() {
    this.lifetime.abort(
      new DOMException("The backend workspace changed.", "AbortError"),
    );
    for (const stop of this.observations) stop();
    this.queries.clear();
  }
}
