import express from "express";
import { anonymousPlayer, cleanEmail, closeSession, codeWait, confirmEmail, deleteAccount, emailOf, everythingOf, isAnonymous, mailboxTaken, namedPlayer, newCode, renamePlayer, setNews, takeCode, throwaway, wantsNews, wouldReplaceEmail, type Player } from "./accounts.ts";
import { allowancesOf, grantsOf, standing } from "./allowances.ts";
import { bearer, clientIp, playerIp, fromGame, fromPlayer } from "./gameauth.ts";
import type { Game } from "./games.ts";
import { newHandoff, takeHandoff } from "./handoff.ts";
import { ipAllows } from "./limits.ts";
import { boughtCheck, buy, packsOf } from "./packs.ts";
import { backUrl, billingOf, checked, checkout, closePages, portal, refresh, sells, willBeCharged } from "./subscriptions.ts";
import { mailEnabled, sendCode } from "./mailer.ts";
import { savesOf } from "./saves.ts";
import { setting } from "./settings.ts";
import { originsOfPlayer, timeOfPlayer } from "./stats.ts";

// A player's account. The browser never comes here: its game's server passes it on, with its own key.

/** What confirming an email would add to the demo; null when there is one already, or nothing is counted. */
function offer(player: Player, game: Game) {
  if (emailOf(player.id) || !allowancesOf(game).counted()) return null;
  return Object.fromEntries(game.kinds.map((k) => [k.id, setting(game, `email.${k.id}`, player.id) ?? 0]));
}

