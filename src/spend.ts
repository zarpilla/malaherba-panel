import { onForget } from "./accounts.ts";
import { db } from "./db.ts";
import type { Game } from "./games.ts";

// The money each game spends, as its server tells it: by day, and by player.

db.exec(`
  CREATE TABLE IF NOT EXISTS spend (game TEXT NOT NULL, day TEXT NOT NULL, usd REAL NOT NULL DEFAULT 0, PRIMARY KEY (game, day));
  CREATE TABLE IF NOT EXISTS player_spend (game TEXT NOT NULL, player_id TEXT NOT NULL, usd REAL NOT NULL DEFAULT 0, PRIMARY KEY (game, player_id));
  CREATE TABLE IF NOT EXISTS spend_told (game TEXT NOT NULL, id TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (game, id));
`);
onForget.push((playerId) => db.prepare("DELETE FROM player_spend WHERE player_id = ?").run(playerId));

const today = () => new Date().toISOString().slice(0, 10);
/** `id`: of this telling, so that one told twice counts once. */
export function addSpend(game: Game, id: string, entries: { player: string | null; day: string; usd: number }[]) {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM spend_told WHERE at < ?").run(new Date(Date.now() - 7 * 86_400_000).toISOString());
    if (db.prepare("INSERT OR IGNORE INTO spend_told (game, id, at) VALUES (?, ?, ?)").run(game.id, id, new Date().toISOString()).changes)
      for (const e of entries) {
        db.prepare("INSERT INTO spend (game, day, usd) VALUES (?, ?, ?) ON CONFLICT (game, day) DO UPDATE SET usd = usd + excluded.usd").run(game.id, e.day, e.usd);
        // (a player who is no more is not brought back)
        if (e.player) db.prepare("INSERT INTO player_spend (game, player_id, usd) SELECT ?, id, ? FROM players WHERE id = ? ON CONFLICT (game, player_id) DO UPDATE SET usd = usd + excluded.usd").run(game.id, e.usd, e.player);
      }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
export const spentToday = (game: Game) => (db.prepare("SELECT usd FROM spend WHERE game = ? AND day = ?").get(game.id, today()) as { usd: number } | undefined)?.usd ?? 0;
/** Spent from `from` to `to` (both days included). */
export const spentIn = (game: Game, from: string, to: string) => (db.prepare("SELECT COALESCE(SUM(usd), 0) AS usd FROM spend WHERE game = ? AND day >= ? AND day <= ?").get(game.id, from, to) as { usd: number }).usd;
export const spendDays = (game: Game) => db.prepare("SELECT day, usd FROM spend WHERE game = ? ORDER BY day DESC LIMIT 30").all(game.id);
export const spentBy = (game: Game, playerId: string) => (db.prepare("SELECT usd FROM player_spend WHERE game = ? AND player_id = ?").get(game.id, playerId) as { usd: number } | undefined)?.usd ?? 0;
