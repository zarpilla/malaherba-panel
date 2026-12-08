import { randomUUID } from "node:crypto";
import { emailOf, onForget, type Player } from "./accounts.ts";
import { allowancesOf } from "./allowances.ts";
import { db } from "./db.ts";
import { gameById, type Game, type Pack } from "./games.ts";
import { setting } from "./settings.ts";
import { managed, stripe, StripeError, stripeOn } from "./stripe.ts";

// What is bought once, besides the subscription (task 991): so much of a kind, that never ends. Whoever buys one stays in
// the plan they were in (with an email: Stripe's page asks for one, and it is theirs). As with the subscription, Stripe is
// the one that knows: a notice, coming back from paying or the round of every hour only make the panel ask it how the page
// ended, and what was paid is given once, whichever comes first.

db.exec(`
  CREATE TABLE IF NOT EXISTS packs (
    session TEXT PRIMARY KEY,
    game TEXT NOT NULL,
    player_id TEXT NOT NULL REFERENCES players(id),
    pack TEXT NOT NULL,
    state TEXT NOT NULL,
    payment TEXT,
    created TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS packs_payment ON packs (payment);
`);
// Of a player who is no more, the page is closed; nothing kept of what they bought.
onForget.push((playerId) => {
  db.prepare("INSERT OR IGNORE INTO gone_payers (player_id, session) SELECT player_id, session FROM packs WHERE player_id = ? AND state = 'open'").run(playerId);
  db.prepare("DELETE FROM packs WHERE player_id = ?").run(playerId);
});

const priceIdOf = (g: Game, p: Pack) => process.env[`STRIPE_PACK_${g.id.toUpperCase().replaceAll("-", "_")}_${p.id.toUpperCase()}`]?.trim() ?? "";
/** Those that are sold now. */
export const packsOf = (g: Game) => (stripeOn() ? (g.packs ?? []).filter((p) => priceIdOf(g, p)) : []);

const prices = new Map<string, { price: { amount: number; currency: string }; at: number }>();
async function priceOf(g: Game, p: Pack): Promise<{ amount: number; currency: string } | null> {
  const id = priceIdOf(g, p);
  const known = prices.get(id);
  if (known && Date.now() - known.at < 600_000) return known.price;
  try {
    const r = await stripe("GET", `/prices/${encodeURIComponent(id)}`);
    if (typeof r.unit_amount !== "number" || r.recurring) throw new Error(`the price ${id} is not one paid once`);
    const price = { amount: r.unit_amount, currency: String(r.currency) };
    prices.set(id, { price, at: Date.now() });
    return price;
  } catch (err) {
    console.error("[stripe]", err instanceof Error ? err.message : err);
    return known?.price ?? null;
  }
}
const gives = (g: Game, p: Pack) => setting(g, `pack.${p.id}`) ?? p.builtIn;

/** What the game shows of them: those whose price is known. */
export async function packOffer(g: Game) {
  const out = [];
  for (const p of packsOf(g)) {
    const price = await priceOf(g, p);
    if (price) out.push({ id: p.id, kind: p.kind, gives: gives(g, p), price });
  }
  return out;
}

const LOCALES = ["en", "ca", "es"];
const langOf = (raw: unknown) => LOCALES.find((l) => l === String(raw ?? "").split("-")[0]) ?? "en";
const pageLocale = (raw: unknown) => ({ en: "en", ca: "es", es: "es" })[langOf(raw)];

/** Stripe's page to buy one on. */
export async function buy(g: Game, player: Player, packId: unknown, back: string, locale?: unknown): Promise<{ url: string } | { error: string }> {
  const p = packsOf(g).find((x) => x.id === packId);
  if (!p) return { error: "billing.off" };
  const email = emailOf(player.id);
  if (!email) return { error: "account.noEmail" };
  const customer = (db.prepare("SELECT customer FROM customers WHERE player_id = ?").get(player.id) as { customer: string } | undefined)?.customer;
  const meta = { game: g.id, player: player.id, pack: p.id };
  const session = await stripe(
    "POST",
    "/checkout/sessions",
    {
      mode: "payment",
      line_items: [{ price: priceIdOf(g, p), quantity: 1 }],
      ...(customer ? { customer } : { customer_email: email }),
      client_reference_id: player.id,
      metadata: meta,
      payment_intent_data: { metadata: meta },
      ...(managed() ? { managed_payments: { enabled: true } } : { automatic_tax: { enabled: process.env.STRIPE_TAX === "1" } }),
      locale: pageLocale(locale),
      success_url: `${back}?lang=${langOf(locale)}&bought={CHECKOUT_SESSION_ID}`,
      cancel_url: `${back}?lang=${langOf(locale)}&paid=no`,
    },
    randomUUID(),
  );
  // (the account may have been deleted meanwhile)
  if (!db.prepare("SELECT 1 FROM players WHERE id = ?").get(player.id)) {
    db.prepare("INSERT OR IGNORE INTO gone_payers (player_id, session) VALUES (?, ?)").run(player.id, String(session.id));
    return { error: "account.noEmail" };
  }
  db.prepare("INSERT INTO packs (session, game, player_id, pack, state, created) VALUES (?, ?, ?, ?, 'open', ?)").run(String(session.id), g.id, player.id, p.id, new Date().toISOString());
  return { url: String(session.url) };
}

