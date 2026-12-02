import { Database } from "bun:sqlite";
import { chmod, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { JSON_RPC_ERROR_CODES, McpError } from "@earendil-works/pi-mcp";
import { McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import type { BotMcpConnection, SaveMcpConnection } from "@raphie/contracts";

import {
  connectMcp,
  type McpClient,
  type McpConnection,
} from "../../../infrastructure/mcp/client.ts";
import {
  McpOAuth,
  type SavedMcpOAuth,
} from "../../../infrastructure/mcp/oauth.ts";
import { InputError } from "../../../shared/application/input-error.ts";
import type { ModelConnectionGate } from "../../../shared/infrastructure/model-connection-gate.ts";
import { registerRedactionSecret } from "../../activity/infrastructure/pi-activity-journal.ts";
import type { McpTools } from "../../approvals/infrastructure/mcp-approval-gate.ts";
import { appsLine, serviceSummary } from "../domain/connected-services.ts";
import {
  configuredCredentialKeyStore,
  CredentialCipher,
  type CredentialKeyStore,
} from "./credential-cipher.ts";
import { gatewayApps } from "./gateway-apps.ts";

/** How often a connected gateway is asked for its apps again. */
const APPS_REFRESH_MS = 60 * 60_000;

/** How often connections that failed or stopped answering are tried again. */
const RECONNECT_MS = 60_000;

/** Whether a server still answers its connection; one without ping counts. */
async function answers(client: McpClient) {
  try {
    await client.ping?.();
    return true;
  } catch (error) {
    return (
      error instanceof McpError &&
      error.code === JSON_RPC_ERROR_CODES.methodNotFound
    );
  }
}

type Entry = {
  id: string;
  name: string;
  enabled: boolean;
  config: McpConnection;
  legacy?: boolean;
  oauth?: SavedMcpOAuth;
};

type Options = {
  legacy?: McpConnection;
  gate: ModelConnectionGate;
  busy: () => Promise<boolean>;
  publish: (tools: McpTools[]) => void;
  keyStore?: CredentialKeyStore;
  connect?: (...args: Parameters<typeof connectMcp>) => Promise<McpClient>;
};

/** Owner-managed connections; only encrypted transport configuration reaches disk. */
export class BotMcp {
  private db: Database;
  private cipher: CredentialCipher;
  private options: Options;
  private entries: Entry[] = [];
  private environmentEntry = false;
  private clients = new Map<string, McpClient>();
  private oauth = new Map<string, McpOAuth>();
  private closed = false;
  private refresh?: ReturnType<typeof setInterval>;
  private retry?: ReturnType<typeof setInterval>;
  private reconnecting = false;

  private constructor(
    db: Database,
    cipher: CredentialCipher,
    options: Options,
  ) {
    this.db = db;
    this.cipher = cipher;
    this.options = options;
  }

  static async open(path: string, options: Options) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const db = new Database(path, { strict: true });
    let service: BotMcp | undefined;
    try {
      await chmod(path, 0o600);
      db.exec(
        "PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS mcp (id INTEGER PRIMARY KEY CHECK(id=1), key_id TEXT NOT NULL, value TEXT NOT NULL)",
      );
      const row = db
        .query<{ key_id: string; value: string }, []>(
          "SELECT key_id,value FROM mcp WHERE id=1",
        )
        .get();
      const cipher = await CredentialCipher.open(
        options.keyStore ?? configuredCredentialKeyStore(),
        row?.key_id,
      );
      service = new BotMcp(db, cipher, options);
      if (row)
        // A purpose saved before bots had instructions is dropped.
        service.entries = (
          JSON.parse(
            cipher.decrypt(JSON.parse(row.value), "connections", "mcp")!,
          ) as (Entry & { purpose?: string })[]
        ).map(({ purpose: _, ...entry }) => entry);
      else service.persist();
      db.exec(
        "CREATE TABLE IF NOT EXISTS legacy_mcp (id INTEGER PRIMARY KEY CHECK(id=1))",
      );
      if (options.legacy && !db.query("SELECT id FROM legacy_mcp").get()) {
        service.environmentEntry = true;
        service.entries.push({
          id: "legacy-environment",
          name: "Legacy environment MCP",
          enabled: true,
          config: options.legacy,
          legacy: true,
        });
      }
      for (const entry of service.entries) {
        service.redact(entry.config);
        if (entry.enabled) {
          try {
            service.clients.set(entry.id, await service.connect(entry));
          } catch {
            /* An unavailable server must not stop the bot. */
          }
        }
      }
      service.publish();
      service.refresh = setInterval(
        () => void service?.refreshApps().catch(() => {}),
        APPS_REFRESH_MS,
      );
      service.refresh.unref();
      service.retry = setInterval(
        () => void service?.reconnect().catch(() => {}),
        RECONNECT_MS,
      );
      service.retry.unref();
      return service;
    } catch (error) {
      if (service) await service.close();
      else db.close();
      throw error;
    }
  }

  read(): BotMcpConnection[] {
    return this.entries.map((e) => ({
      id: e.id,
      source: this.environmentEntry && e.legacy ? "environment" : "saved",
      name: e.name,
      summary: this.summary(this.clients.get(e.id)),
      enabled: e.enabled,
      transport: e.config.transport,
      address:
        e.config.transport === "stdio"
          ? e.config.command
          : new URL(e.config.url).origin,
      connected: this.clients.has(e.id),
      toolCount: this.clients.get(e.id)?.tools.length ?? 0,
      credentialConfigured:
        e.config.transport === "stdio"
          ? !!Object.keys(e.config.env ?? {}).length
          : !!e.config.token || !!e.oauth?.state?.tokens,
      authorizationUrl: this.oauth.get(e.id)?.authorizationUrl,
      authorizationFailed: this.oauth.get(e.id)?.failed || undefined,
    }));
  }

  /** One line on what a connected server is: its apps, else its own words. */
  private summary(client: McpClient | undefined) {
    if (client?.apps?.length)
      return `Apps: ${appsLine(client.apps.map((app) => app.replace(/ \([^)]*\)$/, "")))}`;
    return serviceSummary(client?.instructions) || undefined;
  }

  private redact(config: McpConnection) {
    const secrets =
      config.transport === "stdio"
        ? Object.values(config.env ?? {})
        : [config.token ?? ""];
    for (const secret of secrets) if (secret) registerRedactionSecret(secret);
  }

  private async connect(entry: Entry) {
    const config = entry.config;
    let oauth = this.oauth.get(entry.id);
    if (config.transport === "http" && !config.token && !oauth) {
      const address = new URL(config.url);
      // Public HTTP remains usable, but it must never receive an OAuth grant.
      const secure =
        address.protocol === "https:" ||
        (address.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(address.hostname));
      if (secure) {
        oauth = await McpOAuth.open(
          config.url,
          entry.oauth,
          (value) => {
            if (this.closed || !this.entries.includes(entry))
              throw new Error("MCP connection was retired.");
            entry.oauth = value;
            for (const secret of [
              value.state?.tokens?.access_token,
              value.state?.tokens?.refresh_token,
              value.state?.clientInformation?.client_secret,
            ])
              if (secret) registerRedactionSecret(secret);
            this.persist();
          },
          async () =>
            this.options.gate.run(async () => {
              if (
                this.closed ||
                !entry.enabled ||
                !this.entries.includes(entry)
              )
                return;
              await this.idle();
              const client = await this.connect(entry);
              const old = this.clients.get(entry.id);
              this.clients.set(entry.id, client);
              this.publish();
              await old?.close().catch(() => {});
            }),
        );
        this.oauth.set(entry.id, oauth);
      }
    }
    const client: McpClient = await (this.options.connect ?? connectMcp)(
      config,
      oauth?.authProvider,
    );
    const names = client.tools.map((t) =>
      t.name.replace(/[^a-zA-Z0-9_]/g, "_"),
    );
    if (new Set(names).size !== names.length) {
      await client.close();
      throw new Error("Ambiguous tool names.");
    }
    const generation = entry.oauth?.authorizationGeneration;
    const call = client.call.bind(client);
    client.call = async (...args) => {
      if (generation !== entry.oauth?.authorizationGeneration)
        throw new Error(
          "MCP authorization changed. Reconnect before calling tools.",
        );
      return call(...args);
    };
    client.apps = await gatewayApps(client);
    return client;
  }

  /**
   * Asks each connected gateway for its apps again, so one the owner added
   * since reaches the bot without a reconnect. Skipped while the bot is
   * working: a changed list changes its tools' descriptions.
   */
  async refreshApps() {
    if (this.closed) return;
    // Asked outside the gate: it also admits the owner's messages, which
    // must not wait on a slow gateway.
    const listed = await Promise.all(
      [...this.clients.values()].map(
        async (client) => [client, await gatewayApps(client)] as const,
      ),
    );
    await this.options.gate.run(async () => {
      if (this.closed || (await this.options.busy())) return;
      const connected = new Set(this.clients.values());
      let changed = false;
      for (const [client, apps] of listed) {
        // A gateway that does not answer keeps the list it gave before, and
        // a connection replaced meanwhile already asked for its own.
        if (
          !apps ||
          !connected.has(client) ||
          JSON.stringify(apps) === JSON.stringify(client.apps ?? [])
        )
          continue;
        client.apps = apps;
        changed = true;
      }
      if (changed && !this.closed) this.publish();
    });
  }

  /**
   * Connects again each enabled connection that failed to connect or whose
   * server stopped answering, so a server that was down comes back without
   * the owner. One that still fails is left out of the bot's tools rather
   * than offered dead. Skipped while the bot is working: it changes its tools.
   */
  async reconnect() {
    if (this.closed || this.reconnecting) return;
    this.reconnecting = true;
    try {
      await this.reconnectStale();
    } finally {
      this.reconnecting = false;
    }
  }

  private async reconnectStale() {
    // Connected outside the gate: it also admits the owner's messages,
    // which must not wait on a server that is down.
    const attempts = await Promise.all(
      this.entries.map(async (entry) => {
        const old = this.clients.get(entry.id);
        if (
          !entry.enabled ||
          (old && (await answers(old))) ||
          // A connection waiting for the owner to authorize stays waiting.
          (!old && this.oauth.get(entry.id)?.authorizationUrl)
        )
          return undefined;
        const fresh = await this.connect(entry).catch(() => undefined);
        return { entry, old, fresh };
      }),
    );
    const stale = attempts.filter((attempt) => attempt !== undefined);
    if (!stale.length) return;
    await this.options.gate.run(async () => {
      const busy = this.closed || (await this.options.busy());
      let changed = false;
      for (const { entry, old, fresh } of stale) {
        // The owner may have changed the connection meanwhile.
        if (
          busy ||
          !entry.enabled ||
          !this.entries.includes(entry) ||
          this.clients.get(entry.id) !== old ||
          (!old && !fresh)
        ) {
          await fresh?.close().catch(() => {});
          continue;
        }
        if (fresh) this.clients.set(entry.id, fresh);
        else this.clients.delete(entry.id);
        changed = true;
        await old?.close().catch(() => {});
      }
      if (changed && !this.closed) this.publish();
    });
  }

  private publish() {
    this.options.publish(
      this.entries.flatMap((e) => {
        const client = this.clients.get(e.id);
        return client
          ? [
              {
                client,
                name: e.name,
                namespace: e.legacy
                  ? undefined
                  : `c_${e.id.replaceAll("-", "")}`,
                documentationTools:
                  e.legacy && client.server?.name === "executor"
                    ? ["skills"]
                    : [],
                legacyIdentity:
                  this.entries.filter(
                    (entry) =>
                      JSON.stringify(entry.config) === JSON.stringify(e.config),
                  ).length === 1
                    ? new Bun.CryptoHasher("sha256")
                        .update(JSON.stringify(e.config))
                        .digest("hex")
                    : undefined,
                identity: new Bun.CryptoHasher("sha256")
                  .update(
                    JSON.stringify([
                      e.id,
                      e.config,
                      client.tools,
                      e.oauth?.authorizationGeneration,
                    ]),
                  )
                  .digest("hex"),
              },
            ]
          : [];
      }),
    );
  }

  private persist() {
    this.db
      .query("INSERT OR REPLACE INTO mcp(id,key_id,value) VALUES(1,?,?)")
      .run(
        this.cipher.keyId,
        JSON.stringify(
          this.cipher.encrypt(
            JSON.stringify(
              this.entries.filter((e) => !(this.environmentEntry && e.legacy)),
            ),
            "connections",
            "mcp",
          ),
        ),
      );
  }

  private async idle() {
    if (await this.options.busy())
      throw new InputError(
        "Wait for this bot's active turns and approvals to finish before changing MCP.",
        409,
      );
  }

  async add(input: SaveMcpConnection) {
    return this.options.gate.run(async () => {
      await this.idle();
      if (this.entries.length >= 16)
        throw new InputError("A bot can have at most 16 MCP connections.");
      const config: McpConnection =
        input.transport === "stdio"
          ? {
              transport: "stdio",
              command: input.command!,
              args: input.args,
              env: input.env,
            }
          : { transport: input.transport, url: input.url!, token: input.token };
      this.redact(config);
      const entry: Entry = {
        id: crypto.randomUUID(),
        name: input.name,
        enabled: true,
        config,
      };
      this.entries.push(entry);
      try {
        this.clients.set(entry.id, await this.connect(entry));
      } catch (error) {
        if (
          !(error instanceof McpOAuthAuthorizationRequiredError) ||
          !this.oauth.get(entry.id)?.authorizationUrl
        ) {
          await this.oauth.get(entry.id)?.close();
          this.oauth.delete(entry.id);
          this.entries = this.entries.filter((e) => e !== entry);
          this.persist();
          throw new InputError(
            "MCP connection failed. Check the address, credentials and server, then retry.",
            400,
          );
        }
      }
      this.persist();
      this.publish();
      return this.read();
    });
  }

  async change(id: string, action: "enable" | "disable" | "remove" | "import") {
    return this.options.gate.run(async () => {
      await this.idle();
      const entry = this.entries.find((e) => e.id === id);
      if (!entry) throw new InputError("MCP connection not found.", 404);
      if (action === "import") {
        if (!entry.legacy || !this.environmentEntry)
          throw new InputError(
            "Only environment configuration can be imported.",
          );
        if (this.entries.length > 16)
          throw new InputError("Remove a saved connection before importing.");
        this.environmentEntry = false;
        try {
          this.db.transaction(() => {
            this.persist();
            this.db
              .query("INSERT OR IGNORE INTO legacy_mcp(id) VALUES(1)")
              .run();
          })();
        } catch (error) {
          this.environmentEntry = true;
          throw error;
        }
        return this.read();
      }
      if (entry.legacy && this.environmentEntry && action !== "enable") {
        throw new InputError(
          "Import the environment connection before pausing or removing it, or remove its host environment configuration and restart.",
        );
      }
      if (action === "enable" && !this.clients.has(id)) {
        try {
          this.clients.set(id, await this.connect(entry));
        } catch (error) {
          if (
            !(error instanceof McpOAuthAuthorizationRequiredError) ||
            !this.oauth.get(id)?.authorizationUrl
          )
            throw new InputError(
              "MCP connection failed. Check the server and retry.",
            );
        }
      }
      entry.enabled = action === "enable";
      const old = action === "enable" ? undefined : this.clients.get(id);
      if (action !== "enable") this.clients.delete(id);
      if (action !== "enable") {
        await this.oauth.get(id)?.close();
        this.oauth.delete(id);
      }
      if (action === "remove")
        this.entries = this.entries.filter((e) => e.id !== id);
      this.persist();
      this.publish();
      await old?.close().catch(() => {});
      return this.read();
    });
  }

  async close() {
    this.closed = true;
    clearInterval(this.refresh);
    clearInterval(this.retry);
    await Promise.allSettled(
      [...this.oauth.values()].map((oauth) => oauth.close()),
    );
    this.oauth.clear();
    await Promise.allSettled([...this.clients.values()].map((c) => c.close()));
    this.clients.clear();
    this.cipher.close();
    this.db.close();
  }
}
