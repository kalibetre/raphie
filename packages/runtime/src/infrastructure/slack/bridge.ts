import { setTimeout as delay } from "node:timers/promises";

import {
  type AttachmentTransport,
  createSlackAdapter,
} from "@chat-adapter/slack";
import { createMemoryState } from "@chat-adapter/state-memory";
import {
  LogLevel,
  SocketModeClient,
  UnrecoverableSocketModeStartError,
} from "@slack/socket-mode";
import type { Message, Thread } from "chat";
import { Chat, ConsoleLogger } from "chat";

import type { ChannelServices } from "../../application/channels/ports.ts";
import { createDeliveryWorker } from "../../domains/delivery/application/worker.ts";
import { InputError } from "../../shared/application/input-error.ts";
import { receiveFiles } from "../chat-sdk/attachments.ts";
import { ASK_ACTION } from "../chat-sdk/cards.ts";
import {
  chatSdkRenderer,
  decodeChatSdkOperation,
} from "../chat-sdk/delivery.ts";
import { forwarded } from "./forwarded.ts";

type FetchRequest = (
  ...args: Parameters<typeof fetch>
) => ReturnType<typeof fetch>;

export type SlackIdentity = {
  /** Stable across token rotation: the workspace and the bot user. */
  connectionId: string;
  teamName: string;
  botUserId: string;
  /** The Slack app the bot belongs to, when Slack reports it. */
  appId?: string;
};

const APP_ID = /^A[A-Z0-9]{2,32}$/;

/**
 * The Slack app an app-level token belongs to. Slack writes it into the
 * token itself: `xapp-<version>-<app ID>-<number>-<secret>`.
 */
export function slackAppId(appToken: string) {
  const id = /^xapp-\d+-(A[A-Z0-9]{2,32})-/.exec(appToken)?.[1];
  return id && APP_ID.test(id) ? id : undefined;
}

