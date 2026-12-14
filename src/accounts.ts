import { randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { db, together } from "./db.ts";
import { tell } from "./events.ts";
import { networkOf } from "./network.ts";
import { keyed } from "./secret.ts";

// Accounts (task 0173). A player exists from the moment the game opens, with a name of the server's; later they add an
// email, confirmed with a code of 6 digits typed in the game, and the city stays theirs. Kept apart: the player, the
// sessions that sign as them, and their identities (an email today; itch.io or Steam some day).

/**
 * How long a code lasts, how many wrong tries it stands, and how many are sent to an address a day: for whoever asks from a
 * network, and in all. One who asks for someone else's uses up their own, not the owner's (task 0276).
 */
export const CODE_MINUTES = 10;
export const CODE_TRIES = 5;
export const CODES_A_DAY = 8;
export const CODES_A_MAILBOX = 24;
const now = () => new Date().toISOString();
const inMinutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();

export interface Player {
  id: string;
  name: string;
}

db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    hash TEXT PRIMARY KEY,
    player_id TEXT NOT NULL REFERENCES players(id),
    created_at TEXT NOT NULL,
    used_on TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_player ON sessions (player_id);
  CREATE TABLE IF NOT EXISTS identities (
    kind TEXT NOT NULL,
    subject TEXT NOT NULL,
    player_id TEXT NOT NULL REFERENCES players(id),
    created_at TEXT NOT NULL,
    PRIMARY KEY (kind, subject)
  );
  CREATE INDEX IF NOT EXISTS identities_player ON identities (player_id);
  CREATE TABLE IF NOT EXISTS email_codes (
    who TEXT NOT NULL,
    player_id TEXT NOT NULL,
    purpose TEXT NOT NULL,
    hash TEXT NOT NULL,
    expires TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (who, player_id, purpose)
  );
  CREATE TABLE IF NOT EXISTS consents (player_id TEXT NOT NULL REFERENCES players(id), what TEXT NOT NULL, given_at TEXT NOT NULL, PRIMARY KEY (player_id, what));
  CREATE TABLE IF NOT EXISTS email_sends (day TEXT NOT NULL, who TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, who));
