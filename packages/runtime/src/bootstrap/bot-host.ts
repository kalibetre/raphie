import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { createModels } from "@earendil-works/pi-ai/models";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import type {
  CreateBotProfile,
  HandoffGrant,
  LinkDirectory,
  RuntimeRef,
  SaveOwnerProfile,
  UpdateBotProfile,
} from "@raphie/contracts";

import type { BotProfiles } from "../domains/bots/application/ports.ts";
import { BotProfileStore } from "../domains/bots/infrastructure/bot-profiles.ts";
import { moveDefaultBot } from "../domains/bots/infrastructure/default-bot-move.ts";
import { createSelfTools } from "../domains/bots/infrastructure/self-tools.ts";
import {
  BotChannels,
  DiscordApplications,
} from "../domains/channels/infrastructure/bot-channels.ts";
import {
  BotSlack,
  SlackConnections,
} from "../domains/channels/infrastructure/bot-slack.ts";
import {
  BotTelegram,
  TelegramConnections,
  type TelegramOptions,
} from "../domains/channels/infrastructure/bot-telegram.ts";
import { MAX_LINKED_TASKS_PER_BOT } from "../domains/handoffs/domain/handoff.ts";
import {
  BotHandoffs,
  type HandoffPeers,
  type PeerProfile,
} from "../domains/handoffs/infrastructure/bot-handoffs.ts";
import { HandoffLinks } from "../domains/handoffs/infrastructure/handoff-links.ts";
import { createHandoffTools } from "../domains/handoffs/infrastructure/handoff-tools.ts";
import type {
  InboundHandoffs,
  LinkedTurn,
} from "../domains/handoffs/presentation/http/link-routes.ts";
import type { MemoryService } from "../domains/memory/application/ports.ts";
import { RuntimeMemory } from "../domains/memory/infrastructure/runtime-memory.ts";
import { BotJobs } from "../domains/schedules/infrastructure/bot-jobs.ts";
import { createScheduleTools } from "../domains/schedules/infrastructure/schedule-tools.ts";
import type { SettingsService } from "../domains/settings/application/ports.ts";
import { BotMcp } from "../domains/settings/infrastructure/bot-mcp.ts";
import type { CredentialKeyStore } from "../domains/settings/infrastructure/credential-cipher.ts";
import type { InstallSettingsStore } from "../domains/settings/infrastructure/install-settings.ts";
import { BackendSettings } from "../domains/settings/infrastructure/runtime-settings.ts";
import { webSearchRoute } from "../domains/web/infrastructure/web-search-tools.ts";
import { ContainerWorkspace } from "../domains/workspaces/infrastructure/container-workspace.ts";
import { InputError } from "../shared/application/input-error.ts";
import {
  botTelemetry,
  type Telemetry,
} from "../shared/application/telemetry.ts";
import { Gateway } from "./agent-runtime.ts";

export type BotRuntime = {
  gateway: Gateway;
  settings?: SettingsService;
  memory?: MemoryService;
  mcp?: BotMcp;
  jobs?: BotJobs;
  handoffs?: BotHandoffs;
  channels?: BotChannels;
  slack?: BotSlack;
  telegram?: BotTelegram;
  close(): Promise<void>;
};

type OpenBot = (id: string, directory: string) => Promise<BotRuntime>;

type Automation = {
  keyStore?: CredentialKeyStore;
  telegram?: TelegramOptions;
  /** The process's tracer. Each bot opened here records under its own id. */
  telemetry?: Telemetry;
  /** The model a new bot starts on. */
  defaultModel?: string;
  /** How often a handoff checks the other bot's turn; tests shorten it. */
  handoffPollMs?: number;
  /** How often each handoff link's bot list is refreshed; 0 never, as tests use. */
  handoffLinkRefreshMs?: number;
};

type Install = {
  /** The install's identity, which every bot's runtime reports. */
  identity?: { id: string; directory: string; kind?: "fixture" };
  /** Takes on the telemetry switch the first bot's settings kept, and names the runtime. */
  settings?: Pick<InstallSettingsStore, "adoptTelemetry"> & {
    readonly name?: string;
  };
};

/** One process, separate storage and authorities. Only bootstrap holds every bot. */
export class BotHost implements BotProfiles {
  private readonly profiles: BotProfileStore;
  private readonly runtimes = new Map<string, BotRuntime>();
  private readonly discordApplications = new DiscordApplications();
  private readonly slackConnections = new SlackConnections();
  private readonly telegramConnections = new TelegramConnections();

