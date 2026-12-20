import { onForget, onMerge } from "./accounts.ts";
import { db, together } from "./db.ts";
import { GAMES, type Game } from "./games.ts";

// How much each game is played. Two things, apart:
// - `counters`: of everyone, anonymous. One row a day, game, where it is played from, event and value, with a count; no
//   address, id or time of day (it was malaherbasoft/api until 2026-12). The games with no server of their own send it from
//   the browser (/api/e), the others through their server (/api/service/play).
// - `player_time`: of each account, a day at a time, only from a game's server that knows who plays. It goes with the
//   account: it is in what a player can read of theirs, and it is forgotten with them. `player_origin`, the same, with
//   where they play from: how many sessions of each origin, and the last day.

db.exec(`
  CREATE TABLE IF NOT EXISTS counters (
    day TEXT NOT NULL,
    game TEXT NOT NULL,
    origin TEXT NOT NULL DEFAULT '',
    ev TEXT NOT NULL,
    v TEXT NOT NULL,
    n INTEGER NOT NULL,
    PRIMARY KEY (day, game, origin, ev, v)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS player_time (
    game TEXT NOT NULL,
    player_id TEXT NOT NULL,
    day TEXT NOT NULL,
    sessions INTEGER NOT NULL DEFAULT 0,
    seconds INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (game, player_id, day)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS player_time_of ON player_time (player_id);
  CREATE TABLE IF NOT EXISTS player_origin (
    game TEXT NOT NULL,
    player_id TEXT NOT NULL,
    origin TEXT NOT NULL,
    sessions INTEGER NOT NULL,
    last TEXT NOT NULL,
    PRIMARY KEY (game, player_id, origin)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS player_origin_of ON player_origin (player_id);
`);
// Counted before there was an origin (until 2026-12-09): it stays, with none ('').
if (!(db.prepare("PRAGMA table_info(counters)").all() as { name: string }[]).some((c) => c.name === "origin")) {
  together(() => {
    db.exec(`
      ALTER TABLE counters RENAME TO counters_old;
      CREATE TABLE counters (day TEXT NOT NULL, game TEXT NOT NULL, origin TEXT NOT NULL DEFAULT '', ev TEXT NOT NULL, v TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, game, origin, ev, v)) WITHOUT ROWID;
      INSERT INTO counters (day, game, origin, ev, v, n) SELECT day, game, '', ev, v, n FROM counters_old;
      DROP TABLE counters_old;
    `);
  });
}
// Cota 90 was Resclosa 90 until 2026-12-20: what was counted then is Cota 90's.
const RENAMED: Record<string, string> = { "resclosa-90": "cota-90" };
together(() => {
  for (const [old, now] of Object.entries(RENAMED)) {
    db.prepare(
      `INSERT INTO counters (day, game, origin, ev, v, n) SELECT day, ?, origin, ev, v, n FROM counters WHERE game = ? AND true
       ON CONFLICT (day, game, origin, ev, v) DO UPDATE SET n = n + excluded.n`,
    ).run(now, old);
    db.prepare("DELETE FROM counters WHERE game = ?").run(old);
  }
});
onForget.push((playerId) => {
  for (const table of ["player_time", "player_origin"]) db.prepare(`DELETE FROM ${table} WHERE player_id = ?`).run(playerId);
});
// A player with no email who signs in as their account: the time they played is the account's.
onMerge.push((from, to) => {
  db.prepare(
    `INSERT INTO player_time (game, player_id, day, sessions, seconds) SELECT game, ?, day, sessions, seconds FROM player_time WHERE player_id = ? AND true
     ON CONFLICT (game, player_id, day) DO UPDATE SET sessions = sessions + excluded.sessions, seconds = seconds + excluded.seconds`,
  ).run(to, from);
  db.prepare(
    `INSERT INTO player_origin (game, player_id, origin, sessions, last) SELECT game, ?, origin, sessions, last FROM player_origin WHERE player_id = ? AND true
     ON CONFLICT (game, player_id, origin) DO UPDATE SET sessions = sessions + excluded.sessions, last = MAX(last, excluded.last)`,
  ).run(to, from);
});

