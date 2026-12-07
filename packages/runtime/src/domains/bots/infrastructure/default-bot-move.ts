import { Database } from "bun:sqlite";
import { copyFile, lstat, mkdir, rename } from "node:fs/promises";
import { join } from "node:path";

import { RuntimeMemory } from "../../memory/infrastructure/runtime-memory.ts";
import { ContainerRuntimeError } from "../../workspaces/infrastructure/container-cli.ts";
import { ContainerWorkspace } from "../../workspaces/infrastructure/container-workspace.ts";
import type { BotProfileStore } from "./bot-profiles.ts";

/** The id the first bot had before every bot had a UUID. */
const OLD_ID = "default";

/** The stores the default bot kept at the top of the data directory. */
const STORES = [
  "gateway",
  "settings",
  "memory",
  "mcp",
  "channels",
  "slack",
  "telegram",
].flatMap((name) =>
  ["", "-wal", "-shm", "-journal"].map((suffix) => `${name}.sqlite${suffix}`),
);

const FOLDERS = ["files", "workspace", "backups"];

async function exists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** The telemetry switch as the default bot's settings kept it, if they did. */
function savedTelemetry(directory: string): boolean | undefined {
  const path = join(directory, "settings.sqlite");
  let db: Database | undefined;
  try {
    db = new Database(path, { readonly: true, strict: true });
    const row = db
      .query<{ enabled: number | null }, []>(
        "SELECT json_extract(value,'$.telemetryEnabled') AS enabled FROM settings WHERE id=1",
      )
      .get();
    return row?.enabled === null || row?.enabled === undefined
      ? undefined
      : row.enabled === 1;
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

/** Whether the workspace at `directory` ever leased a container. */
function leasedContainer(directory: string) {
  let db: Database | undefined;
  try {
    db = new Database(join(directory, "workspace", "container.sqlite"), {
      readonly: true,
      strict: true,
    });
    return !!db.query("SELECT id FROM lease").get();
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

/**
 * Moves the bot that was called `default` into its own folder, once: it gets
 * a UUID, and its stores, attachments and workspace move under `bots/<id>/`,
 * with its memory kept under the scope it was saved in.
 * The telemetry switch its settings kept goes to `adoptTelemetry` first, and
 * its containers stop, since they mount the old path; while the container
 * runtime is unavailable the move goes ahead, and the bot removes its own
 * containers when it next reaches the runtime. A move cut short
 * finishes on the next start with the same id. Returns the new id when there
 * was a move to make.
 */
export async function moveDefaultBot(
  directory: string,
  profiles: BotProfileStore,
  adoptTelemetry: (enabled: boolean) => void,
): Promise<string | undefined> {
  if (!profiles.plannedMove(OLD_ID) && !profiles.has(OLD_ID)) return undefined;
  const telemetry = savedTelemetry(directory);
  if (telemetry !== undefined) adoptTelemetry(telemetry);
  if (leasedContainer(directory))
    try {
      await ContainerWorkspace.reapForDeletion(directory);
    } catch (error) {
      // A daemon outage must not stop the install from starting.
      if (!(error instanceof ContainerRuntimeError)) throw error;
    }
  const id = profiles.planMove(OLD_ID);
  const target = join(directory, "bots", id);
  await mkdir(target, { recursive: true, mode: 0o700 });
  for (const name of [...STORES, ...FOLDERS]) {
    const from = join(directory, name);
    if (!(await exists(from))) continue;
    const to = join(target, name);
    if (await exists(to))
      throw new Error(
        `Cannot move the first bot: ${name} is in both the data directory and its new folder.`,
      );
    await rename(from, to);
  }
  // Its workspace and containers know the install's identity; the install
  // keeps it too.
  const identity = join(target, "workspace-identity.json");
  if (
    !(await exists(identity)) &&
    (await exists(join(directory, "workspace-identity.json")))
  )
    await copyFile(join(directory, "workspace-identity.json"), identity);
  // Its memory, here and in Hindsight, stays under the scope it was kept in,
  // not one named after its new id.
  RuntimeMemory.keepPlainScope(join(target, "memory.sqlite"));
  profiles.finishMove(OLD_ID, id);
  return id;
}