  private readonly directory: string;
  private readonly openBot: OpenBot;
  private automation?: Automation;
  private install: Install;
  /** The handoff links this runtime holds and granted; only with automation. */
  links?: HandoffLinks;

  private constructor(
    directory: string,
    openBot: OpenBot,
    automation: Automation | undefined,
    install: Install,
  ) {
    this.directory = directory;
    this.openBot = openBot;
    this.automation = automation;
    this.install = install;
    this.profiles = new BotProfileStore(join(directory, "bots.sqlite"));
  }

  static async open(
    directory: string,
    openBot?: OpenBot,
    automation?: Automation,
    install: Install = {},
  ) {
    const host = new BotHost(
      directory,
      openBot ??
        ((id, botDirectory) => openIsolatedBot(id, botDirectory, automation)),
      automation,
      install,
    );
    try {
      for (const id of host.profiles.deletions()) await host.finishDeletion(id);
      await moveDefaultBot(directory, host.profiles, (enabled) =>
        install.settings?.adoptTelemetry(enabled),
      );
      host.profiles.seedFirst();
      if (automation)
        host.links = await HandoffLinks.open({
          path: join(directory, "handoff-links.sqlite"),
          keyStore: automation.keyStore,
          self: () => host.self(),
          onChange: () => host.refreshHandoffs(),
          refreshMs: automation.handoffLinkRefreshMs,
        });
      for (const profile of host.profiles.list()) {
        const botDirectory = join(directory, "bots", profile.id);
        const runtime = await host.attach(
          await host.openBot(profile.id, botDirectory),
          botDirectory,
        );
        await mkdir(join(botDirectory, "workspace"), {
          recursive: true,
          mode: 0o700,
        });
        host.bind(runtime.gateway, profile.id);
        host.runtimes.set(profile.id, runtime);
      }
      // Recover only after every bot's tools, task definitions and identity exist.
      for (const runtime of host.runtimes.values())
        runtime.gateway.harness.resume();
      void host.links?.refresh();
      return host;
    } catch (error) {
      await host.close();
      throw error;
    }
  }

  list() {
    return this.profiles.list();
  }

  /** This runtime, as another runtime or a client names it. */
  self(): RuntimeRef {
    return {
      id: this.install.identity?.id ?? "this-runtime",
      name: this.install.settings?.name ?? "Raphie",
    };
  }

  read(id: string) {
    return this.profiles.read(id);
  }

  history(id: string) {
    return this.profiles.history(id);
  }

  owner(id: string) {
    return this.profiles.owner(id);
  }

  /** The bot reads the owner afresh on its next turn. */
  saveOwner(id: string, input: SaveOwnerProfile) {
    return this.profiles.saveOwner(id, input);
  }

  runtime(id: string) {
    this.profiles.read(id);
    const runtime = this.runtimes.get(id);
    if (!runtime) throw new InputError("Bot is unavailable.", 503);
    return runtime;
  }

  async create({ ownerFrom, ...input }: CreateBotProfile) {
    // Checked first, so a bot that isn't there opens nothing.
    if (
      ownerFrom !== undefined &&
      !this.profiles.list().some((bot) => bot.id === ownerFrom)
    )
      throw new InputError(
        "The bot to copy what it knows about you from is gone. Choose another.",
        400,
      );
    const profile = this.profiles.draft(input);
    const directory = join(this.directory, "bots", profile.id);
    const runtime = await this.attach(
      await this.openBot(profile.id, directory),
      directory,
    );
    try {
      await mkdir(join(directory, "workspace"), {
        recursive: true,
        mode: 0o700,
      });
      this.profiles.insert(profile, ownerFrom);
      this.bind(runtime.gateway, profile.id);
      this.runtimes.set(profile.id, runtime);
      this.refreshHandoffs();
      runtime.gateway.harness.resume();
      return profile;
    } catch (error) {
      await runtime.close();
      throw error;
    }
  }

  async update(id: string, input: UpdateBotProfile) {
    const { gateway } = this.runtime(id);
    return gateway.configurationGate.run(async () => {
      if (
        (await gateway.chats.state()).turns.some((t) => t.status === "pending")
      )
        throw new InputError(
          "Wait for this bot's active turns to finish before editing its personality.",
          409,
        );
      return this.profiles.update(id, input);
    });
  }