/** A session cannot add more than this at once (forgotten tabs, odd clocks). */
export const MOST_SECONDS = 4 * 3600;
export type Ev = "nova" | "continua" | "acte" | "final" | "missio" | "fase" | "valora" | "desvalora" | "temps";
/** Where a game is played from: the studio's web, itch.io, the desktop version, localhost, or anywhere else. '' is not known. */
export const ORIGINS = ["web", "itch", "escriptori", "local", "altres"] as const;
export type Origin = (typeof ORIGINS)[number] | "";
/** What a game says of where it is played from: one of ORIGINS, anything else is "altres", and nothing is `none`. */
export const originOf = (o: unknown, none: Origin): Origin => (o == null ? none : (ORIGINS as readonly unknown[]).includes(o) ? (o as Origin) : "altres");
/** A new game or one carried on: each is a session. */
const SESSION: Ev[] = ["nova", "continua"];

/** An event as it comes: [its value, how much it adds], or null when it is not one. */
export function valid(body: unknown, game: Game): [string, number] | null {
  if (!body || typeof body !== "object") return null;
  const { ev } = body as { ev?: unknown };
  const raw = (body as { v?: unknown }).v;
  const v = raw == null ? "" : String(raw);
  switch (ev) {
    case "nova":
    case "continua":
      return v === "" ? ["", 1] : null;
    case "acte":
      return game.progress === "acts" && /^[2-9]$/.test(v) ? [v, 1] : null;
    case "final":
      return /^[a-z0-9_-]{1,40}$/.test(v) ? [v, 1] : null;
    case "missio":
      return game.progress === "missions" && /^[a-z0-9_-]{1,40}$/.test(v) ? [v, 1] : null;
    // A phase of a mission is reached: "<mission>:<n>", 0 when it starts. To see where players give up.
    case "fase":
      return game.progress === "missions" && /^[a-z0-9_-]{1,40}:\d{1,2}$/.test(v) ? [v, 1] : null;
    // A player gives a mission done 1 to 5 stars: "<mission>:<stars>". When they change it, the game takes the old one
    // back first ("desvalora", the same value), so that each player counts once.
    case "valora":
    case "desvalora":
      return game.progress === "missions" && /^[a-z0-9_-]{1,40}:[1-5]$/.test(v) ? [v, ev === "valora" ? 1 : -1] : null;
    case "temps": {
      const s = Number(v);
      return Number.isInteger(s) && s > 0 ? ["", Math.min(s, MOST_SECONDS)] : null;
    }
    default:
      return null;
  }
}

const today = () => new Date().toISOString().slice(0, 10);
const add = db.prepare("INSERT INTO counters (day, game, origin, ev, v, n) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (day, game, origin, ev, v) DO UPDATE SET n = n + excluded.n");
const addPlayer = db.prepare(
  `INSERT INTO player_time (game, player_id, day, sessions, seconds) VALUES (?, ?, ?, ?, ?)
   ON CONFLICT (game, player_id, day) DO UPDATE SET sessions = sessions + excluded.sessions, seconds = seconds + excluded.seconds`,
);

const addOrigin = db.prepare(
  `INSERT INTO player_origin (game, player_id, origin, sessions, last) VALUES (?, ?, ?, 1, ?)
   ON CONFLICT (game, player_id, origin) DO UPDATE SET sessions = sessions + 1, last = MAX(last, excluded.last)`,
);

/** Counts an event of everyone's; with `player` (from a game's server), also the account's time and where they play from. */
export function count(game: Game, ev: Ev, v: string, n: number, player: string | null = null, origin: Origin = "", day = today()) {
  // (a rating taken back is the rating's row, a count less)
  add.run(day, game.id, origin, ev === "desvalora" ? "valora" : ev, v, n);
  if (player && (SESSION.includes(ev) || ev === "temps") && db.prepare("SELECT 1 FROM players WHERE id = ?").get(player)) {
    addPlayer.run(game.id, player, day, SESSION.includes(ev) ? 1 : 0, ev === "temps" ? n : 0);
    if (origin && SESSION.includes(ev)) addOrigin.run(game.id, player, origin, day);
  }
}

