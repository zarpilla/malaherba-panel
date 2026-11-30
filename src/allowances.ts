import { randomUUID } from "node:crypto";
import { emailOf, mailboxOf, onForget } from "./accounts.ts";
import { db, together } from "./db.ts";
import type { Game, Plan } from "./games.ts";
import { setting } from "./settings.ts";
import { keyed } from "./secret.ts";

// What each player has left of each game: in VERBA, orders (1 for each call to the
// LLM), voice readings and new drawings. The AI is for the demo and for subscribers; everything else in the game is free.
// What is given is written down as grants, and one is taken from them, in a single statement, before any call to a provider.
//
// Where it comes from is kept apart: the demo, once without an email and once more for each mailbox; and the
// entitlements, whoever gives them (a subscription, a gift by hand), which give so much a month or a day.

export type Left = Record<string, number>;

db.exec(`
  CREATE TABLE IF NOT EXISTS grants (
    id INTEGER PRIMARY KEY,
    game TEXT NOT NULL,
    player_id TEXT NOT NULL REFERENCES players(id),
    kind TEXT NOT NULL,
    source TEXT NOT NULL,
    amount INTEGER NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    starts TEXT NOT NULL,
    ends TEXT,
    UNIQUE (game, player_id, kind, source)
  );
  CREATE TABLE IF NOT EXISTS entitlements (
    id TEXT PRIMARY KEY,
    game TEXT NOT NULL,
    player_id TEXT NOT NULL REFERENCES players(id),
    source TEXT NOT NULL,
    starts TEXT NOT NULL,
    ends TEXT
  );
  CREATE INDEX IF NOT EXISTS entitlements_of ON entitlements (player_id, game);
  CREATE TABLE IF NOT EXISTS demo_given (game TEXT NOT NULL, mailbox TEXT NOT NULL, player_id TEXT, PRIMARY KEY (game, mailbox));
  CREATE TABLE IF NOT EXISTS takes (game TEXT NOT NULL, id TEXT NOT NULL, grant_id INTEGER, at TEXT NOT NULL, back INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (game, id));
`);

/** A date some months later: the same day, or the last of a shorter month. */
export function addMonths(iso: string, n: number): string {
  const d = new Date(iso);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  return d.toISOString();
}

interface Entitlement {
  id: string;
  source: string;
  starts: string;
  ends: string | null;
}

/** It ends then, and what was left of it is over then too. */
export function endEntitlement(id: string, at = new Date().toISOString()) {
  db.prepare("UPDATE entitlements SET ends = ? WHERE id = ? AND (ends IS NULL OR ends > ?)").run(at, id, at);
  db.prepare("UPDATE grants SET ends = ? WHERE source LIKE ? AND (ends IS NULL OR ends > ?)").run(at, `${id}:%`, at);
}

/** A subscription to any game someone is still paying for: it is cancelled before the account is deleted. */
export const isPaying = (playerId: string, at = new Date().toISOString()) =>
  !!db.prepare("SELECT 1 FROM entitlements WHERE player_id = ? AND source <> 'gift' AND (ends IS NULL OR ends > ?)").get(playerId, at);

/** Everything kept about what a player was given, in a game or in all of them. */
export const grantsOf = (playerId: string, game: string | null = null) => ({
  entitlements: db.prepare("SELECT id, game, source, starts, ends FROM entitlements WHERE player_id = ? AND game = COALESCE(?, game)").all(playerId, game),
  grants: db.prepare("SELECT game, kind, source, amount, used, starts, ends FROM grants WHERE player_id = ? AND game = COALESCE(?, game)").all(playerId, game),
});

/** Takes of two days ago are settled: they can no longer be given back. */
export const forgetTakes = () => void db.prepare("DELETE FROM takes WHERE at < ?").run(new Date(Date.now() - 2 * 86_400_000).toISOString());