  async close() {
    const results = await Promise.allSettled(
      [...this.runtimes.values()].map((runtime) => runtime.close()),
    );
    this.links?.close();
    this.profiles.close();
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
  }

  async delete(id: string, input: { name: string; revision: number }) {
    const runtime = this.runtime(id);
    await runtime.gateway.configurationGate.run(async () => {
      const profile = this.read(id);
      if (profile.revision !== input.revision || profile.name !== input.name)
        throw new InputError(
          "This bot changed. Reload its profile and confirm its current name.",
          409,
        );
      const gateway = runtime.gateway;
      const chats = await gateway.chats.state();
      const files = await gateway.state();
      const tools = await gateway.toolApprovals.state();
      const workspace = await gateway.workspace.info();
      if (
        chats.turns.some((turn) => turn.status === "pending") ||
        files.approvals.some(
          (approval) =>
            approval.status === "pending" ||
            (approval.status === "approved" && approval.completedAt === null),
        ) ||
        tools.approvals.some(
          (approval) =>
            approval.status === "pending" || approval.execution === "running",
        ) ||
        workspace.executions.admitted > 0
      )
        throw new InputError(
          "Finish or cancel this bot's active turns, workspace executions and pending approvals before deleting it.",
          409,
        );
      this.profiles.markDeleting(id);
      gateway.configurationGate.retire();
    });
    try {
      await runtime.close();
      this.runtimes.delete(id);
      this.refreshHandoffs();
      await this.finishDeletion(id);
    } catch {
      throw new InputError(
        "Bot deletion is pending cleanup. Restart Raphie to retry; the bot will not resume work.",
        503,
      );
    }
  }

