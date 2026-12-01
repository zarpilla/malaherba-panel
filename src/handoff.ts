import { randomBytes } from "node:crypto";
import { onForget, onSignOut, openSession, type Player } from "./accounts.ts";
import { db } from "./db.ts";
import { keyed } from "./secret.ts";

// From one browser to another (task 0174): from itch.io to verba.game, or to another device. A code that works once and for
// five minutes; whoever brings it gets a session of their own, and the token of the first browser never travels.

export const HANDOFF_MINUTES = 5;

db.exec("CREATE TABLE IF NOT EXISTS handoffs (hash TEXT PRIMARY KEY, player_id TEXT NOT NULL REFERENCES players(id), island_id TEXT, expires TEXT NOT NULL)");

export function newHandoff(playerId: string, islandId: string | null): string {
  db.prepare("DELETE FROM handoffs WHERE expires < ?").run(new Date().toISOString());
  const code = randomBytes(24).toString("base64url");
  db.prepare("INSERT INTO handoffs (hash, player_id, island_id, expires) VALUES (?, ?, ?, ?)").run(keyed("handoff", code), playerId, islandId, new Date(Date.now() + HANDOFF_MINUTES * 60_000).toISOString());
  return code;
}

export function takeHandoff(code: string): { player: Player; token: string; island: string | null } | null {
  const row = db.prepare("DELETE FROM handoffs WHERE hash = ? RETURNING player_id AS id, island_id AS island, expires").get(keyed("handoff", code)) as { id: string; island: string | null; expires: string } | undefined;
  if (!row || row.expires <= new Date().toISOString()) return null;
  const player = db.prepare("SELECT id, name FROM players WHERE id = ?").get(row.id) as Player | undefined;
  return player ? { player: { id: player.id, name: player.name }, token: openSession(player.id), island: row.island } : null;
}

for (const on of [onForget, onSignOut]) on.push((playerId) => db.prepare("DELETE FROM handoffs WHERE player_id = ?").run(playerId));