/** The body of /api/e: {"joc": "ferro-9", "ev": "acte", "v": "2", "o": "web"}. False when it is not good. */
export function countFromBrowser(body: unknown): boolean {
  const said = (body as { joc?: unknown } | null)?.joc;
  // (a tab opened before a game was renamed still says the old name)
  const id = typeof said === "string" && Object.hasOwn(RENAMED, said) ? RENAMED[said] : said;
  const game = GAMES.find((g) => g.id === id);
  const ok = game && valid(body, game);
  if (!game || !ok) return false;
  // With no "o": a game built before 2026-12-09. Those on the web and Vesper were published again then; what is left of them
  // is on itch.io, which is not uploaded again for now.
  count(game, (body as { ev: Ev }).ev, ok[0], ok[1], null, originOf((body as { o?: unknown }).o, "itch"));
  return true;
}

export interface Summary {
  sessions: number;
  news: number;
  carriedOn: number;
  minutes: number;
  /** Minutes a session; null without sessions. */
  perSession: number | null;
  /** How many reached each act, mission or ending. */
  acts: Record<string, number>;
  missions: Record<string, number>;
  /** How many reached each phase of each mission: {mission: {phase: n}}, phase 0 is starting it. */
  phases: Record<string, Record<string, number>>;
  endings: Record<string, number>;
  /** How many gave each mission so many stars: {mission: {stars: n}}. */
  ratings: Record<string, Record<string, number>>;
  /** Each day with anything: sessions and minutes, and the sessions of each origin. */
  daily: { day: string; sessions: number; minutes: number; origins: Partial<Record<Origin, number>> }[];
  /** Where it is played from: sessions and minutes of each origin ('' is not known). */
  origins: Partial<Record<Origin, { sessions: number; minutes: number }>>;
}

const dayAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
/** The first and the last day of `days` days that end `ago` days back (0 is today). */
export const range = (days: number, ago = 0) => [dayAgo(ago + days - 1), dayAgo(ago)];

/** Of every game, `days` days that end `ago` days back (today is one, and ago 0). */
export function summaries(days: number, ago = 0): Record<string, Summary> {
  const out: Record<string, Summary> = {};
  const of = (game: string) => (out[game] ??= { sessions: 0, news: 0, carriedOn: 0, minutes: 0, perSession: null, acts: {}, missions: {}, phases: {}, endings: {}, ratings: {}, daily: [], origins: {} });
  const rows = db.prepare("SELECT day, game, origin, ev, v, n FROM counters WHERE day >= ? AND day <= ? ORDER BY day").all(...range(days, ago)) as { day: string; game: string; origin: Origin; ev: Ev; v: string; n: number }[];
  const seconds: Record<string, number> = {};
  const daily = new Map<string, { day: string; sessions: number; seconds: number; origins: Partial<Record<Origin, number>> }>();
  const originSeconds = new Map<string, Partial<Record<Origin, number>>>();
  for (const r of rows) {
    const s = of(r.game);
    const d = daily.get(`${r.game} ${r.day}`) ?? { day: r.day, sessions: 0, seconds: 0, origins: {} };
    daily.set(`${r.game} ${r.day}`, d);
    const o = () => (s.origins[r.origin] ??= { sessions: 0, minutes: 0 });
    if (SESSION.includes(r.ev)) {
      if (r.ev === "nova") s.news += r.n;
      else s.carriedOn += r.n;
      d.sessions += r.n;
      d.origins[r.origin] = (d.origins[r.origin] ?? 0) + r.n;
      o().sessions += r.n;
    } else if (r.ev === "temps") {
      seconds[r.game] = (seconds[r.game] ?? 0) + r.n;
      d.seconds += r.n;
      const os = originSeconds.get(r.game) ?? {};
      originSeconds.set(r.game, os);
      os[r.origin] = (os[r.origin] ?? 0) + r.n;
      o();
    } else if (r.ev === "acte") s.acts[r.v] = (s.acts[r.v] ?? 0) + r.n;
    else if (r.ev === "missio") s.missions[r.v] = (s.missions[r.v] ?? 0) + r.n;
    else if (r.ev === "fase") {
      const [m, k] = r.v.split(":");
      const ph = (s.phases[m] ??= {});
      ph[k] = (ph[k] ?? 0) + r.n;
    }
    else if (r.ev === "valora") {
      const [m, k] = r.v.split(":");
      const st = (s.ratings[m] ??= {});
      st[k] = (st[k] ?? 0) + r.n;
    }
    else if (r.ev === "final") s.endings[r.v] = (s.endings[r.v] ?? 0) + r.n;
  }
  // (a rating taken back in this range, given before it: not below none)
  for (const s of Object.values(out)) for (const st of Object.values(s.ratings)) for (const k of Object.keys(st)) st[k] = Math.max(0, st[k]);
  for (const [key, d] of daily) of(key.split(" ")[0]).daily.push({ day: d.day, sessions: d.sessions, minutes: Math.round(d.seconds / 60), origins: d.origins });
  for (const [game, os] of originSeconds) for (const [origin, n] of Object.entries(os)) of(game).origins[origin as Origin]!.minutes = Math.round(n / 60);
  for (const [game, s] of Object.entries(out)) {
    s.sessions = s.news + s.carriedOn;
    s.minutes = Math.round((seconds[game] ?? 0) / 60);
    s.perSession = s.sessions ? Math.round(((seconds[game] ?? 0) / 60 / s.sessions) * 10) / 10 : null;
  }
  return out;
}

