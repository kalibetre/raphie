import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

import type {
  HandoffGrant,
  HandoffLink,
  HandoffLinks as HandoffLinksView,
  IssuedHandoffGrant,
  LinkDirectory,
  LinkedBot,
  RuntimeRef,
} from "@raphie/contracts";
import { z } from "zod";

import type { EncryptedCredential } from "../../../shared/application/encrypted-credential.ts";
import { InputError } from "../../../shared/application/input-error.ts";
import {
  configuredCredentialKeyStore,
  CredentialCipher,
  type CredentialKeyStore,
} from "../../settings/infrastructure/credential-cipher.ts";
import { issueToken, matchesHash, parseToken } from "./link-tokens.ts";

/**
 * The code a runtime, or its web host, answers a token it doesn't know with.
 * Only that answer refuses a link: any other 401 or 403, such as from a
 * proxy in front of it, counts as unreachable until it's fixed.
 */
export const LINK_UNRECOGNIZED = "link_unrecognized";

/** How often a grant records that its runtime was in touch. */
const TOUCH_EVERY_MS = 60_000;

/** The other runtime can't be reached right now; the handoff waits for it. */
export class UnreachableError extends Error {
  constructor(runtime: string) {
    super(`${runtime} can't be reached right now.`);
  }
}

const directorySchema = z.object({
  runtime: z.object({
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(80),
  }),
  bots: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        name: z.string().min(1).max(80),
        description: z.string().max(4000).catch(""),
        webSearch: z.boolean().catch(false),
        connections: z.array(z.string().max(200)).max(100).catch([]),
      }),
    )
    .max(500),
});

/** The runtime header carries the name percent-encoded, since a name can hold any character. */
export const encodeRuntimeHeader = (runtime: RuntimeRef) =>
  encodeURIComponent(JSON.stringify(runtime));

/** A bot of a linked runtime, as this runtime last heard of it. */
export type RemoteBot = LinkedBot & { runtime: RuntimeRef };

type StoredLink = HandoffLink & {
  token: EncryptedCredential;
  directory: LinkedBot[];
};

type LinkRow = {
  id: string;
  runtime_id: string;
  runtime_name: string;
  address: string;
  token: string;
  bots: string;
  state: HandoffLink["state"];
  checked_at: number | null;
};

type GrantRow = {
  id: string;
  runtime_id: string;
  runtime_name: string;
  hash: string;
  created_at: number;
  used_at: number | null;
};

type Options = {
  path: string;
  keyStore?: CredentialKeyStore;
  /** This runtime, so it never links to itself. */
  self: () => RuntimeRef;
  /** Called when a link's bots or reachability change. */
  onChange?: () => void;
  /** How often each link's bot list is refreshed. */
  refreshMs?: number;
  /** How long one call to another runtime may take. */
  timeoutMs?: number;
};

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];

/**
 * Another runtime's web address, `scheme://host[:port]`. Plain HTTP only on
 * this machine, since a link token must not cross a network unencrypted.
 */
export function linkAddress(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new InputError(
      "Enter an address such as https://raphie.example.com.",
    );
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== "/" && url.pathname !== "")
  )
    throw new InputError("Enter only the runtime's address, without a path.");
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && LOOPBACK.includes(url.hostname))
  )
    throw new InputError(
      "Use an https address. Plain http works only on this machine.",
    );
  return url.origin;
}

const LINK_ROUTES = "/api/handoff-link/v1";
const TOKEN_PURPOSE = "handoff-link";

const grantView = (row: GrantRow): HandoffGrant => ({
  id: row.id,
  runtime: { id: row.runtime_id, name: row.runtime_name },
  createdAt: row.created_at,
  usedAt: row.used_at,
});

/**
 * The handoff links this runtime holds and the ones it granted, in the
 * install's `handoff-links.sqlite`. Tokens it holds are encrypted under the
 * machine's credential key; tokens it granted are kept only as hashes.
 */
export class HandoffLinks {
  private readonly db: Database;
  private readonly cipher: CredentialCipher;
  private readonly options: Options;
  private timer: ReturnType<typeof setInterval> | undefined;

