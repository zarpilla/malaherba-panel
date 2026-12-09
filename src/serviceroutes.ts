import express from "express";
import { adopt, playerOfSession, type Player } from "./accounts.ts";
import { allowancesOf, planOf, standing } from "./allowances.ts";
import { db } from "./db.ts";
import { eventsAfter } from "./events.ts";
import { fromGame, playerIp } from "./gameauth.ts";
import type { Game } from "./games.ts";
import { forTheGame, setting } from "./settings.ts";
import { addSpend } from "./spend.ts";
import { count, originOf, valid, type Ev } from "./stats.ts";

// What a game's server asks for itself: who a token is, one of what a player has, the settings, what happened to the accounts.

export const serviceRoutes = express.Router();

const aboutPlayer = (g: Game, p: Player) => ({ ...p, subscriber: allowancesOf(g).isSubscriber(p.id), settings: forTheGame(g, p.id), standing: standing(g, p.id) });

/** Who a token signs as, or null. */
serviceRoutes.post("/whois", fromGame((g, req, res) => {
  const p = playerOfSession(String(req.body?.token ?? ""));
  res.json({ player: p ? aboutPlayer(g, p) : null });
}));

/** A player the game had before: they keep their id and their token here. */
serviceRoutes.post("/adopt", fromGame((g, req, res) => {
  const { id, name, token } = (req.body ?? {}) as Record<string, unknown>;
  if (![id, name, token].every((x) => typeof x === "string" && x.length >= 2 && x.length <= 100)) return res.status(400).json({ error: "bad player" });
  const p = adopt(g.id, { id: id as string, name: name as string }, token as string);
  res.json({ player: p ? aboutPlayer(g, p) : null });
}));

const ID = /^[A-Za-z0-9-]{8,64}$/;
/** How much of a kind: `usd`, what the AI cost (of a kind spent as that, task 991); otherwise `n`, 1 when not said. Null: not a good one. */
function amountOf(g: Game, kind: string, body: Record<string, unknown>): number | null {
  const k = g.kinds.find((x) => x.id === kind);
  const good = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0 && x < 10_000;
  if (k?.perUsd) return good(body.usd) ? body.usd * (setting(g, k.perUsd) ?? 0) : null;
  return body.n === undefined ? 1 : good(body.n) ? body.n : null;
}
serviceRoutes.post("/take", fromGame((g, req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const { id, player, kind } = body;
  const n = typeof kind === "string" ? amountOf(g, kind, body) : null;
  if (typeof id !== "string" || !ID.test(id) || !g.kinds.some((k) => k.id === kind) || n === null) return res.status(400).json({ error: "bad take" });
  if (typeof player !== "string" || !db.prepare("SELECT 1 FROM players WHERE id = ?").get(player)) return res.status(404).json({ error: "no such player" });
  const a = allowancesOf(g);
  res.json({ taken: a.take(id, player, kind as string, playerIp(req), undefined, n), left: a.left(player, playerIp(req)), subscriber: a.isSubscriber(player) });
}));
/** What a take did cost, once the call is over: `usd` (or `n`). What it cost in the end, and what is left. */
serviceRoutes.post("/settle", fromGame((g, req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const { id, player, kind } = body;
  const n = typeof kind === "string" ? amountOf(g, kind, body) : null;
  if (typeof id !== "string" || !ID.test(id) || !g.kinds.some((k) => k.id === kind) || n === null) return res.status(400).json({ error: "bad settle" });
  if (typeof player !== "string" || !db.prepare("SELECT 1 FROM players WHERE id = ?").get(player)) return res.status(404).json({ error: "no such player" });
  const a = allowancesOf(g);
  res.json({ cost: a.settle(id, player, n, playerIp(req)), left: a.left(player, playerIp(req)) });
}));
serviceRoutes.post("/giveback", fromGame((g, req, res) => {
  const id = req.body?.id;
  if (typeof id !== "string" || !ID.test(id)) return res.status(400).json({ error: "bad id" });
  allowancesOf(g).giveBack(id);
  res.json({ ok: true });
}));

serviceRoutes.get("/left/:player", fromGame((g, req, res) => {
  const player = String(req.params.player);
  if (!db.prepare("SELECT 1 FROM players WHERE id = ?").get(player)) return res.status(404).json({ error: "no such player" });
  res.json({ left: allowancesOf(g).left(player, playerIp(req)) });
}));

serviceRoutes.post("/spend", fromGame((g, req, res) => {
  const { id, entries } = (req.body ?? {}) as { id?: unknown; entries?: unknown };
  const good = (e: { player?: unknown; day?: unknown; usd?: unknown }) =>
    e && (e.player === null || typeof e.player === "string") && /^\d{4}-\d\d-\d\d$/.test(String(e.day)) && typeof e.usd === "number" && Number.isFinite(e.usd) && e.usd >= 0 && e.usd < 10_000;
  if (typeof id !== "string" || !ID.test(id) || !Array.isArray(entries) || entries.length > 2000 || !entries.every(good)) return res.status(400).json({ error: "bad spend" });
  addSpend(g, id, entries);
  res.json({ ok: true });
}));

/** The plan each of these players is in; null, one that is not known here. */
serviceRoutes.post("/plans", fromGame((g, req, res) => {
  const ids = req.body?.players as unknown;
  if (!Array.isArray(ids) || ids.length > 1000 || !ids.every((x) => typeof x === "string")) return res.status(400).json({ error: "bad players" });
  const known = db.prepare("SELECT 1 FROM players WHERE id = ?");
  res.json({ plans: Object.fromEntries(ids.map((id: string) => [id, known.get(id) ? planOf(g, id) : null])) });
}));

serviceRoutes.get("/settings", fromGame((g, _req, res) => res.json({ settings: forTheGame(g) })));

serviceRoutes.get("/events", fromGame((_g, req, res) => res.json({ events: eventsAfter(Math.max(0, Math.floor(Number(req.query.after)) || 0)) })));

/** How much the game is played, as its server saw it: {ev, v, player, o}; with a player, it is also of their account. `o`,
 * where it is played from (web, itch, escriptori), if the server knows it. */
serviceRoutes.post("/play", fromGame((g, req, res) => {
  const { ev, player = null, o } = (req.body ?? {}) as { ev?: unknown; player?: unknown; o?: unknown };
  const ok = valid(req.body, g);
  if (!ok || (player !== null && typeof player !== "string")) return res.status(400).json({ error: "bad event" });
  count(g, ev as Ev, ok[0], ok[1], player as string | null, originOf(o, ""));
  res.json({ ok: true });
}));