/** The allowances of a game. */
export function allowancesOf(game: Game) {
  const counted = () => setting(game, "counted") !== 0;

  /** Given once; again, it only takes the amount and the end of now (they were changed in the panel, or the entitlement made longer). */
  function grant(playerId: string, kind: string, source: string, n: number, starts: string, ends: string | null) {
    db.prepare("INSERT INTO grants (game, player_id, kind, source, amount, starts, ends) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (game, player_id, kind, source) DO UPDATE SET amount = excluded.amount, ends = excluded.ends WHERE ends IS NOT excluded.ends OR amount <> excluded.amount").run(game.id, playerId, kind, source, n, starts, ends);
  }

  /** Some more for a player, by hand. */
  const giveExtra = (playerId: string, kind: string, n: number) => grant(playerId, kind, `extra:${randomUUID()}`, n, new Date().toISOString(), null);

  const entitlementOf = (playerId: string, at: string) =>
    db.prepare("SELECT id, source, starts, ends FROM entitlements WHERE game = ? AND player_id = ? AND starts <= ? AND (ends IS NULL OR ends > ?) ORDER BY starts LIMIT 1").get(game.id, playerId, at, at) as Entitlement | undefined;

  const isSubscriber = (playerId: string | null | undefined, at = new Date().toISOString()) => !!playerId && !!entitlementOf(playerId, at);

  /** Entitles a player to the AI; `source` says who gave it ("gift", later "stripe"). Its id ends it. */
  function entitle(playerId: string, source: string, starts = new Date().toISOString(), ends: string | null = null): string {
    const id = randomUUID();
    db.prepare("INSERT INTO entitlements (id, game, player_id, source, starts, ends) VALUES (?, ?, ?, ?, ?, ?)").run(id, game.id, playerId, source, starts, ends);
    return id;
  }

  /** Writes down what a player is given as of now, if it was not yet. */
  function bringUpToDate(playerId: string, at: string) {
    const amount = (plan: Plan, kind: string) => setting(game, `${plan}.${kind}`, playerId) ?? 0;
    for (const k of game.kinds) grant(playerId, k.id, "demo", amount("demo", k.id), at, null);
    const email = emailOf(playerId);
    if (email) {
      const mailbox = keyed("mailbox", mailboxOf(email));
      db.prepare("INSERT OR IGNORE INTO demo_given (game, mailbox, player_id) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM demo_given WHERE game = ? AND player_id = ?)").run(game.id, mailbox, playerId, game.id, playerId);
      const mine = db.prepare("SELECT 1 FROM demo_given WHERE game = ? AND mailbox = ? AND player_id = ?").get(game.id, mailbox, playerId);
      if (mine) for (const k of game.kinds) grant(playerId, k.id, "demo-email", amount("email", k.id), at, null);
    }
    const e = entitlementOf(playerId, at);
    if (!e) return;
    let month = 0;
    while (addMonths(e.starts, month + 1) <= at) month++;
    const day = at.slice(0, 10);
    const until = (end: string) => (e.ends && e.ends < end ? e.ends : end);
    for (const k of game.kinds) {
      if (k.subscriberPer === "month") grant(playerId, k.id, `${e.id}:month ${month}`, amount("subscriber", k.id), addMonths(e.starts, month), until(addMonths(e.starts, month + 1)));
      else grant(playerId, k.id, `${e.id}:${day}`, amount("subscriber", k.id), `${day}T00:00:00.000Z`, until(new Date(Date.parse(day) + 86_400_000).toISOString()));
    }
  }

  /** What a player has left, counted or not (the admin panel). */
  function balance(playerId: string, at = new Date().toISOString()): Left {
    bringUpToDate(playerId, at);
    const out: Left = Object.fromEntries(game.kinds.map((k) => [k.id, 0]));
    for (const r of db.prepare("SELECT kind, SUM(MAX(amount - used, 0)) AS n FROM grants WHERE game = ? AND player_id = ? AND starts <= ? AND (ends IS NULL OR ends > ?) GROUP BY kind").all(game.id, playerId, at, at) as { kind: string; n: number }[]) if (r.kind in out) out[r.kind] = r.n;
    return out;
  }

  /** What a player has left, or null when nothing is counted. */
  const left = (playerId: string, at = new Date().toISOString()): Left | null => (counted() ? balance(playerId, at) : null);

  /**
   * Takes one; what ends first goes first. The game chooses the id of each take, so that a call whose answer was lost can be
   * given back, or made again, with no harm. False when there is none left.
   */
  function take(id: string, playerId: string, kind: string, at = new Date().toISOString()): boolean {
    return together(() => {
      const done = db.prepare("SELECT back FROM takes WHERE game = ? AND id = ?").get(game.id, id) as { back: number } | undefined;
      if (done) return !done.back;
      let grantId: number | null = null;
      if (counted()) {
        bringUpToDate(playerId, at);
        const row = db
          .prepare("UPDATE grants SET used = used + 1 WHERE id = (SELECT id FROM grants WHERE game = ? AND player_id = ? AND kind = ? AND used < amount AND starts <= ? AND (ends IS NULL OR ends > ?) ORDER BY ends IS NULL, ends, id LIMIT 1) RETURNING id")
          .get(game.id, playerId, kind, at, at) as { id: number } | undefined;
        if (!row) return false;
        grantId = row.id;
      }
      db.prepare("INSERT INTO takes (game, id, grant_id, at) VALUES (?, ?, ?, ?)").run(game.id, id, grantId, at);
      return true;
    });
  }

  /** Gives one back, once. Before it was even taken (that call is late, or lost): it will not be. */
  function giveBack(id: string) {
    together(() => {
      const row = db.prepare("INSERT INTO takes (game, id, at, back) VALUES (?, ?, ?, 1) ON CONFLICT (game, id) DO UPDATE SET back = back + 1 RETURNING grant_id AS grantId, back").get(game.id, id, new Date().toISOString()) as { grantId: number | null; back: number };
      if (row.grantId !== null && row.back === 1) db.prepare("UPDATE grants SET used = used - 1 WHERE id = ? AND used > 0").run(row.grantId);
    });
  }

  return { counted, giveExtra, isSubscriber, entitle, balance, left, take, giveBack };
}

onForget.push((playerId) => {
  db.prepare("DELETE FROM grants WHERE player_id = ?").run(playerId);
  db.prepare("DELETE FROM entitlements WHERE player_id = ?").run(playerId);
  // The mailbox stays, hashed: deleting the account is no way to a second demo.
  db.prepare("UPDATE demo_given SET player_id = NULL WHERE player_id = ?").run(playerId);
});
