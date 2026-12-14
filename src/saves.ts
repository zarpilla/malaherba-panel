import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import { cleanEmail, codeWait, deleteAccount, emailOf, mailboxTaken, newCode, onForget, onSignOut, playerWithEmail, takeCode, throwaway, type Player } from "./accounts.ts";
import { db, together } from "./db.ts";
import { gameById, type Game } from "./games.ts";
import { ipAllows } from "./limits.ts";
import { mailEnabled, sendCode } from "./mailer.ts";
import { keyed } from "./secret.ts";
import { closePages, willBeCharged } from "./subscriptions.ts";

// The saved games of the games with no server of their own (Vesper): with an email, the game goes on in another browser. The
// third thing open to the world (/api/save/<game>/...), straight from the browser, wherever the game is (the site, itch.io).
//
// It is the same account as everywhere, but the token is not: itch.io serves every game from the same origin, and any of
// them can read what another keeps. This one is only good for the saved game of its game: it is of no use in VERBA, and it
// deletes nothing without a code sent to the email.

/** A saved game at most: one of Vesper, whole, is some tens of kB. */
const MOST = 200_000;
const SESSION_DAYS = 180;
const now = () => new Date().toISOString();

db.exec(`
  CREATE TABLE IF NOT EXISTS save_sessions (
    hash TEXT PRIMARY KEY,
    player_id TEXT NOT NULL REFERENCES players(id),
    game TEXT NOT NULL,
    created_at TEXT NOT NULL,
    used_on TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS save_sessions_player ON save_sessions (player_id);
  CREATE TABLE IF NOT EXISTS saves (
    player_id TEXT NOT NULL REFERENCES players(id),
    game TEXT NOT NULL,
    rev INTEGER NOT NULL,
    format INTEGER NOT NULL,
    saved_at TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (player_id, game)
  );
`);
onForget.push((id) => {
  db.prepare("DELETE FROM save_sessions WHERE player_id = ?").run(id);
  db.prepare("DELETE FROM saves WHERE player_id = ?").run(id);
});
onSignOut.push((id) => void db.prepare("DELETE FROM save_sessions WHERE player_id = ?").run(id));

// --- Sessions, each of one game -----------------------------------------------------------------

function open(player: Player, game: Game): string {
  const token = randomBytes(24).toString("base64url");
  db.prepare("INSERT INTO save_sessions (hash, player_id, game, created_at, used_on) VALUES (?, ?, ?, ?, ?)").run(keyed("save session", token), player.id, game.id, now(), now().slice(0, 10));
  return token;
}
const close = (token: string) => void db.prepare("DELETE FROM save_sessions WHERE hash = ?").run(keyed("save session", token));
function playerOf(token: string, game: Game): Player | null {
  const hash = keyed("save session", token);
  const row = db.prepare("SELECT p.id, p.name, s.used_on AS usedOn FROM save_sessions s JOIN players p ON p.id = s.player_id WHERE s.hash = ? AND s.game = ?").get(hash, game.id) as (Player & { usedOn: string }) | undefined;
  if (!row) return null;
  const today = now().slice(0, 10);
  if (Date.parse(today) - Date.parse(row.usedOn) > SESSION_DAYS * 86_400_000) {
    close(token);
    return null;
  }
  if (row.usedOn !== today) db.prepare("UPDATE save_sessions SET used_on = ? WHERE hash = ?").run(today, hash);
  return { id: row.id, name: row.name };
}

// --- The saved game --------------------------------------------------------------------------------

interface Row {
  rev: number;
  format: number;
  saved_at: string;
  body: string;
}
const rowOf = (playerId: string, game: Game) => db.prepare("SELECT rev, format, saved_at, body FROM saves WHERE player_id = ? AND game = ?").get(playerId, game.id) as Row | undefined;
const shown = (r: Row | undefined) => (r ? { rev: r.rev, format: r.format, savedAt: r.saved_at, data: JSON.parse(r.body) as unknown } : null);