  private async finishDeletion(id: string) {
    // IDs are host-issued UUIDs. Never turn an untrusted tombstone into a path.
    if (
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)
    )
      throw new Error("Invalid bot deletion identity");
    const directory = join(this.directory, "bots", id);
    await ContainerWorkspace.reapForDeletion(directory);
    await rm(directory, { recursive: true, force: true });
    this.profiles.finishDeletion(id);
  }

  /**
   * Gives bot `id` its profile: read at the start of each turn, and the
   * tools to change its personality, its instructions and the owner's profile when
   * allowed.
   */
  private bind(gateway: Gateway, id: string) {
    gateway.setPersonality(() => this.profiles.read(id));
    gateway.setOwner(() => this.profiles.owner(id));
    gateway.install(
      createSelfTools({
        profile: () => this.profiles.read(id),
        updatePersonality: (personality) =>
          this.profiles.updatePersonality(id, personality),
        updateInstructions: (instructions) =>
          this.profiles.updateInstructions(id, instructions),
        owner: () => this.profiles.owner(id),
        saveOwner: (input) => this.profiles.saveOwner(id, input),
      }),
    );
  }

  /** Whether a bot's default model connection can search the web. */
  private canSearchWeb(id: string) {
    const gateway = this.runtimes.get(id)?.gateway;
    const ref = gateway?.chats.model;
    const model = ref && gateway.models.getModel(ref.provider, ref.modelId);
    return !!model && !!webSearchRoute(model, undefined);
  }

  /** Every bot can hand tasks to every other bot, so each one's offer follows the roster. */
  private refreshHandoffs() {
    for (const runtime of this.runtimes.values()) runtime.handoffs?.refresh();
  }

  /** A bot's profile as another bot, or another runtime, sees it. */
  private profileOf(id: string): PeerProfile {
    const profile = this.profiles.read(id);
    return {
      id: profile.id,
      name: profile.name,
      description: profile.description,
      webSearch: this.canSearchWeb(profile.id),
      connections:
        this.runtimes
          .get(profile.id)
          ?.mcp?.read()
          .filter((connection) => connection.enabled && connection.connected)
          .map((connection) => connection.name) ?? [],
    };
  }

  /** Whether bot `id`'s session waits for an owner approval. */
  private async waitingIn(id: string, sessionId: string) {
    const { gateway } = this.runtime(id);
    const session = (await gateway.chats.state()).conversations.find(
      (item) => item.sessionId === sessionId,
    );
    return (
      !!session &&
      (await gateway.toolApprovals.state()).approvals.some(
        (approval) =>
          approval.conversationId === session.id &&
          approval.status === "pending",
      )
    );
  }

  /** A handed-off session's turns, oldest first, as the bot that sent it reads them. */
  private async transcriptOf(
    id: string,
    sessionId: string,
    handedOffBy: (by: { id: string; runtime?: RuntimeRef }) => boolean,
  ) {
    const state = await this.runtime(id).gateway.chats.state();
    const session = state.conversations.find(
      (item) => item.sessionId === sessionId,
    );
    if (!session?.handedOffBy || !handedOffBy(session.handedOffBy))
      return undefined;
    return state.turns
      .filter((turn) => turn.conversationId === session.id)
      .map((turn) => ({
        from:
          turn.handoff?.kind === "task" ? ("you" as const) : ("owner" as const),
        text: turn.text,
        status: turn.status,
        answer: turn.answer,
      }));
  }

  /** One bot's view of the others: the only path between their separate stores. */
  private peers(botId: string): HandoffPeers {
    const isLocal = (id: string) =>
      this.profiles
        .list()
        .some((profile) => profile.id === id && profile.id !== botId);
    const remote = () => this.links?.bots() ?? [];
    const links = () => {
      if (!this.links) throw new InputError("Bot not found.", 404);
      return this.links;
    };
    const all = (): PeerProfile[] => [
      ...this.profiles
        .list()
        .filter((profile) => profile.id !== botId)
        .map((profile) => this.profileOf(profile.id)),
      ...remote().map((bot) => ({
        ...bot,
        reachable: this.links?.reachable(bot.id) ?? false,
      })),
    ];
    const peer = ({ id, name, runtime }: PeerProfile) => ({
      id,
      name,
      ...(runtime ? { runtime } : {}),
    });
    return {
      self: () => ({ id: botId, name: this.profiles.read(botId).name }),
      others: () => all().map(peer),
      profiles: all,
      // An ID, a name, or a name with its runtime: "Research (homelab)".
      // A name two bots share finds neither.
      find: (key) => {
        const bots = all();
        const byId = bots.find((bot) => bot.id === key);
        if (byId) return peer(byId);
        const wanted = key.trim().toLowerCase();
        const named = bots.filter(
          (bot) =>
            bot.name.toLowerCase() === wanted ||
            (bot.runtime &&
              `${bot.name} (${bot.runtime.name})`.toLowerCase() === wanted),
        );
        return named.length === 1 ? peer(named[0]!) : undefined;
      },
      reachable: (id) => isLocal(id) || !!this.links?.reachable(id),
      submit: (id, input) => {
        if (isLocal(id)) {
          const { gateway } = this.runtime(id);
          return gateway.sessions.submitHandoff(
            gateway.actors.establish("web"),
            input,
          );
        }
        return links().forBot(id, "POST", "/handoffs", input);
      },
      waiting: async (id, sessionId) => {
        if (isLocal(id)) return this.waitingIn(id, sessionId);
        if (!this.links?.has(id)) return false;
        return (
          await this.links.forBot<{ waiting: boolean }>(
            id,
            "GET",
            `/sessions/${encodeURIComponent(sessionId)}/waiting`,
          )
        ).waiting;
      },
      stop: async (id, sessionId) => {
        if (isLocal(id)) {
          await this.runtime(id).gateway.chats.control(sessionId, "stop");
          return;
        }
        await links().forBot(
          id,
          "POST",
          `/sessions/${encodeURIComponent(sessionId)}/stop`,
        );
      },
      turn: async (id, turnId) => {
        if (isLocal(id)) return this.runtime(id).gateway.chats.turn(turnId);
        if (!this.links?.has(id)) return undefined;
        try {
          return await this.links.forBot<LinkedTurn>(
            id,
            "GET",
            `/turns/${encodeURIComponent(turnId)}`,
          );
        } catch (error) {
          if (error instanceof InputError && error.status === 404)
            return undefined;
          throw error;
        }
      },
      // Only a session this bot handed a task to, never another of that
      // bot's conversations.
      transcript: async (id, sessionId) => {
        if (isLocal(id))
          return this.transcriptOf(
            id,
            sessionId,
            (by) => by.id === botId && !by.runtime,
          );
        if (!this.links?.has(id)) return undefined;
        try {
          return (
            await this.links.forBot<{
              turns: Awaited<ReturnType<HandoffPeers["transcript"]>>;
            }>(
              id,
              "GET",
              `/sessions/${encodeURIComponent(sessionId)}/transcript`,
            )
          ).turns;
        } catch (error) {
          if (error instanceof InputError && error.status === 404)
            return undefined;
          throw error;
        }
      },
    };
  }

  /**
   * What this runtime does for runtimes it granted a handoff link: list its
   * bots, and take, follow and stop only the tasks each of them handed off.
   */
  inbound(): InboundHandoffs {
    const links = () => {
      if (!this.links)
        throw new InputError("Handoff links are unavailable.", 503);
      return this.links;
    };
    const bot = (id: string) => {
      if (!this.profiles.list().some((profile) => profile.id === id))
        throw new InputError("Bot not found.", 404);
      return this.runtime(id).gateway;
    };
    // A session the granted runtime's bots handed a task to.
    const session = async (
      grant: HandoffGrant,
      id: string,
      sessionId: string,
    ) => {
      const found = (await bot(id).chats.state()).conversations.find(
        (item) => item.sessionId === sessionId,
      );
      if (found?.handedOffBy?.runtime?.id !== grant.runtime.id)
        throw new InputError("Session not found.", 404);
      return found;
    };
    return {
      admit: (token, from) => this.links?.admit(token, from),
      revoke: (grantId) => links().revokeGrant(grantId),
      directory: (): LinkDirectory => ({
        runtime: this.self(),
        bots: this.profiles.list().map((profile) => {
          const { runtime: _runtime, ...view } = this.profileOf(profile.id);
          return view;
        }),
      }),
      submit: async (grant, id, input) => {
        const gateway = bot(id);
        if (input.sessionId) await session(grant, id, input.sessionId);
        else {
          const state = await gateway.chats.state();
          const theirs = new Set(
            state.conversations
              .filter(
                (item) => item.handedOffBy?.runtime?.id === grant.runtime.id,
              )
              .map((item) => item.id),
          );
          const running = state.turns.filter(
            (turn) =>
              turn.status === "pending" && theirs.has(turn.conversationId),
          ).length;
          // A retried brief that already arrived isn't a new task.
          const again = state.turns.some(
            (turn) => turn.handoff?.id === input.handoff.id,
          );
          if (!again && running >= MAX_LINKED_TASKS_PER_BOT)
            throw new InputError(
              `It already has ${MAX_LINKED_TASKS_PER_BOT} tasks running from ${grant.runtime.name}. Wait for one to finish.`,
              409,
              "busy",
            );
        }
        return gateway.sessions.submitHandoff(gateway.actors.establish("web"), {
          ...input,
          // The runtime is the grant's, whatever the request says.
          handoff: {
            ...input.handoff,
            bot: {
              id: input.handoff.bot.id,
              name: input.handoff.bot.name,
              runtime: grant.runtime,
            },
          },
        });
      },
      turn: async (grant, id, turnId) => {
        const gateway = bot(id);
        const state = await gateway.chats.state();
        const turn = state.turns.find((item) => item.id === turnId);
        const owner =
          turn &&
          state.conversations.find((item) => item.id === turn.conversationId);
        if (owner?.handedOffBy?.runtime?.id !== grant.runtime.id)
          return undefined;
        const progress = await gateway.chats.turn(turnId);
        if (!progress) return undefined;
        const { text: _text, ...rest } = progress as typeof progress & {
          text?: string;
        };
        return rest;
      },
      waiting: async (grant, id, sessionId) => {
        await session(grant, id, sessionId);
        return this.waitingIn(id, sessionId);
      },
      stop: async (grant, id, sessionId) => {
        await session(grant, id, sessionId);
        await bot(id).chats.control(sessionId, "stop");
      },
      transcript: async (grant, id, sessionId) => {
        bot(id);
        return this.transcriptOf(
          id,
          sessionId,
          (by) => by.runtime?.id === grant.runtime.id,
        );
      },
    };
  }

  private async attach(
    runtime: BotRuntime,
    directory: string,
  ): Promise<BotRuntime> {
    const { gateway } = runtime;
    gateway.options.identity =
      this.install.identity ?? gateway.options.identity;
    if (!this.automation) return runtime;
    let mcp: BotMcp | undefined;
    let channels: BotChannels | undefined;
    let slack: BotSlack | undefined;
    let telegram: BotTelegram | undefined;
    try {
      const busy = async () =>
        (await gateway.chats.state()).turns.some((t) => t.status === "pending");
      mcp = await BotMcp.open(join(directory, "mcp.sqlite"), {
        keyStore: this.automation.keyStore,
        gate: gateway.configurationGate,
        busy,
        publish: (tools) => gateway.setMcp(tools),
      });
      channels = await BotChannels.open(
        join(directory, "channels.sqlite"),
        gateway,
        this.automation.keyStore,
        undefined,
        this.discordApplications,
      );
      slack = await BotSlack.open(
        join(directory, "slack.sqlite"),
        gateway,
        this.automation.keyStore,
        undefined,
        this.slackConnections,
      );
      telegram = await BotTelegram.open(
        join(directory, "telegram.sqlite"),
        gateway,
        this.automation.keyStore,
        this.automation.telegram,
        this.telegramConnections,
      );
      gateway.home.available = (address) =>
        !!(
          channels?.acceptsHome(address) ||
          slack?.acceptsHome(address) ||
          telegram?.acceptsHome(address)
        );
      const actor = gateway.actors.establish("web");
      const jobs = BotJobs.open({
        root: gateway.root,
        harness: gateway.harness,
        install: (extension) => gateway.install(extension),
        // A work item's background run is not the bot being busy: a due
        // job still posts in the chat while it runs.
        busy: async () => {
          const { conversations, turns } = await gateway.chats.state();
          const background = new Set(
            conversations.filter((c) => c.work).map((c) => c.id),
          );
          return turns.some(
            (t) => t.status === "pending" && !background.has(t.conversationId),
          );
        },
        submit: (input) => gateway.sessions.submitScheduled(actor, input),
        follow: (tx, itemId, run) => gateway.workRuns.follow(tx, itemId, run),
      });
      const connections = mcp;
      gateway.install(createScheduleTools(jobs));
      const handoffs = BotHandoffs.open({
        root: gateway.root,
        harness: gateway.harness,
        install: (extension) => gateway.install(extension),
        uninstall: (extension) => gateway.uninstall(extension),
        tools: createHandoffTools,
        peers: this.peers(gateway.options.botId!),
        report: (input) => gateway.sessions.submitHandoff(actor, input),
        pollMs: this.automation.handoffPollMs,
      });
      gateway.workRuns.cancelHandoff = (id) => handoffs.cancel(id);
      return {
        ...runtime,
        mcp,
        jobs,
        handoffs,
        channels,
        slack,
        telegram,
        close: async () => {
          try {
            try {
              try {
                await telegram?.close();
              } finally {
                try {
                  await slack?.close();
                } finally {
                  await channels?.close();
                }
              }
            } finally {
              await runtime.close();
            }
          } finally {
            await connections.close();
          }
        },
      };
    } catch (error) {
      await telegram?.close();
      await slack?.close();
      await channels?.close();
      await mcp?.close();
      await runtime.close();
      throw error;
    }
  }
}