const idOf = (x: unknown): string => (typeof x === "string" ? x : String((x as { id?: unknown } | null)?.id ?? ""));

/** How a page to buy on ended, from Stripe; what was paid is given, once. */
async function sync(sessionId: string): Promise<"paid" | "open" | "no"> {
  const row = db.prepare("SELECT game, player_id AS playerId, pack, state FROM packs WHERE session = ?").get(sessionId) as { game: string; playerId: string; pack: string; state: string } | undefined;
  if (!row) return "no";
  if (row.state === "paid") return "paid";
  let s;
  try {
    s = await stripe("GET", `/checkout/sessions/${encodeURIComponent(sessionId)}`);
  } catch (err) {
    if (err instanceof StripeError && err.status === 404) {
      db.prepare("UPDATE packs SET state = 'no' WHERE session = ?").run(sessionId);
      return "no";
    }
    throw err;
  }
  if (s.status === "open") return "open";
  const g = gameById(row.game);
  const pack = g?.packs?.find((p) => p.id === row.pack);
  if (s.status !== "complete" || s.payment_status !== "paid" || !g || !pack) {
    if (s.status === "expired") db.prepare("UPDATE packs SET state = 'no' WHERE session = ?").run(sessionId);
    return s.status === "complete" ? "open" : "no"; // (complete, still to be paid: a slow way to pay)
  }
  allowancesOf(g).give(row.playerId, pack.kind, `pack:${sessionId}`, gives(g, pack));
  db.prepare("UPDATE packs SET state = 'paid', payment = ? WHERE session = ?").run(idOf(s.payment_intent) || null, sessionId);
  return "paid";
}

/** Back from paying, before the notice perhaps: only the player's own. */
export async function boughtCheck(g: Game, player: Player, sessionId: string): Promise<"paid" | "open" | "no"> {
  if (!/^cs_[A-Za-z0-9_]{5,200}$/.test(sessionId)) return "no";
  if (!db.prepare("SELECT 1 FROM packs WHERE session = ? AND game = ? AND player_id = ?").get(sessionId, g.id, player.id)) return "no";
  return sync(sessionId);
}

/** A notice about a page of a pack: true when it was one. */
export async function heardPack(type: string, o: Record<string, any>): Promise<boolean> {
  if (!type.startsWith("checkout.session.") || o.mode !== "payment") return false;
  if (db.prepare("SELECT 1 FROM packs WHERE session = ?").get(idOf(o))) await sync(idOf(o));
  else if (o.metadata?.pack) console.error(`[stripe] ${idOf(o)}: a pack that is nobody's here${o.payment_status === "paid" ? ": refund it in Stripe" : ""}`);
  return true;
}

/** The money of a pack went back (a refund, a dispute): what is left of it is over. True when it was a pack's. */
export function packMoneyBack(payment: string): boolean {
  const row = db.prepare("SELECT session, game FROM packs WHERE payment = ? AND state = 'paid'").get(payment) as { session: string; game: string } | undefined;
  if (!row) return false;
  const g = gameById(row.game);
  if (g) allowancesOf(g).takeAway(`pack:${row.session}`);
  db.prepare("UPDATE packs SET state = 'refunded' WHERE session = ?").run(row.session);
  console.log(`[stripe] ${row.session}: the money of a pack went back, what was left of it is over`);
  return true;
}

/** Pages of the last two days still open: a notice may never have come. Older ones are given up. */
export async function packRound(): Promise<void> {
  if (!stripeOn()) return;
  const since = new Date(Date.now() - 2 * 86_400_000).toISOString();
  db.prepare("UPDATE packs SET state = 'no' WHERE state = 'open' AND created < ?").run(since);
  for (const { session } of db.prepare("SELECT session FROM packs WHERE state = 'open'").all() as { session: string }[]) await sync(session).catch((err) => console.error("[stripe]", err instanceof Error ? err.message : err));
}