/**
 * Keeps a saved game over the one it comes from (`base`: its rev, 0 when there was none). If there is another one by now, from
 * another browser, nothing is written: the player chooses. A rev is never used twice, so that deleting and saving again is seen.
 */
function keep(playerId: string, game: Game, base: number, format: number, body: string): { rev: number; savedAt: string } | null {
  return together(() => {
    const was = rowOf(playerId, game);
    if ((was?.rev ?? 0) !== base) return null;
    const rev = Math.max(base + 1, Date.now());
    const savedAt = now();
    db.prepare("INSERT OR REPLACE INTO saves (player_id, game, rev, format, saved_at, body) VALUES (?, ?, ?, ?, ?, ?)").run(playerId, game.id, rev, format, savedAt, body);
    return { rev, savedAt };
  });
}

/** Of everything a player can read of theirs. */
export const savesOf = (playerId: string) =>
  (db.prepare("SELECT game, saved_at AS savedAt, body FROM saves WHERE player_id = ? ORDER BY game").all(playerId) as { game: string; savedAt: string; body: string }[]).map((r) => ({ game: r.game, savedAt: r.savedAt, data: JSON.parse(r.body) as unknown }));

// --- From the browser -------------------------------------------------------------------------------

/** In memory, a minute, from an address. */
const A_MINUTE = 60;
let calls = new Map<string, number>();
setInterval(() => (calls = new Map()), 60_000).unref();

const ipOf = (req: express.Request) => req.get("x-real-ip") ?? req.ip ?? "";
const bearer = (req: express.Request) => req.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
const digits = (raw: unknown) => String(raw ?? "").replace(/\s/g, "");
/** Who asks for a code, before there is any player: the code is only good for whoever has this. */
const ATTEMPT = /^[0-9a-f-]{36}$/;

const withGame = (f: (g: Game, req: express.Request, res: express.Response) => unknown): express.RequestHandler => (req, res) => {
  const g = gameById(String(req.params.game));
  if (!g?.saves) return void res.status(404).json({ error: "not found" });
  return void f(g, req, res);
};
const withPlayer = (f: (p: Player, g: Game, req: express.Request, res: express.Response) => unknown) =>
  withGame((g, req, res) => {
    const p = bearer(req) ? playerOf(bearer(req), g) : null;
    if (!p) return res.status(401).json({ error: "signedOut" });
    return f(p, g, req, res);
  });

export const saveRoutes = express.Router();
// No cookies: the token goes in a header, so any page may ask (it has to have one).
saveRoutes.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Methods", "GET, PUT, POST, DELETE");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Max-Age", "7200");
    return void res.status(204).end();
  }
  const n = (calls.get(ipOf(req)) ?? 0) + 1;
  calls.set(ipOf(req), n);
  if (n > A_MINUTE) return void res.status(429).json({ error: "tooMany" });
  next();
}, express.json({ limit: MOST + 10_000 }));

/** A code to an address. The answer is the same whether anyone has an account with it or not. */
saveRoutes.post("/:game/email", withGame((g, req, res) => {
  if (!mailEnabled()) return res.status(503).json({ error: "noMail" });
  const email = cleanEmail(req.body?.email);
  if (!email) return res.status(400).json({ error: "badEmail" });
  if (throwaway(email)) return res.status(400).json({ error: "throwaway" });
  const wait = codeWait(email, "signin", ipOf(req));
  if (wait) return res.status(429).json({ error: "tooMany", wait });
  if (!ipAllows(ipOf(req), "emails")) return res.status(429).json({ error: "tooMany" });
  const attempt = randomUUID();
  const code = newCode(email, attempt, "signin", ipOf(req));
  if (!code) return res.status(429).json({ error: "tooMany" });
  void sendCode(email, "signin", code, String(req.body?.lang ?? "en"), g).catch((err) => console.error("[mail] not sent:", err instanceof Error ? err.message : err));
  res.json({ attempt });
}));

