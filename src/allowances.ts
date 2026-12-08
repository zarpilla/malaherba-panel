import { randomUUID } from "node:crypto";
import { domainOf, emailOf, mailboxOf, onForget } from "./accounts.ts";
import { db, together } from "./db.ts";
import { DEMOS_A_DOMAIN, GAMES, unitOf, type Game, type Plan } from "./games.ts";
import { networkOf, WIDE, wideOf } from "./network.ts";
import { limitsOf, setting } from "./settings.ts";
import { keyed } from "./secret.ts";

// What each player has left of each game: in VERBA, inspirations, spent as what each call to the AI cost (task 991). The AI is
// for the demo, for subscribers and for whoever buys some; everything else in the game is free.
// What is given is written down as grants. Before a call some is taken from them (what it may cost), and when it is known
// what it did cost, the take is settled: some more is taken, or some given back. A kind with decimals is kept in thousandths.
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

/** What a kind of a game is kept in (thousandths, of one with decimals). */
const unitIn = (game: string, kind: string) => unitOf(GAMES.find((g) => g.id === game)?.kinds.find((k) => k.id === kind));

/** Everything kept about what a player was given, in a game or in all of them. */
export const grantsOf = (playerId: string, game: string | null = null) => ({
  entitlements: db.prepare("SELECT id, game, source, starts, ends FROM entitlements WHERE player_id = ? AND game = COALESCE(?, game)").all(playerId, game),
  grants: (db.prepare("SELECT game, kind, source, amount, used, starts, ends FROM grants WHERE player_id = ? AND game = COALESCE(?, game)").all(playerId, game) as { game: string; kind: string; source: string; amount: number; used: number; starts: string; ends: string | null }[]).map((g) => ({ ...g, amount: g.amount / unitIn(g.game, g.kind), used: g.used / unitIn(g.game, g.kind) })),
});

// What a take took, from which grants (task 991: one take may need several), and whether it was the demo's of a network.
db.exec("CREATE TABLE IF NOT EXISTS take_parts (game TEXT NOT NULL, take_id TEXT NOT NULL, grant_id INTEGER NOT NULL, n INTEGER NOT NULL, demo INTEGER NOT NULL DEFAULT 0)");
db.exec("CREATE INDEX IF NOT EXISTS take_parts_of ON take_parts (game, take_id)");
for (const c of ["settled"]) if (!(db.prepare("PRAGMA table_info(takes)").all() as { name: string }[]).some((x) => x.name === c)) db.exec(`ALTER TABLE takes ADD COLUMN ${c} INTEGER`);

// Where each take was counted for its network, if it was (what came before has no such column).
for (const c of ["network", "kind", "day", "wide"]) if (!(db.prepare("PRAGMA table_info(takes)").all() as { name: string }[]).some((x) => x.name === c)) db.exec(`ALTER TABLE takes ADD COLUMN ${c} TEXT`);

// Takes of before take_parts: one of their grant, each.
together(() => {
  for (const t of db.prepare("SELECT t.game, t.id, t.grant_id AS grantId, t.network, g.source FROM takes t JOIN grants g ON g.id = t.grant_id WHERE t.grant_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM take_parts p WHERE p.game = t.game AND p.take_id = t.id)").all() as { game: string; id: string; grantId: number; network: string | null; source: string }[])
    db.prepare("INSERT INTO take_parts (game, take_id, grant_id, n, demo) VALUES (?, ?, ?, 1, ?)").run(t.game, t.id, t.grantId, t.network && t.source === "demo" ? 1 : 0);
  db.prepare("UPDATE takes SET grant_id = NULL WHERE grant_id IS NOT NULL").run();
});

