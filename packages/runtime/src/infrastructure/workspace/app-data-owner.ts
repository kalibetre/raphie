import { Database, SQLiteError } from "bun:sqlite";
import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";

/**
 * Protect a resolved installation before any product database is opened.
 *
 * Ownership is an exclusive SQLite lock held for as long as the runtime runs.
 * The operating system drops it when the process ends, however it ends, so a
 * crash or a power cut never leaves the data locked. A recorded process ID
 * would: after a reboot it can belong to an unrelated process.
 */
export async function ownAppData(directory: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, "runtime-owner.sqlite");
  const db = new Database(path, { strict: true });
  const token = crypto.randomUUID();
  try {
    await chmod(path, 0o600);
    // In exclusive locking mode the lock taken below is never released
    // until the connection closes.
    db.exec("PRAGMA busy_timeout=1000; PRAGMA locking_mode=EXCLUSIVE");
    try {
      db.exec("BEGIN EXCLUSIVE");
    } catch (error) {
      if (error instanceof SQLiteError && error.code?.startsWith("SQLITE_BUSY"))
        throw new Error(
          `App data at ${directory} is already owned by a running runtime. Stop it before upgrading or choose a separate DATA_DIRECTORY. No product stores were opened.`,
        );
      throw error;
    }
    // Who holds it, for whoever looks: the lock is what keeps others out.
    db.exec(
      "CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY CHECK(id=1), pid INTEGER NOT NULL, token TEXT NOT NULL)",
    );
    db.query("INSERT OR REPLACE INTO owner VALUES(1,?,?)").run(
      process.pid,
      token,
    );
    db.exec("COMMIT");
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    close() {
      try {
        db.query("DELETE FROM owner WHERE token=?").run(token);
      } finally {
        db.close();
      }
    },
  };
}
