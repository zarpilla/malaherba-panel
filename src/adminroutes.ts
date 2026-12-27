import express from "express";
import { emailOf, isAnonymous, wantsNews } from "./accounts.ts";
import { addMonths, allowancesOf, endEntitlement, grantsOf } from "./allowances.ts";
import { db } from "./db.ts";
import { gameById, GAMES, keyOf, PLANS, urlOf, type Game } from "./games.ts";
import { testMode } from "./stripe.ts";
import { income, priceOf, subscriptionOf } from "./subscriptions.ts";
import { mailEnabled } from "./mailer.ts";
import { ownSettings, setSetting, setting, valid } from "./settings.ts";
import { spendDays, spentBy, spentIn, spentToday } from "./spend.ts";
import { counts, reportRoutes } from "./reports.ts";
import { originsOf, playersWhoPlayed, range, summaries, timeOf } from "./stats.ts";
import { visits } from "./visits.ts";

// The owner's pages: the players and, of each game, what they have left and have used, the money spent, and the settings,
// everyone's and a player's own. Only with the owner's session (app.ts). What is changed here is written down.

db.exec("CREATE TABLE IF NOT EXISTS admin_log (game TEXT NOT NULL, at TEXT NOT NULL, what TEXT NOT NULL)");
const note = (game: Game, what: string) => {
  db.prepare("INSERT INTO admin_log (game, at, what) VALUES (?, ?, ?)").run(game.id, new Date().toISOString(), what);
  console.log(`[admin] ${game.id}: ${what}`);
};