// VERBA's orders, readings and drawings became inspirations (task 991): what was left of the orders is left of them, one for
// one; the readings and the drawings go. The amounts of the subscription are its own again.
export const fromOrders = () => together(() => {
  if (!db.prepare("SELECT 1 FROM grants WHERE game = 'verba' AND kind IN ('orders', 'voice', 'drawings') LIMIT 1").get() && !db.prepare("SELECT 1 FROM settings WHERE game = 'verba' AND key LIKE '%.orders' LIMIT 1").get()) return;
  const parts = "SELECT p.rowid FROM take_parts p JOIN grants g ON g.id = p.grant_id WHERE p.game = 'verba' AND g.kind = 'orders'";
  db.exec(`UPDATE take_parts SET n = n * 1000 WHERE rowid IN (${parts})`);
  db.exec("DELETE FROM take_parts WHERE game = 'verba' AND grant_id IN (SELECT id FROM grants WHERE game = 'verba' AND kind IN ('voice', 'drawings'))");
  db.exec("UPDATE grants SET kind = 'inspirations', amount = amount * 1000, used = MIN(used, amount) * 1000 WHERE game = 'verba' AND kind = 'orders'");
  db.exec("DELETE FROM grants WHERE game = 'verba' AND kind IN ('voice', 'drawings')");
  db.exec("UPDATE network_use SET kind = 'inspirations', n = n * 1000 WHERE game = 'verba' AND kind = 'orders'");
  db.exec("DELETE FROM network_use WHERE game = 'verba' AND kind IN ('voice', 'drawings')");
  db.exec("UPDATE takes SET kind = 'inspirations' WHERE game = 'verba' AND kind = 'orders'");
  for (const k of ["demo", "email", "network"]) db.prepare("UPDATE settings SET key = ? WHERE game = 'verba' AND key = ?").run(`${k}.inspirations`, `${k}.orders`);
  db.exec("DELETE FROM settings WHERE game = 'verba' AND (key LIKE '%.orders' OR key LIKE '%.voice' OR key LIKE '%.drawings')");
});
fromOrders();

