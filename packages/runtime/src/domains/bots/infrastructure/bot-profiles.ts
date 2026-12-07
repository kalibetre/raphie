import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

import type {
  BotProfile,
  OwnerProfile,
  SaveBotProfile,
  SaveOwnerProfile,
  SelfUpdates,
  UpdateBotProfile,
} from "@raphie/contracts";

import { InputError } from "../../../shared/application/input-error.ts";
import { replyStyleOf } from "../../conversations/domain/reply-style.ts";
import { cleanInstructions, withRules } from "../domain/instructions.ts";
import { EMPTY_OWNER } from "../domain/owner.ts";
import { PERSONALITY_PRESETS, presetOf } from "../domain/personalities.ts";

/**
 * What a bot may change by itself until the owner says otherwise: its own
 * personality, owner profile and skills.
 */
export function defaultSelfUpdates(): SelfUpdates {
  return { personality: true, owner: true, skills: true };
}

/**
 * A stored profile, with a reply style, self-updates and instructions even
 * if it was saved before any of them. Standing rules saved before they
 * became instructions read as a list at the top of them.
 */
function parse(value: string): BotProfile {
  const { rules, ...profile } = JSON.parse(value) as BotProfile & {
    rules?: string[];
  };
  return {
    ...profile,
    replyStyle: replyStyleOf(profile.replyStyle),
    selfUpdates: {
      ...defaultSelfUpdates(),
      ...profile.selfUpdates,
    },
    instructions: withRules(profile.instructions ?? "", rules ?? []),
  };
}

/**
 * An owner profile as kept. Rules and instructions for every bot saved
 * before Raphie's became fixed, and the every-bot instructions once read back
 * with it, are left where they were and not read.
 */
type StoredOwner = OwnerProfile & {
  rules?: string[];
  instructions?: string | null;
};

/** The bot the first start creates, the same way the owner creates any other. */
export const firstBot = {
  name: "Raphie",
  description: "Your personal assistant.",
  personality: PERSONALITY_PRESETS[0]!.personality,
};

