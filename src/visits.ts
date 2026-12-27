import { db } from "./db.ts";
import { range } from "./stats.ts";

// The visits of the studio's own site (malaherbasoft/public/visites.js), in the same anonymous counters as the games: one
// row a day, page and where it is come from, as the "game" WEB, that is not one of GAMES. A session is a page opened from
// outside the site, so the browser needs to keep nothing and say nothing of who it is.

export const WEB = "web";
/** Where a page is come from. "dins" is another page of the site (not a session); '' is a browser that asks not to be tracked. */
const FROM = ["dins", "directe", "cercador", "xarxes", "itch", "altres"];

const add = db.prepare("INSERT INTO counters (day, game, origin, ev, v, n) VALUES (?, 'web', ?, 'visita', ?, 1) ON CONFLICT (day, game, origin, ev, v) DO UPDATE SET n = n + 1");

/** {"joc": "web", "ev": "visita", "v": "vesper", "o": "directe"}, or with neither `v` nor `o`. False when it is not good. */
export function countVisit(body: unknown): boolean {
  const { ev, v = "", o = "" } = body as { ev?: unknown; v?: unknown; o?: unknown };
  if (ev !== "visita" || typeof v !== "string" || typeof o !== "string") return false;
  if (!(v === "" && o === "") && !(/^[a-z0-9-]{1,40}$/.test(v) && FROM.includes(o))) return false;
  add.run(new Date().toISOString().slice(0, 10), o, v);
  return true;
}

export interface Visits {
  sessions: number;
  pages: number;
  /** Each day with anything. */
  daily: { day: string; sessions: number; pages: number }[];
  /** Views of each page, and the sessions that began there. */
  byPage: Record<string, { views: number; entries: number }>;
  /** Sessions from each place. */
  from: Record<string, number>;
}

/** `days` days that end `ago` days back (today is one, and ago 0). */
export function visits(days: number, ago = 0): Visits {
  const out: Visits = { sessions: 0, pages: 0, daily: [], byPage: {}, from: {} };
  const rows = db.prepare("SELECT day, origin, v, n FROM counters WHERE game = 'web' AND ev = 'visita' AND day >= ? AND day <= ? ORDER BY day").all(...range(days, ago)) as { day: string; origin: string; v: string; n: number }[];
  for (const { day, origin, v, n } of rows) {
    const session = origin === "dins" ? 0 : n;
    if (out.daily.at(-1)?.day !== day) out.daily.push({ day, sessions: 0, pages: 0 });
    const d = out.daily.at(-1)!;
    d.pages += n;
    d.sessions += session;
    out.pages += n;
    out.sessions += session;
    const p = (out.byPage[v] ??= { views: 0, entries: 0 });
    p.views += n;
    p.entries += session;
    if (session) out.from[origin] = (out.from[origin] ?? 0) + session;
  }
  return out;
}
