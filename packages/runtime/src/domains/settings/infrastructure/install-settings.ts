import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";

import type { InstallSettings, UpdateInstallSettings } from "@raphie/contracts";
import { MAX_RUNTIME_NAME } from "@raphie/contracts/install";

/**
 * A runtime's name until the owner gives it one: its machine's, without the
 * network's suffix, so "homelab.tail1234.ts.net" is "homelab". A machine
 * known only by its address keeps all of it, since "192" names nothing.
 */
export function machineName(host: string) {
  const trimmed = host.trim();
  const name = /^\d{1,3}(\.\d{1,3}){3}$/.test(trimmed)
    ? trimmed
    : trimmed.split(".")[0]!.trim();
  // Counted in characters, so an emoji is never cut in half.
  return Array.from(name).slice(0, MAX_RUNTIME_NAME).join("") || "Raphie";
}

/**
 * Settings for the whole install, kept apart from every bot's: the switch
 * for keeping traces, and what the runtime is called.
 */
export class InstallSettingsStore {
  private readonly db: Database;
  private readonly defaults: InstallSettings;

  /** `machine` is the host's name, given only by tests. */
  constructor(path: string, machine = hostname()) {
    this.defaults = { telemetryEnabled: true, name: machineName(machine) };
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true, strict: true });
    chmodSync(path, 0o600);
    this.db.exec(
      "PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS install_settings (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL)",
    );
  }

  private saved(): Partial<InstallSettings> | undefined {
    const row = this.db
      .query<{ value: string }, []>("SELECT value FROM install_settings")
      .get();
    return row
      ? (JSON.parse(row.value) as Partial<InstallSettings>)
      : undefined;
  }

  read(): InstallSettings {
    return { ...this.defaults, ...this.saved() };
  }

  get telemetryEnabled() {
    return this.read().telemetryEnabled;
  }

  get name() {
    return this.read().name;
  }

  /** Saves only what was changed, so an unnamed install keeps its machine's name. */
  update(input: UpdateInstallSettings): InstallSettings {
    const next = { ...this.saved(), ...input };
    this.db
      .query(
        "INSERT INTO install_settings(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
      )
      .run(JSON.stringify(next));
    return this.read();
  }

  /** Takes on a switch saved before the install had its own settings, once. */
  adoptTelemetry(enabled: boolean) {
    if (this.saved()?.telemetryEnabled === undefined)
      this.update({ telemetryEnabled: enabled });
  }

  close() {
    this.db.close();
  }
}