`);

// --- Sessions ----------------------------------------------------------------------------------

/** A session nobody uses for this long is over. */
const SESSION_DAYS = 180;

/** A new token that signs as this player; only its hash is kept. */
export function openSession(playerId: string): string {
  const token = randomBytes(24).toString("base64url");
  db.prepare("INSERT INTO sessions (hash, player_id, created_at, used_on) VALUES (?, ?, ?, ?)").run(keyed("session", token), playerId, now(), now().slice(0, 10));
  return token;
}

export function playerOfSession(token: string): Player | null {
  const hash = keyed("session", token);
  const row = db.prepare("SELECT p.id, p.name, s.used_on AS usedOn FROM sessions s JOIN players p ON p.id = s.player_id WHERE s.hash = ?").get(hash) as (Player & { usedOn: string }) | undefined;
  if (!row) return null;
  const today = now().slice(0, 10);
  if (row.usedOn !== today) {
    if (Date.parse(today) - Date.parse(row.usedOn) > SESSION_DAYS * 86_400_000) {
      closeSession(token);
      return null;
    }
    db.prepare("UPDATE sessions SET used_on = ? WHERE hash = ?").run(today, hash);
  }
  return { id: row.id, name: row.name };
}

/** Signs every other browser of a player out, and the links to come in as them are void. */
export function closeOtherSessions(playerId: string, token: string) {
  db.prepare("DELETE FROM sessions WHERE player_id = ? AND hash <> ?").run(playerId, keyed("session", token));
  for (const f of onSignOut) f(playerId);
}
/** What else lets someone in as a player says how to void it (the handoffs). */
export const onSignOut: ((playerId: string) => void)[] = [];

/** Signs this browser out. */
export function closeSession(token: string) {
  db.prepare("DELETE FROM sessions WHERE hash = ?").run(keyed("session", token));
}

// --- Anonymous players ---------------------------------------------------------------------------

/** A player with a name of the server's, for a browser that has just opened the game. */
export function anonymousPlayer(): { player: Player; token: string } {
  const id = randomUUID();
  for (;;) {
    const name = `Player ${randomInt(100_000, 1_000_000_000)}`;
    const made = db.prepare("INSERT OR IGNORE INTO players (id, name, created_at, anonymous) VALUES (?, ?, ?, 1)").run(id, name, now());
    if (made.changes) return { player: { id, name }, token: openSession(id) };
  }
}

export const isAnonymous = (playerId: string) => !!(db.prepare("SELECT anonymous FROM players WHERE id = ?").get(playerId) as { anonymous: number } | undefined)?.anonymous;

/** A player with a name of their own (already checked by the game); null when someone has it. */
export function namedPlayer(name: string): { player: Player; token: string } | null {
  const id = randomUUID();
  if (!db.prepare("INSERT OR IGNORE INTO players (id, name, created_at) VALUES (?, ?, ?)").run(id, name, now()).changes) return null;
  return { player: { id, name }, token: openSession(id) };
}

/**
 * A player of a game from before it had accounts here: they keep their id and their token. Only a game's server says so, and
 * never for a player that is not of its own making.
 */
export function adopt(game: string, player: Player, token: string): Player | null {
  return together(() => {
    const known = db.prepare("SELECT id, name, adopted_by AS by FROM players WHERE id = ?").get(player.id) as (Player & { by: string | null }) | undefined;
    // (with an email, they come in with it: an old token that was signed out must not come back)
    if (known && (known.by !== game || emailOf(player.id))) return null;
    let name = known?.name ?? player.name;
    if (!known) while (!db.prepare("INSERT OR IGNORE INTO players (id, name, adopted_by, created_at) VALUES (?, ?, ?, ?)").run(player.id, name, game, now()).changes) name = `${player.name.slice(0, 18)} ${randomInt(100, 100_000)}`;
    db.prepare("INSERT OR IGNORE INTO sessions (hash, player_id, created_at, used_on) VALUES (?, ?, ?, ?)").run(keyed("session", token), player.id, now(), now().slice(0, 10));
    return playerOfSession(token)?.id === player.id ? { id: player.id, name } : null;
  });
}

/** A name of the player's own (already checked). False when someone else has it. */
export function renamePlayer(playerId: string, name: string): boolean {
  if (db.prepare("SELECT 1 FROM players WHERE name = ? AND id <> ?").get(name, playerId)) return false;
  return together(() => {
    db.prepare("UPDATE players SET name = ?, anonymous = 0 WHERE id = ?").run(name, playerId);
    tell({ type: "rename", id: playerId, name });
    return true;
  });
}

// --- Emails --------------------------------------------------------------------------------------

/** The address as it is kept, or null when it is not one. */
export function cleanEmail(raw: unknown): string | null {
  const s = String(raw ?? "").trim().toLowerCase();
  return s.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(s) ? s : null;
}

/** The mailbox behind an address, however it is written ("a.b+x@gmail.com" is "ab@gmail.com"): it has one account, and one demo. */
export function mailboxOf(email: string): string {
  const at = email.lastIndexOf("@");
  const all = email.slice(0, at);
  let host = email.slice(at + 1);
  if (host === "googlemail.com") host = "gmail.com";
  let user = all.replace(/\+.*$/, "");
  if (host === "gmail.com") user = user.replaceAll(".", "");
  if (!user) user = all; // ("+a@" and "+b@" are not one)
  return `${user}@${host}`;
}

/** Where anyone has their mail: what is of the whole domain is not counted there. */
const EVERYONES = new Set(
  "gmail.com outlook.com hotmail.com live.com msn.com outlook.es hotmail.es hotmail.fr hotmail.it hotmail.co.uk live.co.uk yahoo.com yahoo.es yahoo.fr yahoo.it yahoo.de yahoo.co.uk ymail.com icloud.com me.com mac.com proton.me protonmail.com pm.me tutanota.com tuta.io fastmail.com gmx.com gmx.de gmx.net web.de t-online.de mail.com aol.com zoho.com orange.fr free.fr laposte.net wanadoo.fr libero.it tiscali.it virgilio.it telefonica.net movistar.es ono.com riseup.net disroot.org posteo.de mailbox.org yandex.com mail.ru qq.com 163.com naver.com xtec.cat gencat.cat tinet.cat".split(" "),
);
/** The domain someone has to own to make addresses of it (a name under co.uk and the like too); null where anyone has theirs. */
export function domainOf(email: string): string | null {
  const host = mailboxOf(email).split("@")[1];
  if (EVERYONES.has(host)) return null;
  const parts = host.split(".");
  const second = parts.length > 2 && parts.at(-1)!.length === 2 && /^(com?|org|net|edu|gov|gob|gub|ac|nom|ne|or|sch|ltd|plc|me)$/.test(parts.at(-2)!);
  const domain = parts.slice(second ? -3 : -2).join(".");
  return EVERYONES.has(domain) ? null : domain;
}

/** Addresses for ten minutes; more in EMAIL_BLOCKED (domains, with commas). */
const THROWAWAY = new Set(
  "10minutemail.com 20minutemail.com anonbox.net burnermail.io discard.email dispostable.com dropmail.me emailondeck.com fakeinbox.com getairmail.com getnada.com grr.la guerrillamail.biz guerrillamail.com guerrillamail.de guerrillamail.net guerrillamail.org guerrillamailblock.com inboxkitten.com mail.tm mailcatch.com maildrop.cc mailinator.com mailnesia.com mailsac.com mintemail.com moakt.com mohmal.com mytemp.email nada.email sharklasers.com spam4.me spamgourmet.com temp-mail.io temp-mail.org tempail.com tempmail.com tempmailo.com tempr.email throwawaymail.com trashmail.com trashmail.de yopmail.com yopmail.fr yopmail.net".split(" "),
);
export function throwaway(email: string): boolean {
  const extra = (process.env.EMAIL_BLOCKED ?? "").split(",").map((d) => d.trim().toLowerCase()).filter(Boolean);
  const parts = email.slice(email.lastIndexOf("@") + 1).split(".");
  return parts.some((_, i) => THROWAWAY.has(parts.slice(i).join(".")) || extra.includes(parts.slice(i).join(".")));
}

// The mailbox of each email, that only one account has (task 0279). Those from before: the first of each mailbox has it, and
// any other goes on as it was, by its own address.
if (!(db.prepare("PRAGMA table_info(identities)").all() as { name: string }[]).some((c) => c.name === "mailbox"))
  together(() => {
    db.exec("ALTER TABLE identities ADD COLUMN mailbox TEXT");
    const seen = new Set<string>();
    for (const { subject } of db.prepare("SELECT subject FROM identities WHERE kind = 'email' ORDER BY created_at, rowid").all() as { subject: string }[]) {
      const mailbox = mailboxOf(subject);
      if (seen.has(mailbox)) continue;
      seen.add(mailbox);
      db.prepare("UPDATE identities SET mailbox = ? WHERE kind = 'email' AND subject = ?").run(mailbox, subject);
    }
  });
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS identities_mailbox ON identities (kind, mailbox)");

export const emailOf = (playerId: string) => (db.prepare("SELECT subject FROM identities WHERE kind = 'email' AND player_id = ?").get(playerId) as { subject: string } | undefined)?.subject ?? null;
/** Whose an address is, as it is written: only with that one does anyone sign in (task 0288). */
const playerOfEmail = (email: string) => (db.prepare("SELECT player_id AS id FROM identities WHERE kind = 'email' AND subject = ?").get(email) as { id: string } | undefined)?.id ?? null;
const playerOfMailbox = (email: string) => (db.prepare("SELECT player_id AS id FROM identities WHERE kind = 'email' AND mailbox = ?").get(mailboxOf(email)) as { id: string } | undefined)?.id ?? null;
/**
 * The mailbox has someone else's account, under another way of writing it. It has no other (task 0279), and this address does
 * not sign in to it: not every mail server takes "a+x@" for "a@" (task 0288).
 */
export function mailboxTaken(playerId: string, email: string): boolean {
  const owner = playerOfEmail(email) ? null : playerOfMailbox(email);
  return owner !== null && owner !== playerId;
}

/** An account keeps its email (task 0271): with only a session of it, another cannot take its place. */
export const wouldReplaceEmail = (playerId: string, email: string) => emailOf(playerId) !== null && playerOfEmail(email) === null && playerOfMailbox(email) !== playerId;

export type Purpose = "signin" | "delete";

/**
 * Seconds between one code to an address and the next, for whoever asks from a network: another's do not make the owner
 * wait. In production even when not set (CODE_WAIT), in development only when it is. In memory: it is only a moment.
 */
const waitOf = () => {
  const raw = process.env.CODE_WAIT?.trim();
  return raw && Number.isFinite(Number(raw)) ? Number(raw) : process.env.NODE_ENV === "production" ? 30 : 0;
};
const lastCodes = new Map<string, number>();
const askedBy = (email: string, purpose: Purpose, ip?: string) => keyed("code wait", `${mailboxOf(email)} ${purpose} ${networkOf(ip)}`);
/** How many seconds are left until another code can be asked for; 0: now. */
export function codeWait(email: string, purpose: Purpose, ip?: string): number {
  const since = Date.now() - waitOf() * 1000;
  for (const [who, at] of lastCodes) if (at <= since) lastCodes.delete(who);
  const at = lastCodes.get(askedBy(email, purpose, ip));
  return at === undefined ? 0 : Math.ceil((at - since) / 1000);
}

/**
 * A code for this address, asked for by this player; null when too many were sent to it today. The one before is void.
 * `ip`: where they ask from. The account's own code to delete it is counted apart: nobody else can ask for one.
 */
export function newCode(email: string, playerId: string, purpose: Purpose, ip?: string): string | null {
  const who = keyed("mailbox", mailboxOf(email));
  const day = now().slice(0, 10);
  db.prepare("DELETE FROM email_sends WHERE day < ?").run(day);
  db.prepare("DELETE FROM email_codes WHERE expires < ?").run(now());
  const count = (whose: string, most: number) =>
    db.prepare("INSERT INTO email_sends (day, who, n) VALUES (?, ?, 1) ON CONFLICT (day, who) DO UPDATE SET n = n + 1 WHERE n < ?").run(day, whose, most).changes > 0;
  if (purpose === "delete") {
    if (!count(`${who} delete`, CODES_A_DAY)) return null;
  } else if (!count(`${who} ${keyed("code network", `${day} ${networkOf(ip)}`).slice(0, 24)}`, CODES_A_DAY) || !count(who, CODES_A_MAILBOX)) return null;
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  db.prepare("INSERT OR REPLACE INTO email_codes (who, player_id, purpose, hash, expires, tries) VALUES (?, ?, ?, ?, ?, 0)").run(keyed("email", email), playerId, purpose, keyed("code", `${email} ${playerId} ${purpose} ${code}`), inMinutes(CODE_MINUTES));
  lastCodes.set(askedBy(email, purpose, ip), Date.now());
  return code;
}

/** Is this the code? It works once, for the player who asked for it; a wrong one counts as a try. */
export function takeCode(email: string, playerId: string, purpose: Purpose, code: string): boolean {
  const who = keyed("email", email);
  const row = db.prepare("UPDATE email_codes SET tries = tries + 1 WHERE who = ? AND player_id = ? AND purpose = ? AND tries < ? AND expires > ? RETURNING hash").get(who, playerId, purpose, CODE_TRIES, now()) as { hash: string } | undefined;
  if (!row) return false;
  const right = timingSafeEqual(Buffer.from(row.hash, "hex"), Buffer.from(keyed("code", `${email} ${playerId} ${purpose} ${code}`), "hex"));
  if (right) db.prepare("DELETE FROM email_codes WHERE who = ? AND player_id = ? AND purpose = ?").run(who, playerId, purpose);
  return right;
}

/**
 * The email was confirmed by this player. New: it becomes theirs (instead of the one they had). Someone's already: this
 * browser signs in as them, and what a player with no email of their own had in the games goes to the account (each game is told: events.ts).
 * Whoever was in as this player before the email was theirs is signed out (`session`: the one that stays): the city may have
 * been opened with someone else's link (task 0270).
 * Returns who this browser is now, with a token when that changed.
 */
export function confirmEmail(player: Player, email: string, session?: string): { player: Player; token?: string; merged: boolean } {
  return together(() => {
    const theirs = playerOfEmail(email) ?? (playerOfMailbox(email) === player.id ? player.id : null);
    if (!theirs) {
      db.prepare("DELETE FROM identities WHERE kind = 'email' AND player_id = ?").run(player.id);
      db.prepare("INSERT INTO identities (kind, subject, player_id, created_at, mailbox) VALUES ('email', ?, ?, ?, ?)").run(email, player.id, now(), mailboxOf(email));
      if (session) closeOtherSessions(player.id, session);
      return { player, merged: false };
    }
    if (theirs === player.id) return { player, merged: false };
    const account = db.prepare("SELECT id, name FROM players WHERE id = ?").get(theirs) as unknown as Player;
    const merge = !db.prepare("SELECT 1 FROM identities WHERE player_id = ?").get(player.id);
    if (merge) {
      for (const f of onMerge) f(player.id, account.id);
      forgetPlayer(player.id);
      tell({ type: "merge", from: player.id, to: account.id, name: account.name });
    }
    return { player: account, token: openSession(account.id), merged: merge };
  });
}

/** Whoever has an address (its code has been typed): the account of that email, or a new one with it. (`mailboxTaken` goes first.) */
export function playerWithEmail(email: string): Player {
  const theirs = playerOfEmail(email);
  if (theirs) return db.prepare("SELECT id, name FROM players WHERE id = ?").get(theirs) as unknown as Player;
  const { player, token } = anonymousPlayer();
  closeSession(token); // (whoever calls opens one of its own)
  return confirmEmail(player, email).player;
}

/** What goes from a player with no email to the account they sign in as (the time played), before the first is forgotten. */
export const onMerge: ((from: string, to: string) => void)[] = [];

/** What else keeps something of a player says how to forget it (the allowances, the handoffs). */
export const onForget: ((playerId: string) => void)[] = [];

/** The player is gone: nothing signs as them any more. The games are told of it apart. */
export function forgetPlayer(playerId: string) {
  for (const f of onForget) f(playerId);
  db.prepare("DELETE FROM consents WHERE player_id = ?").run(playerId);
  db.prepare("DELETE FROM sessions WHERE player_id = ?").run(playerId);
  db.prepare("DELETE FROM identities WHERE player_id = ?").run(playerId);
  db.prepare("DELETE FROM email_codes WHERE player_id = ?").run(playerId);
  db.prepare("DELETE FROM players WHERE id = ?").run(playerId);
}

// --- Privacy (task 0175) -------------------------------------------------------------------------

/** News by email: only for whoever says so, and when they did; it can be taken back. */
export const wantsNews = (playerId: string) => !!db.prepare("SELECT 1 FROM consents WHERE player_id = ? AND what = 'news'").get(playerId);
export function setNews(playerId: string, on: boolean) {
  if (on) db.prepare("INSERT OR IGNORE INTO consents (player_id, what, given_at) VALUES (?, 'news', ?)").run(playerId, now());
  else db.prepare("DELETE FROM consents WHERE player_id = ? AND what = 'news'").run(playerId);
}

/** The account is deleted, with its email and sessions; the games are told, and delete theirs. */
export function deleteAccount(playerId: string) {
  together(() => {
    forgetPlayer(playerId);
    tell({ type: "delete", id: playerId });
  });
}

/** Everything kept here about a player, for them to read. */
export function everythingOf(playerId: string) {
  return {
    player: db.prepare("SELECT id, name, created_at AS createdAt FROM players WHERE id = ?").get(playerId),
    identities: db.prepare("SELECT kind, subject, created_at AS createdAt FROM identities WHERE player_id = ?").all(playerId),
    sessions: db.prepare("SELECT created_at AS createdAt, used_on AS usedOn FROM sessions WHERE player_id = ?").all(playerId),
    consents: db.prepare("SELECT what, given_at AS givenAt FROM consents WHERE player_id = ?").all(playerId),
  };
}
