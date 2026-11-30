import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

// The accounts of the studio's games: players, sessions, emails, and what each has in each game. SQLite in WAL mode; every
// write is a single statement or a transaction.

const FILE = process.env.DB_FILE || path.resolve(import.meta.dirname, "../data/panel.db");
if (FILE !== ":memory:") mkdirSync(path.dirname(FILE), { recursive: true });
export const db = new DatabaseSync(FILE);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS players (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    anonymous INTEGER NOT NULL DEFAULT 0,
    adopted_by TEXT,
    created_at TEXT NOT NULL
  );
`);

/** Several writes, all or none. (Everything in here is synchronous: nothing else runs in between.) */
export function together<T>(f: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = f();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
