import express from "express";
import { adopt, playerOfSession, type Player } from "./accounts.ts";
import { allowancesOf, planOf, standing } from "./allowances.ts";
import { db } from "./db.ts";
import { eventsAfter } from "./events.ts";
import { fromGame, playerIp } from "./gameauth.ts";
import type { Game } from "./games.ts";
import { forTheGame } from "./settings.ts";
import { addSpend } from "./spend.ts";
import { count, valid, type Ev } from "./stats.ts";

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
serviceRoutes.post("/take", fromGame((g, req, res) => {
  const { id, player, kind } = (req.body ?? {}) as Record<string, unknown>;
  if (typeof id !== "string" || !ID.test(id) || !g.kinds.some((k) => k.id === kind)) return res.status(400).json({ error: "bad take" });
  if (typeof player !== "string" || !db.prepare("SELECT 1 FROM players WHERE id = ?").get(player)) return res.status(404).json({ error: "no such player" });
  const a = allowancesOf(g);
  res.json({ taken: a.take(id, player, kind as string, playerIp(req)), left: a.left(player, playerIp(req)), subscriber: a.isSubscriber(player) });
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

/** How much the game is played, as its server saw it: {ev, v, player}; with a player, it is also of their account. */
serviceRoutes.post("/play", fromGame((g, req, res) => {
  const { ev, player = null } = (req.body ?? {}) as { ev?: unknown; player?: unknown };
  const ok = valid(req.body, g);
  if (!ok || (player !== null && typeof player !== "string")) return res.status(400).json({ error: "bad event" });
  count(g, ev as Ev, ok[0], ok[1], player as string | null);
  res.json({ ok: true });
}));
