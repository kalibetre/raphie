import { QueryClient } from "@tanstack/react-query";

import { api, ApiError } from "./api-client";
import { redirectToSignIn, sessionEnded } from "./session";

/** Routes of the install as a whole, which belong to no bot. */
const INSTALL_PATHS = [
  "/api/bots",
  "/api/web/",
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

  /**
   * The paired runtime this workspace reaches through this web host, by
   * its id; empty for the runtime behind this host.
   */
  readonly runtime: string;

  constructor(
    readonly url: string,
    botId = "",
    runtime = "",
  ) {
    this.botId = botId;
    this.runtime = runtime;
  }

  /**
   * Where this workspace's browser storage belongs: the runtime's address
   * for this host's own, the paired runtime's id for another, so two bots
   * with one id on different runtimes never share a draft.
   */
  get home() {
    return this.runtime ? `runtime:${this.runtime}` : this.url;
  }

  private readonly others = new Map<string, BackendWorkspace>();

  /**
   * The paired runtime `id`, reached through this host, for its bots as a
   * whole; kept while this workspace lives, and retired with it.
   */
  paired(id: string) {
    if (!id) return this;
    let other = this.others.get(id);
    if (!other) {
      other = new BackendWorkspace(this.url, "", id);
      this.others.set(id, other);
    }
    return other;
  }

  /** The same runtime, scoped to one of its bots, or to none. */
  scoped(botId: string) {
    return new BackendWorkspace(this.url, botId, this.runtime);
  }

  private scopedPath(path: string) {
    // This host's own routes stay here, whichever runtime this speaks for.
    if (path.startsWith("/api/web/")) return path;
    const scoped =
      !this.botId || INSTALL_PATHS.some((prefix) => path.startsWith(prefix))
        ? path
        : this.botPath(path);
    return this.runtime
      ? `/api/web/runtimes/${encodeURIComponent(this.runtime)}${scoped}`
      : scoped;
  }

  private botPath(path: string) {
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
    return `raphie:draft:${encodeURIComponent(this.home)}:${bot}${sessionId ?? "new"}`;
  }

  clearBotDrafts() {
    const prefix = this.draftKey("");
    try {
      for (const key of Object.keys(localStorage))
        if (key.startsWith(prefix)) localStorage.removeItem(key);
      localStorage.removeItem(
        `raphie:last-session:${encodeURIComponent(this.home)}:${this.botId}`,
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
    for (const other of this.others.values()) other.dispose();
  }
}