  private constructor(
    db: Database,
    cipher: CredentialCipher,
    options: Options,
  ) {
    this.db = db;
    this.cipher = cipher;
    this.options = options;
  }

  static async open(options: Options) {
    mkdirSync(dirname(options.path), { recursive: true, mode: 0o700 });
    const db = new Database(options.path, { create: true, strict: true });
    chmodSync(options.path, 0o600);
    db.exec(`PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS link (
        id TEXT PRIMARY KEY, runtime_id TEXT NOT NULL UNIQUE, runtime_name TEXT NOT NULL,
        address TEXT NOT NULL, token TEXT NOT NULL, bots TEXT NOT NULL,
        state TEXT NOT NULL, checked_at INTEGER);
      CREATE TABLE IF NOT EXISTS granted (
        id TEXT PRIMARY KEY, runtime_id TEXT NOT NULL, runtime_name TEXT NOT NULL,
        hash TEXT NOT NULL, created_at INTEGER NOT NULL, used_at INTEGER);`);
    const keyId = db
      .query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'key'")
      .get()?.value;
    let cipher: CredentialCipher;
    try {
      cipher = await CredentialCipher.open(
        options.keyStore ?? configuredCredentialKeyStore(),
        keyId,
      );
    } catch (error) {
      db.close();
      throw error;
    }
    if (!keyId)
      db.query("INSERT INTO meta (key, value) VALUES ('key', ?)").run(
        cipher.keyId,
      );
    const links = new HandoffLinks(db, cipher, options);
    if (options.refreshMs !== 0)
      links.timer = setInterval(
        () => void links.refresh(),
        options.refreshMs ?? 60_000,
      );
    return links;
  }

  close() {
    clearInterval(this.timer);
    this.db.close();
    this.cipher.close();
  }

  view(): HandoffLinksView {
    return {
      links: this.stored().map(
        ({ token: _token, directory: _directory, ...link }) => link,
      ),
      grants: this.grants(),
    };
  }

  // The receiving side: links this runtime granted.

  grants(): HandoffGrant[] {
    return this.db
      .query<GrantRow, []>("SELECT * FROM granted ORDER BY created_at")
      .all()
      .map(grantView);
  }

