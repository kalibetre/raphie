import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";

import type { InstallSettings, UpdateInstallSettings } from "@raphie/contracts";

/** The most a runtime's name may be, so it fits beside a bot's. */
export const MAX_RUNTIME_NAME = 40;

/**
 * A runtime's name until the owner gives it one: its machine's, without the
 * network's suffix, so "homelab.tail1234.ts.net" is "homelab".
 */
export function machineName(host: string) {
  return host.split(".")[0]!.trim().slice(0, MAX_RUNTIME_NAME) || "Raphie";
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