/** Discover the workspace, bot user and Slack app behind a bot token. */
export async function resolveSlackIdentity(
  botToken: string,
  lookup: FetchRequest = fetch,
): Promise<SlackIdentity> {
  const response = await lookup("https://slack.com/api/auth.test", {
    method: "POST",
    headers: { Authorization: `Bearer ${botToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("Slack identity lookup failed.");
  const result = (await response.json()) as {
    ok?: boolean;
    team_id?: unknown;
    team?: unknown;
    user_id?: unknown;
    bot_id?: unknown;
    app_id?: unknown;
  };
  if (
    !result.ok ||
    typeof result.team_id !== "string" ||
    !/^[TE][A-Z0-9]{2,32}$/.test(result.team_id) ||
    typeof result.user_id !== "string" ||
    !/^[UW][A-Z0-9]{2,32}$/.test(result.user_id)
  )
    throw new Error("Invalid Slack identity.");
  let appId =
    typeof result.app_id === "string" && APP_ID.test(result.app_id)
      ? result.app_id
      : undefined;
  // auth.test may leave the app out; the bot's own record names it.
  if (!appId && typeof result.bot_id === "string")
    appId = await lookup(
      `https://slack.com/api/bots.info?bot=${encodeURIComponent(result.bot_id)}`,
      {
        headers: { Authorization: `Bearer ${botToken}` },
        signal: AbortSignal.timeout(15_000),
      },
    )
      .then((reply) => reply.json() as Promise<{ bot?: { app_id?: unknown } }>)
      .then(({ bot }) =>
        typeof bot?.app_id === "string" && APP_ID.test(bot.app_id)
          ? bot.app_id
          : undefined,
      )
      .catch(() => undefined);
  return {
    connectionId: `slack:${result.team_id}:${result.user_id}`,
    teamName: typeof result.team === "string" ? result.team : "",
    botUserId: result.user_id,
    ...(appId ? { appId } : {}),
  };
}

/** The same policy gates messages and button presses, as for Discord. */
export function slackAuthorized(
  userId: string,
  allowedUserIds: string[],
  channel: string,
  channelId?: string,
) {
  return (
    allowedUserIds.includes(userId) && (!channelId || channel === channelId)
  );
}

export type SlackBridgeConfig = {
  botToken: string;
  appToken: string;
  connectionId: string;
  botUserId: string;
  allowedUserIds: string[];
  channelId?: string;
  /** Threads the bot followed before: it follows them again on connecting. */
  followed?: string[];
  /** Called when the bot starts following a thread, to keep it across restarts. */
  onFollow?: (threadId: string) => void;
  /** Called whenever the Socket Mode connection opens, drops or is refused. */
  onState?: (state: SlackConnectionState) => void;
  /** Tests point the Web API and Socket Mode handshake at a fixture. */
  apiUrl?: string;
  /** Tests shorten the waits between connection attempts. */
  retry?: { firstMs: number; maxMs: number };
  /**
   * Tests serve shared files from the fixture: the adapter's own transport
   * only reaches public addresses.
   */
  fileTransport?: AttachmentTransport;
};

/**
 * `reconnecting` until Slack accepts the connection and after it drops;
 * `rejected` once Slack refuses the app-level token, which retrying won't fix.
 */
export type SlackConnectionState = "connected" | "reconnecting" | "rejected";

/** Slack refused the app-level token: revoked, wrong kind, or app removed. */
const isRejected = (error: unknown) => {
  const code = (error as { data?: { error?: unknown } })?.data?.error;
  return (
    typeof code === "string" &&
    (Object.values(UnrecoverableSocketModeStartError) as string[]).includes(
      code,
    )
  );
};

/** The wait before the next attempt: doubling, capped, with ±20% jitter. */
export function slackRetryDelay(
  failures: number,
  { firstMs, maxMs }: { firstMs: number; maxMs: number },
  random = Math.random,
) {
  const base = Math.min(maxMs, firstMs * 2 ** Math.max(0, failures - 1));
  return Math.round(base * (0.8 + random() * 0.4));
}

/** A connection that stayed up this long was healthy: the next drop retries at once. */
const HEALTHY_MS = 30_000;

/** Slack's SDK logs at every level, including message content; keep it quiet. */
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  setLevel() {},
  getLevel: () => LogLevel.ERROR,
  setName() {},
};

/**
 * Slack through Socket Mode: the runtime opens an outbound WebSocket, so it
 * needs no public URL. Slack's `markdown_text` takes up to 12,000 characters.
 *
 * The bridge holds the Socket Mode connection itself, rather than leaving it
 * to the adapter, so that it reconnects on its own terms: the SDK's waits
 * grow without limit (hours after a long outage), while this retries at most
 * 30 seconds apart. Events reach the adapter through its documented path for
 * forwarded Socket Mode events.
 */
export function createSlackBridge(
  app: ChannelServices,
  config: SlackBridgeConfig,
) {
  // SDK info logs include message content; keep it out of service logs.
  const logger = new ConsoleLogger("silent");
  // Authenticates events handed to the adapter; it never leaves the process.
  const forwarding = crypto.randomUUID();
  const adapter = createSlackAdapter({
    // Webhook mode: the adapter opens no socket of its own.
    mode: "webhook",
    botToken: config.botToken,
    appToken: config.appToken,
    botUserId: config.botUserId,
    socketForwardingSecret: forwarding,
    // Raphie has no Slack webhook; refuse any HTTP request that reaches one.
    webhookVerifier: () => false,
    ...(config.apiUrl ? { apiUrl: config.apiUrl } : {}),
    ...(config.fileTransport ? { fileTransport: config.fileTransport } : {}),
    logger,
  });
  const state = createMemoryState();
  const chat = new Chat({
    userName: "raphie",
    adapters: { slack: adapter },
    state,
    logger,
    concurrency: "concurrent",
  });
  // Set once the bridge is closed. A connection still being opened when it
  // closes may finish later; nothing it delivers is handled.
  let closed = false;
  const authorized = (userId: string, threadId: string) =>
    slackAuthorized(
      userId,
      config.allowedUserIds,
      adapter.decodeThreadId(threadId).channel,
      config.channelId,
    );
  /**
   * A button press names the card's own timestamp as its thread when the card
   * is not in a thread, but the card was posted to the conversation's top
   * level. Rebuild the conversation the card was sent to from the payload.
   */
  const pressedIn = (event: { threadId: string; raw: unknown }) => {
    const raw = event.raw as {
      message?: { thread_ts?: string };
      container?: { thread_ts?: string };
    };
    return adapter.encodeThreadId({
      channel: adapter.decodeThreadId(event.threadId).channel,
      threadTs: raw?.message?.thread_ts ?? raw?.container?.thread_ts ?? "",
    });
  };
  const mention = new RegExp(`^\\s*<@${config.botUserId}(?:\\|[^>]*)?>`);

  /**
   * The adapter renders the bot's @mention as its display name, which may
   * contain spaces; strip exactly that, never the first word of the prompt.
   */
  async function promptText(message: Message) {
    const raw = (message.raw as { text?: string } | undefined)?.text ?? "";
    if (!mention.test(raw)) return message.text.trim();
    const name = (await adapter.getUser(config.botUserId))?.userName;
    for (const rendered of [name, config.botUserId])
      if (rendered && message.text.startsWith(`@${rendered}`))
        return message.text.slice(rendered.length + 1).trim();
    return message.text.trim();
  }

  const establish = (
    threadId: string,
    userId: string,
    message?: { messageId?: string },
  ) =>
    app.actors.establish(
      "slack",
      threadId,
      config.connectionId,
      userId,
      message,
    );

  chat.onSlashCommand("/home", async (event) => {
    if (closed) return;
    let reply: string;
    try {
      // A command arrives for the channel, not a thread: home is its top level.
      const channel = adapter.decodeThreadId(event.channel.id).channel;
      const threadId = adapter.encodeThreadId({ channel, threadTs: "" });
      const raw = event.raw as { trigger_id?: unknown } | undefined;
      if (event.user.isBot || !authorized(event.user.userId, threadId))
        throw new InputError(
          "You are not authorized to set home in this conversation.",
          403,
        );
      if (typeof raw?.trigger_id !== "string" || !raw.trigger_id)
        throw new InputError(
          "This command has no verified interaction identity.",
          403,
        );
      await app.home.setCurrent(
        establish(threadId, event.user.userId),
        raw.trigger_id,
      );
      reply = "This conversation is now this bot’s home for scheduled updates.";
    } catch (error) {
      reply =
        error instanceof InputError
          ? error.message
          : "I could not set the home channel. Please try again.";
    }
    await event.channel
      .postEphemeral(event.user, { raw: reply }, { fallbackToDM: false })
      .catch(() => console.error("Slack /home confirmation failed."));
  });

  async function receive(thread: Thread, message: Message) {
    if (
      closed ||
      !authorized(message.author.userId, thread.id) ||
      message.author.isBot
    )
      return;
    try {
      // A forwarded message comes as an attachment, not text: it is quoted
      // after the owner's words, and its files come along with theirs.
      const shared = forwarded(message.raw);
      const text = [await promptText(message), shared.text]
        .filter(Boolean)
        .join("\n\n");
      // Images and files come along as uploads, as from the web workspace.
      const attachments = await receiveFiles(
        [
          ...message.attachments,
          ...shared.files.flatMap((file) =>
            file.url_private
              ? [
                  adapter.rehydrateAttachment({
                    type: file.mimetype?.startsWith("image/")
                      ? "image"
                      : "file",
                    url: file.url_private,
                    ...(file.name ? { name: file.name } : {}),
                    ...(file.mimetype ? { mimeType: file.mimetype } : {}),
                    ...(file.size === undefined ? {} : { size: file.size }),
                  }),
                ]
              : [],
          ),
        ],
        app.files,
        "Add the files:read scope to the Slack app, reinstall it to the workspace, and send the file again.",
      );
      // A message timestamp is unique only within its channel.
      const channel = adapter.decodeThreadId(thread.id).channel;
      await app.sessions.submit(
        establish(thread.id, message.author.userId, { messageId: message.id }),
        {
          eventId: `${channel}:${message.id}`,
          text,
          ...(attachments.length ? { attachments } : {}),
        },
      );
      // Later replies in a channel thread reach the bot without another @mention.
      if (message.isMention && !adapter.isDM(thread.id))
        await thread
          .subscribe()
          .then(() => config.onFollow?.(thread.id))
          .catch(() => {});
    } catch (error) {
      const text =
        error instanceof InputError
          ? error.message
          : "I could not accept that message. Please try again.";
      await adapter.postMessage(thread.id, { raw: text }).catch(() => {
        console.error("Slack message error notification failed.");
      });
    }
  }

  chat.onNewMention(receive);
  chat.onDirectMessage(receive);
  chat.onSubscribedMessage(receive);
  chat.onAction([ASK_ACTION], async (event) => {
    if (
      closed ||
      !authorized(event.user.userId, event.threadId) ||
      !event.value
    )
      return;
    const threadId = pressedIn(event);
    const [id, choice] = event.value.split(":");
    const who = establish(threadId, event.user.userId);
    // A settled question keeps its first answer; a refused press changes nothing.
    await app.asks
      .answer(
        id ?? "",
        { choice: Number(choice) },
        who.subject,
        who.source,
        undefined,
        {
          threadId,
          connectionId: config.connectionId,
          userId: event.user.userId,
        },
      )
      .catch(() => {});
  });
  chat.onAction(
    ["raphie-tool-approve", "raphie-tool-reject"],
    async (event) => {
      if (
        closed ||
        !authorized(event.user.userId, event.threadId) ||
        !event.value
      )
        return;
      await app.sessions.decide(
        establish(pressedIn(event), event.user.userId),
        event.value,
        event.actionId === "raphie-tool-approve" ? "approved" : "rejected",
      );
    },
  );

  const flush = createDeliveryWorker(
    app.deliveries.forConnection(config.connectionId),
    chatSdkRenderer(app.files, { chunk: 10_000, format: "markdown" }),
    async (payload) => {
      const operation = await decodeChatSdkOperation(payload, app.files);
      const message = operation.messageId
        ? await adapter.editMessage(
            operation.threadId,
            operation.messageId,
            operation.message,
          )
        : await adapter.postMessage(operation.threadId, operation.message);
      return message.id;
    },
    app.telemetry,
  );

  const socket = new SocketModeClient({
    appToken: config.appToken,
    logger: silent,
    // The loop below reconnects; the SDK's own waits grow without limit.
    autoReconnectEnabled: false,
    clientOptions: {
      ...(config.apiUrl ? { slackApiUrl: config.apiUrl } : {}),
      // One try per attempt, so the loop sets every wait and sees every failure.
      retryConfig: { retries: 0 },
      timeout: 10_000,
    },
  });

  /** One Socket Mode envelope, as the SDK emits it. */
  type Envelope = {
    ack: () => Promise<void>;
    body: unknown;
    type: string;
    retry_num?: number;
  };

  async function forward({ ack, body, type, retry_num }: Envelope) {
    if (closed) return;
    // Acknowledged first, as the adapter does for forwarded events: a slow
    // turn must not make Slack deliver the event again.
    await ack().catch(() => {});
    const forwarded = new Request("http://slack.socket/events", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-slack-socket-token": forwarding,
      },
      body: JSON.stringify({
        type: "socket_event",
        eventType: type,
        body,
        retryNum: retry_num,
        timestamp: Date.now(),
      }),
    });
    await adapter.handleWebhook(forwarded).catch(() => {
      console.error("Slack event could not be handled.");
    });
  }

  socket.on("slack_event", (envelope: Envelope) => void forward(envelope));

  // Wakes the loop early: on close, or when a live connection drops.
  let wake = new AbortController();
  socket.on("disconnected", () => wake.abort());

  const log = (text: string) =>
    console.error(`${new Date().toISOString()} Slack ${text}`);

  /**
   * Keeps the Socket Mode connection open until close: each attempt asks
   * Slack for a socket URL once, and a failure waits 1s, doubling to 30s.
   * Resolves the first time Slack accepts; rejects if Slack refuses the token.
   */
  function hold(retry = config.retry ?? { firstMs: 1000, maxMs: 30_000 }) {
    const first = Promise.withResolvers<void>();
    const report = (next: SlackConnectionState) => config.onState?.(next);
    void (async () => {
      let failures = 0;
      let everConnected = false;
      while (!closed) {
        const dropped = wake.signal;
        let since: number | undefined;
        try {
          await socket.start();
          // An attempt that finishes after close is shut again.
          if (closed) {
            await socket.disconnect().catch(() => {});
            return;
          }
          since = Date.now();
          if (everConnected) log("reconnected.");
          everConnected = true;
          report("connected");
          first.resolve();
          // Until the socket drops (Slack's ping check ends a dead one) or close.
          if (!dropped.aborted)
            await new Promise((resolve) =>
              dropped.addEventListener("abort", resolve, { once: true }),
            );
        } catch (error) {
          if (closed) return;
          if (isRejected(error)) {
            log("refused the app-level token; save new tokens to reconnect.");
            report("rejected");
            first.reject(error);
            return;
          }
        }
        if (closed) return;
        wake = new AbortController();
        report("reconnecting");
        if (since !== undefined) log("connection dropped; reconnecting.");
        // A drop after a healthy connection (Slack recycles them) retries at
        // once; one that Slack ends straight away keeps backing off.
        if (since !== undefined && Date.now() - since >= HEALTHY_MS) {
          failures = 0;
          continue;
        }
        failures++;
        await delay(slackRetryDelay(failures, retry), undefined, {
          signal: wake.signal,
        }).catch(() => {});
      }
    })();
    return first.promise;
  }

  /**
   * Opens the Socket Mode connection and keeps it open. Resolves once Slack
   * first accepts it; an unreachable Slack is retried for as long as the
   * bridge lives, so callers never block startup on this.
   */
  async function connect() {
    // Follow the remembered threads before any event can arrive.
    await state.connect();
    await Promise.all((config.followed ?? []).map((id) => state.subscribe(id)));
    await chat.initialize();
    if (closed) return;
    await hold();
  }

  async function close() {
    closed = true;
    wake.abort();
    await socket.disconnect().catch(() => {});
    await chat.shutdown().catch(() => {});
  }

  return { adapter, chat, flush, connect, close };
}