/** What a player has played of a game: sessions, minutes, days and the last one. */
export function timeOf(game: Game, playerId: string) {
  const r = db.prepare("SELECT COALESCE(SUM(sessions), 0) AS sessions, COALESCE(SUM(seconds), 0) AS seconds, COUNT(*) AS days, MAX(day) AS last FROM player_time WHERE game = ? AND player_id = ?").get(game.id, playerId) as {
    sessions: number;
    seconds: number;
    days: number;
    last: string | null;
  };
  return { sessions: r.sessions, minutes: Math.round(r.seconds / 60), days: r.days, last: r.last };
}

/** Where a player plays a game from, most first: sessions and the last day. Empty when it is not known. */
export const originsOf = (game: Game, playerId: string) =>
  db.prepare("SELECT origin, sessions, last FROM player_origin WHERE game = ? AND player_id = ? ORDER BY sessions DESC, last DESC").all(game.id, playerId) as { origin: Origin; sessions: number; last: string }[];
export const originsOfPlayer = (playerId: string) => db.prepare("SELECT game, origin, sessions, last FROM player_origin WHERE player_id = ? ORDER BY game, origin").all(playerId);

/** Of everything a player can read of theirs. */
export const timeOfPlayer = (playerId: string) =>
  db.prepare("SELECT game, day, sessions, seconds FROM player_time WHERE player_id = ? ORDER BY game, day").all(playerId);

/** How many accounts played a game in `days` days that end `ago` days back. */
/**
 * The accounts that played `game` in those days: those whose time it told, and those who came in. A session only keeps
 * its first and its last day, so one who played before and also after the days, with the same session, is missed. The
 * sessions are of every game with accounts: while VERBA is the only one, they are its.
 */
export function playersWhoPlayed(game: Game, days: number, ago = 0) {
  const [from, to] = range(days, ago);
  const sessions = GAMES.filter((g) => g.accounts).length === 1
    ? "UNION SELECT player_id FROM sessions WHERE (used_on >= ?1 AND used_on <= ?2) OR (substr(created_at, 1, 10) >= ?1 AND substr(created_at, 1, 10) <= ?2)"
    : "";
  return (db.prepare(`SELECT COUNT(*) AS n FROM (SELECT player_id FROM player_time WHERE game = ?3 AND day >= ?1 AND day <= ?2 ${sessions})`).get(from, to, game.id) as { n: number }).n;
}

// --- From the browser, at most so many a minute from an address -----------------------------------

/** The addresses are only kept here, in memory, for a minute. */
const A_MINUTE = 60;
let calls = new Map<string, number>();
setInterval(() => (calls = new Map()), 60_000).unref();
export function allowed(ip: string): boolean {
  const n = (calls.get(ip) ?? 0) + 1;
  calls.set(ip, n);
  return n <= A_MINUTE;
}
