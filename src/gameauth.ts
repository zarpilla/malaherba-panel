import { createHash, timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import { playerOfSession, type Player } from "./accounts.ts";
import { GAMES, keyOf, type Game } from "./games.ts";

// A game's server signs with its key (X-Game-Key). What it asks for a player carries the player's token too.

const hash = (s: string) => createHash("sha256").update(s).digest();
export const same = (a: string, b: string) => timingSafeEqual(hash(a), hash(b));

export function gameOf(req: Request): Game | null {
  const key = req.get("x-game-key") ?? "";
  if (!key) return null;
  return GAMES.find((g) => keyOf(g) && same(key, keyOf(g))) ?? null;
}
export const fromGame = (f: (game: Game, req: Request, res: Response) => unknown): RequestHandler => async (req, res) => {
  const g = gameOf(req);
  if (!g) return void res.status(403).json({ error: "key" });
  await f(g, req, res);
};
export const bearer = (req: Request) => req.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
export const fromPlayer = (f: (player: Player, game: Game, req: Request, res: Response) => unknown) =>
  fromGame(async (g, req, res) => {
    const player = bearer(req) ? playerOfSession(bearer(req)) : null;
    if (!player) return void res.status(401).json({ error: "player.unknown" });
    await f(player, g, req, res);
  });
/** The player's address, as the game's server saw it; undefined when it asks for no player in front of it. */
export const playerIp = (req: Request) => req.get("x-client-ip");
/** The same, or the address of whoever asks. */
export const clientIp = (req: Request) => playerIp(req) ?? req.ip;