/** What only the game knows ({stats} or {tables}), from its server; null when it does not say. */
async function fromServer(g: Game, route: string): Promise<Record<string, unknown> | null> {
  if (!urlOf(g) || !keyOf(g)) return null;
  try {
    // (a redirect is not followed: the key is for this address only)
    const r = await fetch(`${urlOf(g)}/api/panel/${route}`, { headers: { "X-Game-Key": keyOf(g) }, redirect: "error", signal: AbortSignal.timeout(4000) });
    return r.ok ? ((await r.json()) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export const adminRoutes = express.Router();

/** What players report from inside the games: reports.ts. */
adminRoutes.use("/reports", reportRoutes);

const count = (sql: string, ...params: string[]) => (db.prepare(sql).get(...params) as { n: number }).n;
const today = () => new Date().toISOString().slice(0, 10);

/** A route of a game: 404 when there is none (or, `accounts`, when it has no accounts). */
const inGame = (f: (g: Game, req: express.Request, res: express.Response) => unknown, accounts = true): express.RequestHandler => async (req, res) => {
  const g = gameById(String(req.params.game));
  if (!g || (accounts && !g.accounts)) return void res.status(404).json({ error: "no such game" });
  await f(g, req, res);
};
/** How many days back the figures of how much is played go: ?days=, 30 when it does not say. */
const daysOf = (req: express.Request) => Math.min(3650, Math.max(1, Math.floor(Number(req.query.days)) || 30));
/** How many days back they end: ?ago=, 0 (today) when it does not say. Yesterday is days=1&ago=1. */
const agoOf = (req: express.Request) => Math.min(3650, Math.max(0, Math.floor(Number(req.query.ago)) || 0));

/** A game as the page draws it: what there is of it, and what each setting is. */
const described = (g: Game) => ({
  id: g.id,
  name: g.name,
  color: g.color,
  accounts: g.accounts,
  progress: g.progress,
  rooms: !!g.rooms,
  parts: g.parts ?? null,
  kinds: g.kinds,
  limits: g.limits,
  plans: PLANS,
  settings: g.settings.map((s) => ({ key: s.key, label: s.label, hint: s.hint, unit: s.unit, max: s.max, integer: s.integer, type: s.type, options: s.options, perPlayer: s.perPlayer, fallback: s.builtIn })),
  own: ownSettings(g),
});

function figures(g: Game) {
  if (!g.accounts) return {};
  const at = new Date().toISOString();
  return {
    counted: allowancesOf(g).counted(),
    key: !!keyOf(g),
    subscribers: count("SELECT COUNT(DISTINCT player_id) AS n FROM entitlements WHERE game = ? AND starts <= ? AND (ends IS NULL OR ends > ?)", g.id, at, at),
    players: count("SELECT COUNT(DISTINCT player_id) AS n FROM grants WHERE game = ?", g.id),
    spentToday: spentToday(g),
  };
}

/** Of a game with accounts, in the days chosen: who played, who was subscribed some of those days, and what was spent. */
function figuresIn(g: Game, days: number, ago: number) {
  if (!g.accounts) return null;
  const [from, to] = range(days, ago);
  const start = `${from}T00:00:00.000Z`;
  const end = new Date(Date.parse(`${to}T00:00:00.000Z`) + 86_400_000).toISOString();
  return {
    players: playersWhoPlayed(g, days, ago),
    subscribers: count("SELECT COUNT(DISTINCT player_id) AS n FROM entitlements WHERE game = ? AND starts < ? AND (ends IS NULL OR ends > ?)", g.id, end, start),
    spent: spentIn(g, from, to),
  };
}

/** Every game, and the accounts, that are of all of them. */
adminRoutes.get("/overview", (req, res) => {
  const days = daysOf(req);
  const ago = agoOf(req);
  const played = summaries(days, ago);
  res.json({
    days,
    ago,
    mail: mailEnabled(),
    smtp: !!process.env.SMTP_URL?.trim(),
    players: count("SELECT COUNT(*) AS n FROM players"),
    anonymous: count("SELECT COUNT(*) AS n FROM players WHERE anonymous = 1"),
    emails: count("SELECT COUNT(*) AS n FROM identities WHERE kind = 'email'"),
    activeToday: count("SELECT COUNT(DISTINCT player_id) AS n FROM sessions WHERE used_on = ?", today()),
    reports: counts(),
    web: visits(days, ago),
    games: GAMES.map((g) => ({ ...described(g), ...figures(g), played: played[g.id] ?? null, inRange: figuresIn(g, days, ago) })),
  });
});

adminRoutes.get("/games/:game", inGame(async (g, req, res) => {
  const days = daysOf(req);
  const ago = agoOf(req);
  const played = { days, ago, ...(summaries(days, ago)[g.id] ?? null), players: g.accounts ? playersWhoPlayed(g, days, ago) : null };
  if (!g.accounts) return res.json({ ...described(g), played });
  res.json({
  ...described(g),
  ...figures(g),
  played,
  stats: (await fromServer(g, "stats"))?.stats ?? null,
  income: { ...income(g), test: testMode(), webhook: !!process.env.STRIPE_WEBHOOK_SECRET?.trim(), charged: await priceOf(g) },
  ceiling: g.settings.some((s) => s.key === "dailyUsd") ? setting(g, "dailyUsd") : null,
  spend: spendDays(g),
  log: db.prepare("SELECT at, what FROM admin_log WHERE game = ? ORDER BY rowid DESC LIMIT 30").all(g.id),
  });
}, false));

// --- Settings ----------------------------------------------------------------------------------

/** {key: number | null}: what changes; null takes it back. Null when something is not well formed. */
function changes(g: Game, body: unknown, onlyPlayers: boolean): [string, number | null][] | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const list = Object.entries(body);
  return list.every(([key, n]) => {
    const s = g.settings.find((x) => x.key === key);
    return s && (!onlyPlayers || s.perPlayer) && (n === null || valid(s, n));
  })
    ? (list as [string, number | null][])
    : null;
}
const told = (list: [string, number | null][]) => list.map(([k, n]) => `${k} = ${n ?? "default"}`).join(", ");

adminRoutes.post("/games/:game/settings", inGame((g, req, res) => {
  const list = changes(g, req.body, false);
  if (!list) return res.status(400).json({ error: "bad settings" });
  for (const [k, n] of list) setSetting(g, k, n);
  if (list.length) note(g, `settings: ${told(list)}`);
  res.json(described(g));
}));

// --- Players -----------------------------------------------------------------------------------

const PAGE = 50;
adminRoutes.get("/games/:game/players", inGame((g, req, res) => {
  const q = String(req.query.q ?? "").trim().slice(0, 100);
  const page = Math.min(10_000, Math.max(0, Math.floor(Number(req.query.page)) || 0));
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const from = "FROM players p LEFT JOIN identities i ON i.player_id = p.id AND i.kind = 'email' WHERE (p.name LIKE ? ESCAPE '\\' OR i.subject LIKE ? ESCAPE '\\' OR p.id = ?)";
  const rows = db
    .prepare(
      `SELECT p.id, p.name, p.anonymous, p.created_at AS createdAt, i.subject AS email,
        (SELECT MAX(used_on) FROM sessions s WHERE s.player_id = p.id) AS usedOn,
        COALESCE((SELECT usd FROM player_spend u WHERE u.game = ? AND u.player_id = p.id), 0) AS usd
       ${from} ORDER BY p.created_at DESC, p.id LIMIT ? OFFSET ?`,
    )
    .all(g.id, like, like, q, PAGE, page * PAGE) as { id: string }[];
  const { isSubscriber } = allowancesOf(g);
  res.json({ total: count(`SELECT COUNT(*) AS n ${from}`, like, like, q), page, pageSize: PAGE, players: rows.map((r) => ({ ...r, subscriber: isSubscriber(r.id), origins: originsOf(g, r.id) })) });
}));

type Row = { id: string; name: string; createdAt: string };

async function details(g: Game, p: Row) {
  const a = allowancesOf(g);
  const left = a.balance(p.id); // first: what they are given as of now is written down
  return {
    ...p,
    anonymous: isAnonymous(p.id),
    email: emailOf(p.id),
    news: wantsNews(p.id),
    subscriber: a.isSubscriber(p.id),
    left,
    usd: spentBy(g, p.id),
    played: timeOf(g, p.id),
    origins: originsOf(g, p.id),
    subscription: subscriptionOf(g, p.id) ?? null,
    test: testMode(),
    game: { ...described(g), settings: described(g).settings.filter((s) => s.perPlayer).map((s) => ({ ...s, fallback: setting(g, s.key) })), own: ownSettings(g, p.id) },
    ...grantsOf(p.id, g.id),
    tables: (await fromServer(g, `players/${encodeURIComponent(p.id)}`))?.tables ?? null,
  };
}

/** A route about one player in a game. */
const about = (f: (g: Game, p: Row, req: express.Request, res: express.Response) => unknown) =>
  inGame(async (g, req, res) => {
    const p = db.prepare("SELECT id, name, created_at AS createdAt FROM players WHERE id = ?").get(String(req.params.id)) as Row | undefined;
    if (!p) return void res.status(404).json({ error: "no such player" });
    await f(g, p, req, res);
  });
const PLAYER = "/games/:game/players/:id";

adminRoutes.get(PLAYER, about(async (g, p, _req, res) => res.json(await details(g, p))));

adminRoutes.post(`${PLAYER}/settings`, about(async (g, p, req, res) => {
  const list = changes(g, req.body, true);
  if (!list) return res.status(400).json({ error: "bad settings" });
  for (const [k, n] of list) setSetting(g, k, n, p.id);
  if (list.length) note(g, `player ${p.id}: ${told(list)}`);
  res.json(await details(g, p));
}));

adminRoutes.post(`${PLAYER}/extra`, about(async (g, p, req, res) => {
  const { kind, n } = (req.body ?? {}) as { kind?: string; n?: unknown };
  const k = g.kinds.find((x) => x.id === kind);
  if (!k || typeof n !== "number" || !(k.perUsd ? n > 0 : Number.isInteger(n) && n >= 1) || n > 1_000_000) return res.status(400).json({ error: "bad extra" });
  allowancesOf(g).giveExtra(p.id, kind!, n as number);
  note(g, `player ${p.id}: ${n} ${kind} more`);
  res.json(await details(g, p));
}));

/** A subscription by hand, for so many months, or with no end. */
adminRoutes.post(`${PLAYER}/entitle`, about(async (g, p, req, res) => {
  const months = req.body?.months as unknown;
  if (months !== null && !(Number.isInteger(months) && (months as number) >= 1 && (months as number) <= 120)) return res.status(400).json({ error: "bad months" });
  const a = allowancesOf(g);
  if (a.isSubscriber(p.id)) return res.status(409).json({ error: "already a subscriber" });
  const at = new Date().toISOString();
  a.entitle(p.id, "gift", at, months === null ? null : addMonths(at, months as number));
  note(g, `player ${p.id}: a gift of ${months === null ? "no end" : `${months} months`}`);
  res.json(await details(g, p));
}));

/** Ends one given by hand. (One that is paid for is cancelled where it is paid.) */
adminRoutes.post(`${PLAYER}/entitlements/:entitlement/end`, about(async (g, p, req, res) => {
  const e = db.prepare("SELECT source FROM entitlements WHERE id = ? AND player_id = ? AND game = ?").get(String(req.params.entitlement), p.id, g.id) as { source: string } | undefined;
  if (!e) return res.status(404).json({ error: "no such entitlement" });
  if (e.source !== "gift") return res.status(409).json({ error: "not a gift" });
  endEntitlement(String(req.params.entitlement));
  note(g, `player ${p.id}: the gift ended`);
  res.json(await details(g, p));
}));
