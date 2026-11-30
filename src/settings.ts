import { onForget } from "./accounts.ts";
import { db } from "./db.ts";
import { PLANS, type Game, type Plan, type Setting } from "./games.ts";

// The numbers the owner sets, of each game: for everyone (no player), and a player's own.

const EVERYONE = "";
db.exec("CREATE TABLE IF NOT EXISTS settings (game TEXT NOT NULL, player_id TEXT NOT NULL, key TEXT NOT NULL, n REAL NOT NULL, PRIMARY KEY (game, player_id, key))");
onForget.push((playerId) => db.prepare("DELETE FROM settings WHERE player_id = ?").run(playerId));

export const valid = (s: Setting, n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= s.max && (!s.integer || Number.isInteger(n));

/** Those set, for everyone or for a player. */
export function ownSettings(game: Game, playerId: string = EVERYONE): Record<string, number> {
  return Object.fromEntries((db.prepare("SELECT key, n FROM settings WHERE game = ? AND player_id = ?").all(game.id, playerId) as { key: string; n: number }[]).map((r) => [r.key, r.n]));
}

/** Sets one, or takes it back with null: a player's goes back to everyone's. */
export function setSetting(game: Game, key: string, n: number | null, playerId: string = EVERYONE) {
  if (n === null) db.prepare("DELETE FROM settings WHERE game = ? AND player_id = ? AND key = ?").run(game.id, playerId, key);
  else db.prepare("INSERT INTO settings (game, player_id, key, n) VALUES (?, ?, ?, ?) ON CONFLICT (game, player_id, key) DO UPDATE SET n = excluded.n").run(game.id, playerId, key, n);
}

/** What a setting is now: the player's own, else everyone's, else the built-in. */
export function setting(game: Game, key: string, playerId?: string | null): number | null {
  const s = game.settings.find((x) => x.key === key);
  if (!s) throw new Error(`${game.id} has no setting ${key}`);
  const of = (who: string) => (db.prepare("SELECT n FROM settings WHERE game = ? AND player_id = ? AND key = ?").get(game.id, who, key) as { n: number } | undefined)?.n;
  return (playerId && s.perPlayer ? of(playerId) : undefined) ?? of(EVERYONE) ?? s.builtIn;
}

/** What a plan lets a player have, with the player's own settings; null: no limit. */
export function limitsOf(game: Game, plan: Plan, playerId?: string): Record<string, number | null> {
  return Object.fromEntries(game.limits.map((l) => [l.id, setting(game, `limit.${plan}.${l.id}`, playerId)]));
}

/** Those the game's server works with itself (not the amounts, that are spent here, nor the limits, that come with the player). */
export function forTheGame(game: Game, playerId?: string): Record<string, number | null> {
  const amounts = new Set(game.kinds.flatMap((k) => PLANS.map((p) => `${p}.${k.id}`)));
  return Object.fromEntries(game.settings.filter((s) => !amounts.has(s.key) && !s.key.startsWith("limit.") && (!playerId || s.perPlayer)).map((s) => [s.key, setting(game, s.key, playerId)]));
}