  /** Lets the runtime named hand tasks to this runtime's bots. */
  grant(runtime: RuntimeRef): IssuedHandoffGrant {
    if (runtime.id === this.options.self().id)
      throw new InputError("A runtime can't link to itself.");
    const id = crypto.randomUUID();
    const { token, hash } = issueToken(id);
    const createdAt = Date.now();
    this.db
      .query(
        "INSERT INTO granted (id, runtime_id, runtime_name, hash, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, runtime.id, runtime.name, hash, createdAt);
    return {
      grant: { id, runtime, createdAt, usedAt: null },
      token,
    };
  }

  revokeGrant(id: string) {
    if (!this.db.query("DELETE FROM granted WHERE id = ?").run(id).changes)
      throw new InputError("Link not found.", 404);
  }

  /** The grant a link token belongs to, or undefined for any other token. */
  admit(token: string, from?: RuntimeRef): HandoffGrant | undefined {
    const parsed = parseToken(token);
    if (!parsed) return undefined;
    const row = this.db
      .query<GrantRow, [string]>("SELECT * FROM granted WHERE id = ?")
      .get(parsed.grantId);
    if (!row || !matchesHash(parsed.secret, row.hash)) return undefined;
    const name =
      from && from.id === row.runtime_id && from.name.trim()
        ? from.name.trim().slice(0, 80)
        : row.runtime_name;
    // A handoff polls every 2 seconds: record the contact at most once a minute.
    const now = Date.now();
    const usedAt =
      row.used_at !== null && now - row.used_at < TOUCH_EVERY_MS
        ? row.used_at
        : now;
    if (usedAt !== row.used_at || name !== row.runtime_name)
      this.db
        .query("UPDATE granted SET used_at = ?, runtime_name = ? WHERE id = ?")
        .run(usedAt, name, row.id);
    return grantView({ ...row, runtime_name: name, used_at: usedAt });
  }

  // The sending side: links this runtime holds.

  private stored(): StoredLink[] {
    return this.db
      .query<LinkRow, []>("SELECT * FROM link ORDER BY runtime_name")
      .all()
      .map((row) => {
        const parsed = directorySchema.shape.bots.safeParse(
          JSON.parse(row.bots),
        );
        const directory: LinkedBot[] = parsed.success ? parsed.data : [];
        return {
          id: row.id,
          runtime: { id: row.runtime_id, name: row.runtime_name },
          address: row.address,
          state: row.state,
          checkedAt: row.checked_at,
          bots: directory.map(({ id, name }) => ({ id, name })),
          token: JSON.parse(row.token) as EncryptedCredential,
          directory,
        };
      });
  }

  /** Starts using a link another runtime granted, once it answers with its bots. */
  async add(input: { address: string; token: string }): Promise<HandoffLink> {
    const address = linkAddress(input.address);
    const grant = parseToken(input.token.trim());
    if (!grant) throw new InputError("That isn't a handoff link token.");
    const directory = this.directoryOf(
      await this.request<unknown>(
        { address, token: input.token.trim(), name: address },
        "GET",
        "/bots",
      ),
      address,
    );
    if (directory.runtime.id === this.options.self().id)
      throw new InputError("A runtime can't link to itself.");
    const token = JSON.stringify(
      this.cipher.encrypt(input.token.trim(), grant.grantId, TOKEN_PURPOSE),
    );
    const replaced = this.stored().filter(
      (link) =>
        link.runtime.id === directory.runtime.id && link.id !== grant.grantId,
    );
    this.db.transaction(() => {
      // One link per runtime: a new one replaces the old.
      this.db
        .query("DELETE FROM link WHERE runtime_id = ? OR id = ?")
        .run(directory.runtime.id, grant.grantId);
      this.db
        .query(
          "INSERT INTO link (id, runtime_id, runtime_name, address, token, bots, state, checked_at) VALUES (?, ?, ?, ?, ?, ?, 'reachable', ?)",
        )
        .run(
          grant.grantId,
          directory.runtime.id,
          directory.runtime.name,
          address,
          token,
          JSON.stringify(directory.bots),
          Date.now(),
        );
    })();
    // The other runtime forgets the grants the new link replaces.
    await Promise.all(
      replaced.map((link) =>
        this.request(
          {
            address: link.address,
            token: this.cipher.decrypt(link.token, link.id, TOKEN_PURPOSE)!,
            name: link.runtime.name,
          },
          "DELETE",
          "/self",
        ).catch(() => {}),
      ),
    );
    this.options.onChange?.();
    return this.view().links.find((link) => link.id === grant.grantId)!;
  }

  /** Stops using a link, and tells the other runtime so it can forget the grant. */
  async remove(id: string) {
    const link = this.stored().find((item) => item.id === id);
    if (!link) throw new InputError("Link not found.", 404);
    await this.call(link, "DELETE", "/self").catch(() => {});
    this.db.query("DELETE FROM link WHERE id = ?").run(id);
    this.options.onChange?.();
  }

  /** Every bot of every link still in use, with the runtime it runs on. */
  bots(): RemoteBot[] {
    return this.stored()
      .filter((link) => link.state !== "refused")
      .flatMap((link) =>
        link.directory.map((bot) => ({ ...bot, runtime: link.runtime })),
      );
  }

  private linkOf(botId: string) {
    return this.stored().find(
      (link) =>
        link.state !== "refused" &&
        link.directory.some((bot) => bot.id === botId),
    );
  }

  /** Whether a remote bot's runtime answered the last call. */
  reachable(botId: string) {
    return this.linkOf(botId)?.state === "reachable";
  }

  /** Whether the bot runs on a linked runtime. */
  has(botId: string) {
    return !!this.linkOf(botId);
  }

  /**
   * Calls the runtime a bot runs on, about that bot. Throws
   * {@link UnreachableError} while it can't be reached, and an
   * {@link InputError} when it answers no.
   */
  async forBot<T>(
    botId: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const link = this.linkOf(botId);
    if (!link) throw new InputError("Bot not found.", 404);
    return this.call<T>(
      link,
      method,
      `/bots/${encodeURIComponent(botId)}${path}`,
      body,
    );
  }

  /** Refreshes every link's bot list, keeping the last one while it can't be reached. */
  async refresh() {
    await Promise.all(
      this.stored()
        .filter((link) => link.state !== "refused")
        .map((link) =>
          this.call<unknown>(link, "GET", "/bots")
            .then((answer) => {
              const directory = this.directoryOf(answer, link.runtime.name);
              const bots = JSON.stringify(directory.bots);
              const row = this.db
                .query<{ bots: string; runtime_name: string }, [string]>(
                  "SELECT bots, runtime_name FROM link WHERE id = ?",
                )
                .get(link.id);
              if (
                row &&
                (row.bots !== bots ||
                  row.runtime_name !== directory.runtime.name)
              ) {
                this.db
                  .query(
                    "UPDATE link SET bots = ?, runtime_name = ? WHERE id = ?",
                  )
                  .run(bots, directory.runtime.name, link.id);
                this.options.onChange?.();
              }
            })
            .catch(() => {}),
        ),
    );
  }

  /** The other runtime's answer, checked, since it may run another version. */
  private directoryOf(answer: unknown, name: string): LinkDirectory {
    const parsed = directorySchema.safeParse(answer);
    if (!parsed.success)
      throw new InputError(`${name} didn't answer with its bots.`, 502);
    return parsed.data;
  }

  private async call<T>(
    link: StoredLink,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const token = this.cipher.decrypt(link.token, link.id, TOKEN_PURPOSE)!;
    try {
      const result = await this.request<T>(
        { address: link.address, token, name: link.runtime.name },
        method,
        path,
        body,
      );
      this.mark(link, "reachable");
      return result;
    } catch (error) {
      if (error instanceof UnreachableError) this.mark(link, "unreachable");
      else if (error instanceof InputError && error.code === "link_refused")
        this.mark(link, "refused");
      throw error;
    }
  }

  private mark(link: StoredLink, state: HandoffLink["state"]) {
    this.db
      .query("UPDATE link SET state = ?, checked_at = ? WHERE id = ?")
      .run(state, Date.now(), link.id);
    if (state !== link.state) this.options.onChange?.();
  }

  private async request<T>(
    target: { address: string; token: string; name: string },
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${target.address}${LINK_ROUTES}${path}`, {
        method,
        redirect: "error",
        headers: {
          authorization: `Bearer ${target.token}`,
          // The other runtime admits changes only from its web clients.
          "x-raphie-client": "web",
          "x-raphie-runtime": encodeRuntimeHeader(this.options.self()),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 15_000),
      });
    } catch {
      throw new UnreachableError(target.name);
    }
    const payload = (await response.json().catch(() => null)) as {
      error?: unknown;
      code?: unknown;
    } | null;
    // A runtime that answers with its own reason, such as a bot with no
    // model, isn't unreachable: that handoff fails instead of waiting.
    const reason =
      typeof payload?.code === "string" &&
      !["unavailable", "auth_unavailable"].includes(payload.code)
        ? payload.code
        : undefined;
    if (
      (response.status >= 500 && !reason) ||
      [408, 429].includes(response.status)
    )
      throw new UnreachableError(target.name);
    if (
      (response.status === 401 || response.status === 403) &&
      payload?.code !== LINK_UNRECOGNIZED
    )
      throw new UnreachableError(target.name);
    if (response.status === 401 || response.status === 403)
      throw new InputError(
        `${target.name} no longer lets this runtime's bots hand it tasks.`,
        403,
        "link_refused",
      );
    if (!response.ok)
      throw new InputError(
        typeof payload?.error === "string"
          ? `${target.name}: ${payload.error}`
          : `${target.name} refused the request.`,
        response.status,
        reason,
      );
    return payload as T;
  }
}
