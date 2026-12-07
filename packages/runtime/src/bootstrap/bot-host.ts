import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { createModels } from "@earendil-works/pi-ai/models";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import type {
  CreateBotProfile,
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
import {
  BotHandoffs,
  type HandoffPeers,
} from "../domains/handoffs/infrastructure/bot-handoffs.ts";
import { createHandoffTools } from "../domains/handoffs/infrastructure/handoff-tools.ts";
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
};

type Install = {
  /** The install's identity, which every bot's runtime reports. */
  identity?: { id: string; directory: string; kind?: "fixture" };
  /** Takes on the telemetry switch the first bot's settings kept. */
  settings?: Pick<InstallSettingsStore, "adoptTelemetry">;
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
      return host;
    } catch (error) {
      await host.close();
      throw error;
    }
  }

  list() {
    return this.profiles.list();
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

  /** One bot's view of the others: the only path between their separate stores. */
  private peers(botId: string): HandoffPeers {
    const other = (key: string) => {
      const name = key.trim().toLowerCase();
      return this.profiles
        .list()
        .find(
          (profile) =>
            profile.id !== botId &&
            (profile.id === key || profile.name.toLowerCase() === name),
        );
    };
    return {
      self: () => ({ id: botId, name: this.profiles.read(botId).name }),
      others: () =>
        this.profiles
          .list()
          .filter((profile) => profile.id !== botId)
          .map((profile) => ({ id: profile.id, name: profile.name })),
      profiles: () =>
        this.profiles
          .list()
          .filter((profile) => profile.id !== botId)
          .map((profile) => ({
            id: profile.id,
            name: profile.name,
            description: profile.description,
            webSearch: this.canSearchWeb(profile.id),
            connections:
              this.runtimes
                .get(profile.id)
                ?.mcp?.read()
                .filter(
                  (connection) => connection.enabled && connection.connected,
                )
                .map((connection) => connection.name) ?? [],
          })),
      find: (key) => {
        const profile = other(key);
        return profile && { id: profile.id, name: profile.name };
      },
      submit: (id, input) => {
        if (!other(id)) throw new InputError("Bot not found.", 404);
        const { gateway } = this.runtime(id);
        return gateway.sessions.submitHandoff(
          gateway.actors.establish("web"),
          input,
        );
      },
      waiting: async (id, sessionId) => {
        if (!other(id)) return false;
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
      },
      stop: async (id, sessionId) => {
        if (!other(id)) throw new InputError("Bot not found.", 404);
        await this.runtime(id).gateway.chats.control(sessionId, "stop");
      },
      turn: async (id, turnId) =>
        other(id) ? this.runtime(id).gateway.chats.turn(turnId) : undefined,
      // Only a session this bot handed a task to, never another of that
      // bot's conversations.
      transcript: async (id, sessionId) => {
        if (!other(id)) return undefined;
        const state = await this.runtime(id).gateway.chats.state();
        const session = state.conversations.find(
          (item) => item.sessionId === sessionId,
        );
        if (session?.handedOffBy?.id !== botId) return undefined;
        return state.turns
          .filter((turn) => turn.conversationId === session.id)
          .map((turn) => ({
            from:
              turn.handoff?.kind === "task"
                ? ("you" as const)
                : ("owner" as const),
            text: turn.text,
            status: turn.status,
            answer: turn.answer,
          }));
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