/** Takes of two days ago are settled: they can no longer be given back. */
export function forgetTakes() {
  const before = new Date(Date.now() - 2 * 86_400_000).toISOString();
  db.prepare("DELETE FROM take_parts WHERE (game, take_id) IN (SELECT game, id FROM takes WHERE at < ?)").run(before);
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
  const unit = (kind: string) => unitOf(game.kinds.find((k) => k.id === kind));
  /** So much of a kind, in what it is kept in. */
  const kept = (kind: string, n: number) => Math.round(n * unit(kind));

  /** Given once; again, it only takes the amount and the end of now (they were changed in the panel, or the entitlement made longer). `n`: in the kind's own units. */
  function grant(playerId: string, kind: string, source: string, n: number, starts: string, ends: string | null) {
    db.prepare("INSERT INTO grants (game, player_id, kind, source, amount, starts, ends) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (game, player_id, kind, source) DO UPDATE SET amount = excluded.amount, ends = excluded.ends WHERE ends IS NOT excluded.ends OR amount <> excluded.amount").run(game.id, playerId, kind, source, kept(kind, n), starts, ends);
  }

  /** Some more for a player, by hand. */
  const giveExtra = (playerId: string, kind: string, n: number) => grant(playerId, kind, `extra:${randomUUID()}`, n, new Date().toISOString(), null);

  /** Some more for a player, that never ends, given once for its `source` (a pack bought: `pack:<its payment>`). */
  const give = (playerId: string, kind: string, source: string, n: number) => db.prepare("INSERT OR IGNORE INTO grants (game, player_id, kind, source, amount, starts, ends) VALUES (?, ?, ?, ?, ?, ?, NULL)").run(game.id, playerId, kind, source, kept(kind, n), new Date().toISOString()).changes > 0;

  /** What is left of what was given for a `source` is over now (a pack whose money went back). */
  const takeAway = (source: string) => db.prepare("UPDATE grants SET amount = used WHERE game = ? AND source = ?").run(game.id, source);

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

  /** What a player has left, counted or not (the admin panel); in the kinds' own units. */
  function balance(playerId: string, at = new Date().toISOString()): Left {
    bringUpToDate(playerId, at);
    const out: Left = Object.fromEntries(game.kinds.map((k) => [k.id, 0]));
    for (const r of db.prepare("SELECT kind, SUM(MAX(amount - used, 0)) AS n FROM grants WHERE game = ? AND player_id = ? AND starts <= ? AND (ends IS NULL OR ends > ?) GROUP BY kind").all(game.id, playerId, at, at) as { kind: string; n: number }[]) if (r.kind in out) out[r.kind] = r.n / unit(r.kind);
    return out;
  }

  /**
   * The demo without an email is also its network's (its orders, if the game says so): whoever clears their browser is
   * another player, on the same network. How much is left to it today, in what the kind is kept in; null when it is not
   * limited. `ip`: as the game's server saw it. Networks are kept hashed, and for a day or two.
   */
  function network(playerId: string, kind: string, ip: string | undefined, at: string): { day: string; id: string; wide: string | null; left: number } | null {
    if (ip === undefined || !game.settings.some((s) => s.key === `network.${kind}`) || emailOf(playerId)) return null;
    const set = setting(game, `network.${kind}`);
    if (set === null) return null;
    const limit = kept(kind, set);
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
      out[k.id] -= Math.max(0, demo - net.left) / unit(k.id);
    }
    return out;
  }

  type Taken = { game: string; id: string; kind: string | null; network: string | null; day: string | null; wide: string | null; back: number; settled: number | null };
  const takenRow = (id: string) => db.prepare("SELECT game, id, kind, network, day, wide, back, settled FROM takes WHERE game = ? AND id = ?").get(game.id, id) as Taken | undefined;
  const partsOf = (id: string) => db.prepare("SELECT rowid, grant_id AS grantId, n, demo FROM take_parts WHERE game = ? AND take_id = ? ORDER BY rowid").all(game.id, id) as { rowid: number; grantId: number; n: number; demo: number }[];
  const countNetwork = (t: { network: string | null; wide: string | null; day: string | null; kind: string | null }, n: number) => {
    for (const which of [t.network, t.wide]) if (which && n) db.prepare("INSERT INTO network_use (game, day, network, kind, n) VALUES (?, ?, ?, ?, ?) ON CONFLICT (game, day, network, kind) DO UPDATE SET n = MAX(0, n + excluded.n)").run(game.id, t.day, which, t.kind, n);
  };

  /**
   * Takes `need` (in what the kind is kept in) from what a player has, what ends first going first, into the take `id`.
   * All of it, or nothing (`partly`: as much as there is). What it took.
   */
  function takeFrom(id: string, playerId: string, kind: string, need: number, net: ReturnType<typeof network>, at: string, partly: boolean): number {
    const rows = db.prepare("SELECT id, source, amount - used AS free FROM grants WHERE game = ? AND player_id = ? AND kind = ? AND used < amount AND starts <= ? AND (ends IS NULL OR ends > ?) ORDER BY ends IS NULL, ends, id").all(game.id, playerId, kind, at, at) as { id: number; source: string; free: number }[];
    let netLeft = net ? net.left : Infinity;
    const plan: { grant: number; n: number; demo: boolean }[] = [];
    let got = 0;
    for (const r of rows) {
      if (got >= need) break;
      const demo = r.source === "demo" && !!net;
      const n = Math.min(r.free, need - got, demo ? netLeft : Infinity);
      if (n <= 0) continue;
      plan.push({ grant: r.id, n, demo });
      got += n;
      if (demo) netLeft -= n;
    }
    if (got < need && !partly) return 0;
    for (const p of plan) {
      db.prepare("UPDATE grants SET used = used + ? WHERE id = ?").run(p.n, p.grant);
      db.prepare("INSERT INTO take_parts (game, take_id, grant_id, n, demo) VALUES (?, ?, ?, ?, ?)").run(game.id, id, p.grant, p.n, p.demo ? 1 : 0);
    }
    const fromDemo = plan.filter((p) => p.demo).reduce((s, p) => s + p.n, 0);
    if (net && fromDemo) countNetwork({ network: net.id, wide: net.wide, day: net.day, kind }, fromDemo);
    return got;
  }

  /** Gives back `n` (in what the kind is kept in, Infinity: all) of a take, the last taken first. */
  function giveFrom(t: Taken, n: number) {
    let demo = 0;
    for (const p of partsOf(t.id).reverse()) {
      if (n <= 0) break;
      const k = Math.min(p.n, n);
      db.prepare("UPDATE grants SET used = MAX(0, used - ?) WHERE id = ?").run(k, p.grantId);
      if (k === p.n) db.prepare("DELETE FROM take_parts WHERE rowid = ?").run(p.rowid);
      else db.prepare("UPDATE take_parts SET n = n - ? WHERE rowid = ?").run(k, p.rowid);
      if (p.demo) demo += k;
      n -= k;
    }
    if (demo) countNetwork(t, -demo);
  }

  /**
   * Takes `n` (the kind's own units; 1 when not said): what a call may cost. What ends first goes first. The game chooses the
   * id of each take, so that a call whose answer was lost can be given back, or made again, with no harm. False when there is
   * not so much left.
   */
  function take(id: string, playerId: string, kind: string, ip?: string, at = new Date().toISOString(), n = 1): boolean {
    return together(() => {
      const done = takenRow(id);
      if (done) return !done.back;
      let net: ReturnType<typeof network> = null;
      if (counted()) {
        bringUpToDate(playerId, at);
        net = network(playerId, kind, ip, at);
        if (!takeFrom(id, playerId, kind, Math.max(1, kept(kind, n)), net, at, false)) return false;
      }
      db.prepare("INSERT INTO takes (game, id, at, network, kind, day, wide) VALUES (?, ?, ?, ?, ?, ?, ?)").run(game.id, id, at, net?.id ?? null, kind, net?.day ?? null, net?.wide ?? null);
      return true;
    });
  }

  /**
   * What a take did cost, once it is known (the kind's own units): some more is taken, as much as there is (the rest is
   * the studio's), or some given back. Once: told again, it changes nothing. What the take cost in the end; null, a take
   * that is not known, or was given back.
   */
  function settle(id: string, playerId: string, n: number, ip?: string, at = new Date().toISOString()): number | null {
    return together(() => {
      const t = takenRow(id);
      if (!t || t.back || !t.kind) return null;
      const had = partsOf(id).reduce((s, p) => s + p.n, 0);
      if (t.settled !== null) return had / unit(t.kind);
      const want = Math.max(0, kept(t.kind, n));
      if (counted() && want > had) {
        const net = t.network ? network(playerId, t.kind, ip, at) : null;
        takeFrom(id, playerId, t.kind, want - had, net && net.id === t.network ? net : null, at, true);
      } else if (want < had) giveFrom(t, had - want);
      db.prepare("UPDATE takes SET settled = 1 WHERE game = ? AND id = ?").run(game.id, id);
      return partsOf(id).reduce((s, p) => s + p.n, 0) / unit(t.kind);
    });
  }

  /** Gives a take back, all of it, once. Before it was even taken (that call is late, or lost): it will not be. */
  function giveBack(id: string) {
    together(() => {
      const row = db.prepare("INSERT INTO takes (game, id, at, back) VALUES (?, ?, ?, 1) ON CONFLICT (game, id) DO UPDATE SET back = back + 1 RETURNING back").get(game.id, id, new Date().toISOString()) as { back: number };
      if (row.back !== 1) return;
      const t = takenRow(id);
      if (t) giveFrom(t, Infinity);
    });
  }

  return { counted, giveExtra, give, takeAway, isSubscriber, entitle, balance, left, take, settle, giveBack };
}

onForget.push((playerId) => {
  db.prepare("DELETE FROM take_parts WHERE grant_id IN (SELECT id FROM grants WHERE player_id = ?)").run(playerId);
  db.prepare("DELETE FROM grants WHERE player_id = ?").run(playerId);
  db.prepare("DELETE FROM entitlements WHERE player_id = ?").run(playerId);
  // The mailbox stays, hashed: deleting the account is no way to a second demo.
  db.prepare("UPDATE demo_given SET player_id = NULL WHERE player_id = ?").run(playerId);
});
