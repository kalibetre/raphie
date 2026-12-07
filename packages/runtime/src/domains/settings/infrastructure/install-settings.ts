import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

import type { InstallSettings, UpdateInstallSettings } from "@raphie/contracts";

const DEFAULTS: InstallSettings = { telemetryEnabled: true };

/**
 * Settings for the whole install, kept apart from every bot's: today the
 * switch for keeping traces.
 */
export class InstallSettingsStore {
  private readonly db: Database;

  constructor(path: string) {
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
    return { ...DEFAULTS, ...this.saved() };
  }

  get telemetryEnabled() {
    return this.read().telemetryEnabled;
  }

  update(input: UpdateInstallSettings): InstallSettings {
    const next = { ...this.read(), ...input };
    this.db
      .query(
        "INSERT INTO install_settings(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
      )
      .run(JSON.stringify(next));
    return next;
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