/** The code: this browser signs as whoever has the email. Nobody has it: the account is made now. */
saveRoutes.post("/:game/enter", withGame((g, req, res) => {
  const email = cleanEmail(req.body?.email);
  const attempt = String(req.body?.attempt ?? "");
  if (!ipAllows(ipOf(req), "tries")) return res.status(429).json({ error: "tooMany" });
  if (!email || !ATTEMPT.test(attempt) || !takeCode(email, attempt, "signin", digits(req.body?.code))) return res.status(400).json({ error: "badCode" });
  if (mailboxTaken("", email)) return res.status(409).json({ error: "sameMailbox" });
  res.json({ token: open(playerWithEmail(email), g), email });
}));

saveRoutes.post("/:game/leave", withPlayer((_p, _g, req, res) => {
  close(bearer(req));
  res.json({ ok: true });
}));

saveRoutes.get("/:game", withPlayer((p, g, _req, res) => res.json({ email: emailOf(p.id), save: shown(rowOf(p.id, g)) })));

saveRoutes.put("/:game", withPlayer((p, g, req, res) => {
  const { base, format, data } = (req.body ?? {}) as Record<string, unknown>;
  const whole = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
  if (!whole(base) || !whole(format) || !data || typeof data !== "object" || Array.isArray(data)) return res.status(400).json({ error: "bad save" });
  const body = JSON.stringify(data);
  if (Buffer.byteLength(body) > MOST) return res.status(413).json({ error: "tooBig" });
  const kept = keep(p.id, g, base, format, body);
  if (!kept) return res.status(409).json({ error: "another" });
  res.json(kept);
}));

/** Only the saved game of this game; the account stays. */
saveRoutes.delete("/:game", withPlayer((p, g, _req, res) => {
  db.prepare("DELETE FROM saves WHERE player_id = ? AND game = ?").run(p.id, g.id);
  res.json({ ok: true });
}));

// --- Privacy: what there is of the player, and deleting the account (of every game, with a code) -----

// (what the account has in the other games is theirs to give: this token is only of this one)
saveRoutes.get("/:game/export", withPlayer((p, g, _req, res) => {
  res.json({ email: emailOf(p.id), saves: savesOf(p.id).filter((s) => s.game === g.id) });
}));

saveRoutes.post("/:game/delete/code", withPlayer((p, g, req, res) => {
  const email = emailOf(p.id);
  if (!email || !mailEnabled()) return res.status(503).json({ error: "noMail" });
  if (willBeCharged(p.id)) return res.status(409).json({ error: "paying" });
  const wait = codeWait(email, "delete", ipOf(req));
  if (wait) return res.status(429).json({ error: "tooMany", wait });
  if (!ipAllows(ipOf(req), "emails")) return res.status(429).json({ error: "tooMany" });
  const code = newCode(email, p.id, "delete", ipOf(req));
  if (!code) return res.status(429).json({ error: "tooMany" });
  void sendCode(email, "delete", code, String(req.body?.lang ?? "en"), g).catch((err) => console.error("[mail] not sent:", err instanceof Error ? err.message : err));
  res.json({ ok: true });
}));

saveRoutes.post("/:game/delete", withPlayer((p, _g, req, res) => {
  if (willBeCharged(p.id)) return res.status(409).json({ error: "paying" });
  if (!ipAllows(ipOf(req), "tries")) return res.status(429).json({ error: "tooMany" });
  const email = emailOf(p.id);
  if (!email || !takeCode(email, p.id, "delete", digits(req.body?.code))) return res.status(400).json({ error: "badCode" });
  deleteAccount(p.id);
  void closePages().catch((err) => console.error("[stripe]", err instanceof Error ? err.message : err));
  console.log("[accounts] an account was deleted");
  res.json({ ok: true });
}));