export function accountOf(player: Player, game: Game, ip?: string) {
  const a = allowancesOf(game);
  return { id: player.id, name: player.name, anonymous: isAnonymous(player.id), email: emailOf(player.id), news: wantsNews(player.id), mail: mailEnabled(), subscriber: a.isSubscriber(player.id), left: a.left(player.id, ip), offer: offer(player, game), ...standing(game, player.id), forgetDays: game.settings.some((s) => s.key === "forgetDays") ? setting(game, "forgetDays") : null };
}
/** A name as it is kept, or null. (The game has said before whether it likes it.) */
const cleanName = (raw: unknown) => {
  const name = String(raw ?? "").trim().replace(/\s+/g, " ");
  return name.length >= 2 && name.length <= 24 && /^[\p{L}\p{N}][\p{L}\p{N} .'’-]*$/u.test(name) ? name : null;
};
const mail = (to: string, purpose: "signin" | "delete", code: string, locale: unknown, game: Game) =>
  // Not waited for: how long it takes says nothing either.
  void sendCode(to, purpose, code, String(locale ?? "en"), game).catch((err) => console.error("[mail] not sent:", err instanceof Error ? err.message : err));
const digits = (raw: unknown) => String(raw ?? "").replace(/\s/g, "");

export const accountRoutes = express.Router();

/** A new player: with no name, one of the server's. */
accountRoutes.post("/new", fromGame((_g, req, res) => {
  if (req.body?.name === undefined) {
    const { player, token } = anonymousPlayer();
    return res.status(201).json({ ...player, anonymous: true, token });
  }
  const name = cleanName(req.body.name);
  if (!name) return res.status(400).json({ error: "player.nameLength" });
  const made = namedPlayer(name);
  if (!made) return res.status(409).json({ error: "player.nameTaken" });
  res.status(201).json({ ...made.player, anonymous: false, token: made.token });
}));

accountRoutes.get("/", fromPlayer(async (player, g, req, res) => res.json({ ...accountOf(player, g, playerIp(req)), billing: await billingOf(g, player.id) })));

accountRoutes.post("/name", fromPlayer((player, g, req, res) => {
  const name = cleanName(req.body?.name);
  if (!name) return res.status(400).json({ error: "player.nameLength" });
  if (!renamePlayer(player.id, name)) return res.status(409).json({ error: "player.nameTaken" });
  res.json(accountOf({ ...player, name }, g, playerIp(req)));
}));

/** Sends a code to an address. The answer is the same whether anyone has it or not. */
accountRoutes.post("/email", fromPlayer((player, g, req, res) => {
  if (!mailEnabled()) return res.status(503).json({ error: "account.noMail" });
  const email = cleanEmail(req.body?.email);
  if (!email) return res.status(400).json({ error: "account.badEmail" });
  if (throwaway(email)) return res.status(400).json({ error: "account.throwaway" });
  const wait = codeWait(email, "signin", clientIp(req));
  if (wait) return res.status(429).json({ error: "account.wait", wait });
  if (!ipAllows(clientIp(req), "emails")) return res.status(429).json({ error: "account.tooMany" });
  const code = newCode(email, player.id, "signin", clientIp(req));
  if (!code) return res.status(429).json({ error: "account.tooMany" });
  mail(email, "signin", code, req.body?.locale, g);
  res.json({ ok: true });
}));

accountRoutes.post("/email/confirm", fromPlayer((player, g, req, res) => {
  const email = cleanEmail(req.body?.email);
  if (!ipAllows(clientIp(req), "tries")) return res.status(429).json({ error: "account.tooMany" });
  if (!email || !takeCode(email, player.id, "signin", digits(req.body?.code))) return res.status(400).json({ error: "account.badCode" });
  // (said only to who has shown that the address is theirs)
  if (mailboxTaken(player.id, email)) return res.status(409).json({ error: "account.sameMailbox" });
  if (wouldReplaceEmail(player.id, email)) return res.status(409).json({ error: "account.hasEmail" });
  const out = confirmEmail(player, email, bearer(req));
  res.json({ ...accountOf(out.player, g, playerIp(req)), ...(out.token ? { token: out.token } : {}), merged: out.merged });
}));

accountRoutes.post("/signout", fromPlayer((_player, _g, req, res) => {
  closeSession(bearer(req));
  res.json({ ok: true });
}));

/** A code to go on in another browser. `place`: where in the game (the game has checked that it is the player's). */
accountRoutes.post("/handoff", fromPlayer((player, _g, req, res) => {
  const place = req.body?.place;
  if (place !== undefined && (typeof place !== "string" || place.length > 100)) return res.status(400).json({ error: "bad place" });
  res.json({ code: newHandoff(player.id, place ?? null) });
}));

/** The other browser brings the code: it signs as the player from now on. */
accountRoutes.post("/handoff/take", fromGame((_g, req, res) => {
  if (!ipAllows(clientIp(req), "tries")) return res.status(429).json({ error: "account.tooMany" });
  const out = takeHandoff(String(req.body?.code ?? ""));
  if (!out) return res.status(400).json({ error: "account.badLink" });
  res.json({ id: out.player.id, name: out.player.name, token: out.token, place: out.island });
}));

// --- Privacy -----------------------------------------------------------------------------------

accountRoutes.post("/news", fromPlayer((player, g, req, res) => {
  if (req.body?.on === true && !emailOf(player.id)) return res.status(400).json({ error: "account.noEmail" });
  setNews(player.id, req.body?.on === true);
  res.json(accountOf(player, g, playerIp(req)));
}));

/** Everything kept here about the player. (The game adds its own.) */
accountRoutes.get("/export", fromPlayer((player, _g, _req, res) => res.json({ ...everythingOf(player.id), ...grantsOf(player.id), played: timeOfPlayer(player.id), playedFrom: originsOfPlayer(player.id), saves: savesOf(player.id) })));

/** The code that deletes the account, to the email it has. */
accountRoutes.post("/delete/code", fromPlayer((player, g, req, res) => {
  const email = emailOf(player.id);
  if (!email) return res.status(400).json({ error: "account.noEmail" });
  if (!mailEnabled()) return res.status(503).json({ error: "account.noMail" });
  const wait = codeWait(email, "delete", clientIp(req));
  if (wait) return res.status(429).json({ error: "account.wait", wait });
  if (!ipAllows(clientIp(req), "emails")) return res.status(429).json({ error: "account.tooMany" });
  const code = newCode(email, player.id, "delete", clientIp(req));
  if (!code) return res.status(429).json({ error: "account.tooMany" });
  mail(email, "delete", code, req.body?.locale, g);
  res.json({ ok: true });
}));

/** Deletes the account for good, in every game: with the code, or with no email, with the player's name written again. */
accountRoutes.post("/delete", fromPlayer((player, _g, req, res) => {
  if (willBeCharged(player.id)) return res.status(409).json({ error: "account.paying" });
  if (!ipAllows(clientIp(req), "tries")) return res.status(429).json({ error: "account.tooMany" });
  const email = emailOf(player.id);
  if (email ? !takeCode(email, player.id, "delete", digits(req.body?.code)) : String(req.body?.name ?? "") !== player.name) return res.status(400).json({ error: "account.badCode" });
  deleteAccount(player.id);
  // (a page to pay left open would be paid for nobody; if Stripe does not answer, the round of every hour tries again)
  void closePages().catch((err) => console.error("[stripe]", err instanceof Error ? err.message : err));
  console.log("[accounts] an account was deleted");
  res.json({ ok: true });
}));

// --- The subscription ------------------------------------------------------------------------------

/** What is asked of Stripe, and why it could not be. */
const withStripe = (f: (player: Player, g: Game, req: express.Request) => Promise<Record<string, unknown>>, on: (g: Game) => boolean = sells) =>
  fromPlayer(async (player, g, req, res) => {
    if (!on(g)) return res.status(404).json({ error: "billing.off" });
    if (!ipAllows(clientIp(req), "tries")) return res.status(429).json({ error: "account.tooMany" });
    try {
      const out = await f(player, g, req);
      res.status("error" in out ? 409 : 200).json(out);
    } catch (err) {
      console.error("[stripe]", err instanceof Error ? err.message : err);
      res.status(502).json({ error: "billing.down" });
    }
  });
/** `back`: where the game is. Its server says it, never the browser. */
const withBack = (f: (player: Player, g: Game, back: string, locale: unknown, req: express.Request) => Promise<Record<string, unknown>>, on?: (g: Game) => boolean) =>
  withStripe(async (player, g, req) => {
    const back = backUrl(req.body?.back);
    return back ? f(player, g, back, req.body?.locale, req) : { error: "billing.off" };
  }, on);
const sellsPacks = (g: Game) => packsOf(g).length > 0;

accountRoutes.post("/subscribe", withBack((player, g, back, locale) => checkout(g, player, back, locale)));
accountRoutes.post("/billing", withBack((player, _g, back, locale) => portal(player, back, locale), (g) => sells(g) || sellsPacks(g)));
/** A pack (task 991): Stripe's page to pay for it once. */
accountRoutes.post("/buy", withBack((player, g, back, locale, req) => buy(g, player, req.body?.pack, back, locale), sellsPacks));
/** Back from paying for one: Stripe is asked how it went. */
accountRoutes.post("/buy/check", withStripe(async (player, g, req) => ({ state: await boughtCheck(g, player, String(req.body?.session ?? "")) }), sellsPacks));
/** Back from Stripe's page of the subscription. (The notice of what was done there will come too.) */
accountRoutes.post("/billing/check", withStripe(async (player, g) => {
  await refresh(g, player.id);
  return { ok: true };
}));
/** Back from paying: Stripe is asked how it went. (Its notice will come too; whichever is first.) */
accountRoutes.post("/subscribe/check", withStripe(async (player, g, req) => ({ state: await checked(g, player, String(req.body?.session ?? "")) })));
