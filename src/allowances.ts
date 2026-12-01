import { randomUUID } from "node:crypto";
import { domainOf, emailOf, mailboxOf, onForget } from "./accounts.ts";
import { db, together } from "./db.ts";
import { DEMOS_A_DOMAIN, type Game, type Plan } from "./games.ts";
import { networkOf, WIDE, wideOf } from "./network.ts";
import { limitsOf, setting } from "./settings.ts";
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
  CREATE TABLE IF NOT EXISTS network_use (game TEXT NOT NULL, day TEXT NOT NULL, network TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (game, day, network, kind));
  CREATE TABLE IF NOT EXISTS takes (game TEXT NOT NULL, id TEXT NOT NULL, grant_id INTEGER, at TEXT NOT NULL, back INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (game, id));
`);

// Until when an entitlement has been paid, when it is paid for (task 0272): the days of grace past it give no new month.
if (!(db.prepare("PRAGMA table_info(entitlements)").all() as { name: string }[]).some((x) => x.name === "paid")) db.exec("ALTER TABLE entitlements ADD COLUMN paid TEXT");

// The domain of each demo given (hashed), and when (task 0277): whoever owns a domain has as many addresses as they like.
for (const c of ["domain", "given_at"]) if (!(db.prepare("PRAGMA table_info(demo_given)").all() as { name: string }[]).some((x) => x.name === c)) db.exec(`ALTER TABLE demo_given ADD COLUMN ${c} TEXT`);
db.exec("CREATE INDEX IF NOT EXISTS demo_given_domain ON demo_given (game, domain, given_at)");
const DOMAIN_DAYS = 30;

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
  paid: string | null;
}

/** It ends then, and what was left of it is over then too. */
export function endEntitlement(id: string, at = new Date().toISOString()) {
  db.prepare("UPDATE entitlements SET ends = ? WHERE id = ? AND (ends IS NULL OR ends > ?)").run(at, id, at);
  db.prepare("UPDATE grants SET ends = ? WHERE source LIKE ? AND (ends IS NULL OR ends > ?)").run(at, `${id}:%`, at);
}

/** Everything kept about what a player was given, in a game or in all of them. */
export const grantsOf = (playerId: string, game: string | null = null) => ({
  entitlements: db.prepare("SELECT id, game, source, starts, ends FROM entitlements WHERE player_id = ? AND game = COALESCE(?, game)").all(playerId, game),
  grants: db.prepare("SELECT game, kind, source, amount, used, starts, ends FROM grants WHERE player_id = ? AND game = COALESCE(?, game)").all(playerId, game),
});

// Where each take was counted for its network, if it was (what came before has no such column).
for (const c of ["network", "kind", "day", "wide"]) if (!(db.prepare("PRAGMA table_info(takes)").all() as { name: string }[]).some((x) => x.name === c)) db.exec(`ALTER TABLE takes ADD COLUMN ${c} TEXT`);

/** Takes of two days ago are settled: they can no longer be given back. */
export function forgetTakes() {
  const before = new Date(Date.now() - 2 * 86_400_000).toISOString();
  db.prepare("DELETE FROM takes WHERE at < ?").run(before);
  db.prepare("DELETE FROM network_use WHERE day < ?").run(before.slice(0, 10));
}

/** The plan a player is in, in a game. */
export const planOf = (game: Game, playerId: string): Plan => (allowancesOf(game).isSubscriber(playerId) ? "subscriber" : emailOf(playerId) ? "email" : "demo");

/** Their plan, what it lets them have, and the next one's. */
export function standing(game: Game, playerId: string) {
  const plan = planOf(game, playerId);
  const next = plan === "demo" ? "email" : plan === "email" ? "subscriber" : null;
  return { plan, limits: limitsOf(game, plan, playerId), next: next && { plan: next, limits: limitsOf(game, next, playerId) } };
}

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
    db.prepare("SELECT id, source, starts, ends, paid FROM entitlements WHERE game = ? AND player_id = ? AND starts <= ? AND (ends IS NULL OR ends > ?) ORDER BY starts LIMIT 1").get(game.id, playerId, at, at) as Entitlement | undefined;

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
      const own = domainOf(email);
      const domain = own === null ? null : keyed("demo domain", own);
      const most = game.settings.some((x) => x.key === DEMOS_A_DOMAIN.key) ? setting(game, DEMOS_A_DOMAIN.key) : null;
      const since = new Date(Date.parse(at) - DOMAIN_DAYS * 86_400_000).toISOString();
      const full = domain !== null && most !== null && (db.prepare("SELECT COUNT(*) AS n FROM demo_given WHERE game = ? AND domain = ? AND given_at > ?").get(game.id, domain, since) as { n: number }).n >= most;
      if (!full) db.prepare("INSERT OR IGNORE INTO demo_given (game, mailbox, player_id, domain, given_at) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM demo_given WHERE game = ? AND player_id = ?)").run(game.id, mailbox, playerId, domain, at, game.id, playerId);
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
      // (half a day: what Stripe and we take for the same moment)
      const unpaid = e.paid !== null && Date.parse(addMonths(e.starts, month)) > Date.parse(e.paid) - 43_200_000;
      if (k.subscriberPer === "month") grant(playerId, k.id, `${e.id}:month ${month}`, unpaid ? 0 : amount("subscriber", k.id), addMonths(e.starts, month), until(addMonths(e.starts, month + 1)));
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

  /**
   * The demo without an email is also its network's (its orders, if the game says so): whoever clears their browser is
   * another player, on the same network. How many are left to it today; null when it is not limited. `ip`: as the game's
   * server saw it. Networks are kept hashed, and for a day or two.
   */
  function network(playerId: string, kind: string, ip: string | undefined, at: string): { day: string; id: string; wide: string | null; left: number } | null {
    if (ip === undefined || !game.settings.some((s) => s.key === `network.${kind}`) || emailOf(playerId)) return null;
    const limit = setting(game, `network.${kind}`);
    if (limit === null) return null;
    const day = at.slice(0, 10);
    const id = keyed("demo network", `${game.id} ${day} ${networkOf(ip)}`).slice(0, 24);
    const used = (of: string) => (db.prepare("SELECT n FROM network_use WHERE game = ? AND day = ? AND network = ? AND kind = ?").get(game.id, day, of, kind) as { n: number } | undefined)?.n ?? 0;
    const around = wideOf(ip);
    const wide = around ? keyed("demo network", `${game.id} ${day} ${around}`).slice(0, 24) : null;
    return { day, id, wide, left: Math.max(0, Math.min(limit - used(id), wide ? limit * WIDE - used(wide) : Infinity)) };
  }

  /** What a player has left, where they are now; null when nothing is counted. */
  function left(playerId: string, ip?: string, at = new Date().toISOString()): Left | null {
    if (!counted()) return null;
    const out = balance(playerId, at);
    for (const k of game.kinds) {
      const net = network(playerId, k.id, ip, at);
      if (!net) continue;
      const demo = (db.prepare("SELECT MAX(amount - used, 0) AS n FROM grants WHERE game = ? AND player_id = ? AND kind = ? AND source = 'demo'").get(game.id, playerId, k.id) as { n: number } | undefined)?.n ?? 0;
      out[k.id] -= Math.max(0, demo - net.left);
    }
    return out;
  }

  /**
   * Takes one; what ends first goes first. The game chooses the id of each take, so that a call whose answer was lost can be
   * given back, or made again, with no harm. False when there is none left.
   */
  function take(id: string, playerId: string, kind: string, ip?: string, at = new Date().toISOString()): boolean {
    return together(() => {
      const done = db.prepare("SELECT back FROM takes WHERE game = ? AND id = ?").get(game.id, id) as { back: number } | undefined;
      if (done) return !done.back;
      let grantId: number | null = null;
      let net: ReturnType<typeof network> = null;
      if (counted()) {
        bringUpToDate(playerId, at);
        net = network(playerId, kind, ip, at);
        // (with nothing left to the network, what is not the demo's still serves)
        const row = db
          .prepare("UPDATE grants SET used = used + 1 WHERE id = (SELECT id FROM grants WHERE game = ? AND player_id = ? AND kind = ? AND used < amount AND starts <= ? AND (ends IS NULL OR ends > ?) AND (source <> 'demo' OR ?) ORDER BY ends IS NULL, ends, id LIMIT 1) RETURNING id, source")
          .get(game.id, playerId, kind, at, at, !net || net.left > 0 ? 1 : 0) as { id: number; source: string } | undefined;
        if (!row) return false;
        grantId = row.id;
        if (row.source !== "demo") net = null;
        for (const which of net ? [net.id, net.wide] : []) if (which) db.prepare("INSERT INTO network_use (game, day, network, kind, n) VALUES (?, ?, ?, ?, 1) ON CONFLICT (game, day, network, kind) DO UPDATE SET n = n + 1").run(game.id, net!.day, which, kind);
      }
      db.prepare("INSERT INTO takes (game, id, grant_id, at, network, kind, day, wide) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(game.id, id, grantId, at, net?.id ?? null, net ? kind : null, net?.day ?? null, net?.wide ?? null);
      return true;
    });
  }

  /** Gives one back, once. Before it was even taken (that call is late, or lost): it will not be. */
  function giveBack(id: string) {
    together(() => {
      const row = db.prepare("INSERT INTO takes (game, id, at, back) VALUES (?, ?, ?, 1) ON CONFLICT (game, id) DO UPDATE SET back = back + 1 RETURNING grant_id AS grantId, back, network, kind, day, wide").get(game.id, id, new Date().toISOString()) as { grantId: number | null; back: number; network: string | null; kind: string | null; day: string | null; wide: string | null };
      if (row.grantId === null || row.back !== 1) return;
      db.prepare("UPDATE grants SET used = used - 1 WHERE id = ? AND used > 0").run(row.grantId);
      for (const which of [row.network, row.wide]) if (which) db.prepare("UPDATE network_use SET n = n - 1 WHERE game = ? AND day = ? AND network = ? AND kind = ? AND n > 0").run(game.id, row.day, which, row.kind);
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