/** The model a new bot starts on when the install names none. */
const DEFAULT_MODEL = "anthropic/claude-haiku-5.5";

async function openIsolatedBot(
  botId: string,
  directory: string,
  automation?: Automation,
): Promise<BotRuntime> {
  const telemetry = automation?.telemetry;
  const models = createModels();
  models.setProvider(openrouterProvider());
  const settings = await BackendSettings.open(
    join(directory, "settings.sqlite"),
    {
      models,
      defaultModel: automation?.defaultModel ?? DEFAULT_MODEL,
    },
  );
  let memory: RuntimeMemory | undefined;
  let gateway: Gateway | undefined;
  try {
    memory = new RuntimeMemory(
      join(directory, "memory.sqlite"),
      settings,
      settings.connectionGate,
      botId,
    );
    gateway = await Gateway.open({
      deferResume: true,
      botId,
      directory,
      telemetry: telemetry && botTelemetry(telemetry, botId),
      models,
      model: settings.model,
      memory,
      modelConnectionGate: settings.connectionGate,
    });
    const app = gateway;
    settings.onChange = () => {
      app.chats.model = settings.model;
    };
    memory.isBusy = settings.isBusy = async () =>
      (await app.chats.state()).turns.some((t) => t.status === "pending");
    return {
      gateway,
      settings,
      memory,
      close: async () => {
        try {
          await app.close();
        } finally {
          memory?.close();
          settings.close();
        }
      },
    };
  } catch (error) {
    await gateway?.close();
    memory?.close();
    settings.close();
    throw error;
  }
}