/** Trusted configuration, separate from the bot's files and agent-editable memory. */
export class BotProfileStore {
  private readonly db: Database;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true, strict: true });
    chmodSync(path, 0o600);
    this.db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS bot_profiles (id TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS bot_revisions (id TEXT NOT NULL, revision INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY(id,revision))",
    );
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS bot_deletions (id TEXT PRIMARY KEY)",
    );
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS bot_owners (id TEXT PRIMARY KEY, value TEXT NOT NULL)",
    );
    // Profiles saved before the personality had its own name kept it as
    // `soul`; rename it in place, current profile and revisions alike.
    for (const table of ["bot_profiles", "bot_revisions"])
      this.db.exec(
        `UPDATE ${table} SET value=json_remove(json_set(value,'$.personality',json_extract(value,'$.soul')),'$.soul') WHERE json_type(value,'$.soul') IS NOT NULL`,
      );
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS bot_moves (from_id TEXT PRIMARY KEY, to_id TEXT NOT NULL)",
    );
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS first_bot (id INTEGER PRIMARY KEY CHECK (id = 1))",
    );
    this.moveRulesIntoInstructions();
    this.shareOutOwner();
  }

  /** Whether bot `id` is kept, even while it is being deleted. */
  has(id: string) {
    return !!this.db.query("SELECT id FROM bot_profiles WHERE id=?").get(id);
  }

  /** Whether no bot is kept, counting one still being deleted. */
  empty() {
    return !this.db.query("SELECT id FROM bot_profiles LIMIT 1").get();
  }

  /**
   * Creates a fresh install's first bot, once: an install whose last bot
   * was deleted starts again from onboarding instead.
   */
  seedFirst() {
    return this.db.transaction(() => {
      if (this.db.query("SELECT id FROM first_bot").get()) return undefined;
      this.db.query("INSERT INTO first_bot(id) VALUES(1)").run();
      if (!this.empty()) return undefined;
      return this.insert(this.draft({ ...firstBot, instructions: "" }));
    })();
  }

  list(): BotProfile[] {
    return this.db
      .query<{ value: string }, []>(
        "SELECT value FROM bot_profiles WHERE id NOT IN (SELECT id FROM bot_deletions) ORDER BY rowid",
      )
      .all()
      .map((row) => parse(row.value));
  }

  read(id: string): BotProfile {
    const row = this.db
      .query<{ value: string }, [string]>(
        "SELECT value FROM bot_profiles WHERE id=? AND id NOT IN (SELECT id FROM bot_deletions)",
      )
      .get(id);
    if (!row) throw new InputError("Bot not found.", 404);
    return parse(row.value);
  }

  history(id: string): BotProfile[] {
    this.read(id);
    return this.db
      .query<{ value: string }, [string]>(
        "SELECT value FROM bot_revisions WHERE id=? ORDER BY revision DESC LIMIT 50",
      )
      .all(id)
      .map((row) => parse(row.value));
  }

  draft(input: SaveBotProfile): BotProfile {
    const at = Date.now();
    const id = crypto.randomUUID();
    return {
      ...input,
      replyStyle: replyStyleOf(input.replyStyle),
      selfUpdates: { ...defaultSelfUpdates(), ...input.selfUpdates },
      instructions: cleanInstructions(input.instructions ?? ""),
      changedBy: "owner",
      preset: presetOf(input.personality),
      id,
      revision: 1,
      createdAt: at,
      updatedAt: at,
    };
  }

  update(id: string, input: UpdateBotProfile) {
    return this.db.transaction(() => {
      const previous = this.read(id);
      if (input.revision !== previous.revision)
        throw new InputError(
          "This bot was changed elsewhere. Reload before saving.",
          409,
        );
      return this.write({
        ...previous,
        ...input,
        replyStyle: input.replyStyle ?? previous.replyStyle,
        selfUpdates: { ...previous.selfUpdates, ...input.selfUpdates },
        instructions:
          input.instructions === undefined
            ? previous.instructions
            : cleanInstructions(input.instructions),
        changedBy: "owner",
      });
    })();
  }

  /**
   * The bot changes its own personality: a new revision, saved by it.
   * Unchanged text saves nothing, so a repeated call adds no revision.
   */
  updatePersonality(id: string, personality: string) {
    return this.db.transaction(() => {
      const previous = this.read(id);
      return previous.personality === personality
        ? previous
        : this.write({ ...previous, personality, changedBy: "bot" });
    })();
  }

  /**
   * The bot changes its own instructions: a new revision, saved by it.
   * Unchanged text saves nothing.
   */
  updateInstructions(id: string, instructions: string) {
    return this.db.transaction(() => {
      const previous = this.read(id);
      const next = cleanInstructions(instructions);
      return previous.instructions === next
        ? previous
        : this.write({ ...previous, instructions: next, changedBy: "bot" });
    })();
  }

  /** Saves `profile` as the next revision. */
  private write(profile: BotProfile) {
    const next = {
      ...profile,
      preset: presetOf(profile.personality),
      revision: profile.revision + 1,
      updatedAt: Date.now(),
    };
    const value = JSON.stringify(next);
    this.db
      .query("UPDATE bot_profiles SET value=? WHERE id=?")
      .run(value, next.id);
    this.db
      .query("INSERT INTO bot_revisions(id,revision,value) VALUES(?,?,?)")
      .run(next.id, next.revision, value);
    return next;
  }

  /** The owner as bot `id` knows them; empty until they say something. */
  owner(id: string): OwnerProfile {
    this.read(id);
    const row = this.db
      .query<{ value: string }, [string]>(
        "SELECT value FROM bot_owners WHERE id=?",
      )
      .get(id);
    if (!row) return EMPTY_OWNER;
    const { name, callMe, timeZone, about, updatedAt } = {
      ...EMPTY_OWNER,
      ...(JSON.parse(row.value) as StoredOwner),
    };
    return { name, callMe, timeZone, about, updatedAt };
  }

  /** Whether the one profile every bot once shared is still kept. */
  private sharedOwner() {
    return !!this.db
      .query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='owner_profile'",
      )
      .get();
  }

  /**
   * Adds bot `profile`, knowing the owner as bot `ownerFrom` does, or as the
   * profile every bot once shared when an install kept one; one write.
   */
  insert(profile: BotProfile, ownerFrom?: string) {
    const value = JSON.stringify(profile);
    this.db.transaction(() => {
      const owner = ownerFrom === undefined ? undefined : this.owner(ownerFrom);
      this.db
        .query("INSERT INTO bot_profiles(id,value) VALUES(?,?)")
        .run(profile.id, value);
      this.db
        .query("INSERT INTO bot_revisions(id,revision,value) VALUES(?,?,?)")
        .run(profile.id, profile.revision, value);
      // A copy of a profile the owner never filled in stays unsaid.
      if (owner?.updatedAt) this.writeOwner(profile.id, owner);
      if (this.sharedOwner()) this.copySharedOwner();
    })();
    return profile;
  }

  saveOwner(id: string, input: SaveOwnerProfile): OwnerProfile {
    this.read(id);
    this.writeOwner(id, input);
    return this.owner(id);
  }

  private writeOwner(id: string, input: SaveOwnerProfile) {
    // Fields are picked, so a whole profile sent back stores only these.
    const owner: OwnerProfile = {
      name: input.name,
      callMe: input.callMe,
      timeZone: input.timeZone,
      about: input.about,
      updatedAt: Date.now(),
    };
    this.db
      .query(
        "INSERT INTO bot_owners(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
      )
      .run(id, JSON.stringify(owner));
  }

  /**
   * The one owner profile every bot once shared becomes each bot's own, once:
   * every bot then starts from the same copy. An install with no bot keeps
   * it until one is created, so the next bot still starts from it.
   */
  private shareOutOwner() {
    if (!this.sharedOwner() || this.empty()) return;
    this.db.transaction(() => this.copySharedOwner())();
  }

  /** Copies the shared owner profile into every bot that has none, then drops it. */
  private copySharedOwner() {
    this.db.exec(
      "INSERT OR IGNORE INTO bot_owners(id,value) SELECT bot_profiles.id, owner_profile.value FROM bot_profiles, owner_profile",
    );
    this.db.exec("DROP TABLE owner_profile");
  }

  /**
   * Standing rules became instructions: a bot's list of rules moves to the
   * top of its instructions, once. Revisions keep their rules and read them
   * the same way.
   */
  private moveRulesIntoInstructions() {
    this.db.transaction(() => {
      for (const row of this.db
        .query<{ id: string; value: string }, []>(
          "SELECT id,value FROM bot_profiles WHERE json_array_length(value,'$.rules') > 0",
        )
        .all())
        this.db
          .query("UPDATE bot_profiles SET value=? WHERE id=?")
          .run(JSON.stringify(parse(row.value)), row.id);
    })();
  }

  close() {
    this.db.close();
  }

  deletions(): string[] {
    return this.db
      .query<{ id: string }, []>("SELECT id FROM bot_deletions")
      .all()
      .map((row) => row.id);
  }

  markDeleting(id: string) {
    this.db.query("INSERT INTO bot_deletions(id) VALUES(?)").run(id);
  }

  /**
   * The new id bot `from` is moving to, once a move is planned. A planned
   * move keeps its id, so a move interrupted by a crash finishes the same.
   */
  plannedMove(from: string): string | undefined {
    return (
      this.db
        .query<{ to_id: string }, [string]>(
          "SELECT to_id FROM bot_moves WHERE from_id=?",
        )
        .get(from)?.to_id ?? undefined
    );
  }

  /** Plans to give bot `from` a new UUID, and returns it. */
  planMove(from: string) {
    const planned = this.plannedMove(from);
    if (planned) return planned;
    const to = crypto.randomUUID();
    this.db
      .query("INSERT INTO bot_moves(from_id,to_id) VALUES(?,?)")
      .run(from, to);
    return to;
  }

  /**
   * Bot `from` becomes `to`: its profile and every revision, with the
   * self-updates its old id implied kept as saved choices.
   */
  finishMove(from: string, to: string) {
    this.db.transaction(() => {
      for (const table of ["bot_profiles", "bot_revisions"]) {
        for (const row of this.db
          .query<{ rowid: number; value: string }, [string]>(
            `SELECT rowid,value FROM ${table} WHERE id=?`,
          )
          .all(from)) {
          const stored = JSON.parse(row.value) as BotProfile;
          const value = JSON.stringify({
            ...stored,
            id: to,
            selfUpdates: { ...defaultSelfUpdates(), ...stored.selfUpdates },
          });
          this.db
            .query(`UPDATE ${table} SET id=?, value=? WHERE rowid=?`)
            .run(to, value, row.rowid);
        }
      }
      this.db.query("UPDATE bot_owners SET id=? WHERE id=?").run(to, from);
      this.db.query("DELETE FROM bot_moves WHERE from_id=?").run(from);
    })();
  }

  finishDeletion(id: string) {
    this.db.transaction(() => {
      this.db.query("DELETE FROM bot_revisions WHERE id=?").run(id);
      this.db.query("DELETE FROM bot_owners WHERE id=?").run(id);
      this.db.query("DELETE FROM bot_profiles WHERE id=?").run(id);
      this.db.query("DELETE FROM bot_deletions WHERE id=?").run(id);
    })();
  }
}
