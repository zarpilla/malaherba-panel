import { db } from "./db.ts";

// What happened to the accounts, for the games to bring theirs up to date: each one asks for what came after the last it
// knows (GET /api/service/events). Two players that became one, a new name, an account deleted.

export type AccountEvent = { type: "merge"; from: string; to: string; name: string } | { type: "rename"; id: string; name: string } | { type: "delete"; id: string };

db.exec("CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, body TEXT NOT NULL)");

export const tell = (e: AccountEvent) => void db.prepare("INSERT INTO events (at, body) VALUES (?, ?)").run(new Date().toISOString(), JSON.stringify(e));
export const eventsAfter = (id: number) =>
  (db.prepare("SELECT id, body FROM events WHERE id > ? ORDER BY id LIMIT 500").all(id) as { id: number; body: string }[]).map((r) => ({ seq: r.id, event: JSON.parse(r.body) as AccountEvent }));
