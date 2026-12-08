import { randomUUID } from "node:crypto";
import { emailOf, onForget, type Player } from "./accounts.ts";
import { allowancesOf, endEntitlement } from "./allowances.ts";
import { db, together } from "./db.ts";
import { gameById, type Game } from "./games.ts";
import { managed, stripe, StripeError, stripeOn } from "./stripe.ts";
import { limitsOf, setting } from "./settings.ts";
import { heardPack, packMoneyBack, packOffer, packRound, packsOf } from "./packs.ts";

// The subscriptions that are paid with Stripe. Stripe is the one that knows: whatever it tells us, what we do is ask it how
// the subscription is now, and leave the player's entitlement like that. So a notice told twice, late or out of order, or
// never, changes nothing: the next one, or the round of every hour, puts it right.

/** Days it goes on past the end of the paid month, while the next payment comes, and while one that failed is tried again. */
export const GRACE_DAYS = 3;
const DAY = 86_400_000;

db.exec(`
  CREATE TABLE IF NOT EXISTS customers (player_id TEXT PRIMARY KEY REFERENCES players(id), customer TEXT NOT NULL UNIQUE);
  CREATE TABLE IF NOT EXISTS checkouts (player_id TEXT NOT NULL REFERENCES players(id), game TEXT NOT NULL, session TEXT NOT NULL, PRIMARY KEY (player_id, game));
  CREATE TABLE IF NOT EXISTS subscriptions (
    id TEXT PRIMARY KEY,
    game TEXT NOT NULL,
    player_id TEXT NOT NULL REFERENCES players(id),
    entitlement_id TEXT NOT NULL,
    status TEXT NOT NULL,
    amount INTEGER NOT NULL,
    currency TEXT NOT NULL,
    period_start TEXT NOT NULL,
    period_end TEXT NOT NULL,
    cancels TEXT,
    started TEXT NOT NULL,
    checked TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS subscriptions_of ON subscriptions (player_id, game);
`);
// Whose money it is, of each subscription (task 0286).
if (!(db.prepare("PRAGMA table_info(subscriptions)").all() as { name: string }[]).some((c) => c.name === "customer")) db.exec("ALTER TABLE subscriptions ADD COLUMN customer TEXT");
// Players who are no more and had a page to pay (task 0287): the page is closed, and what is paid on it is cancelled. Only
// those deleted here: one this database just does not know may be another's, or come after a copy that was put back.
db.exec("CREATE TABLE IF NOT EXISTS gone_payers (player_id TEXT NOT NULL, session TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (player_id, session))");
onForget.push((playerId) => {
  db.prepare("INSERT OR IGNORE INTO gone_payers (player_id, session) SELECT player_id, session FROM checkouts WHERE player_id = ?").run(playerId);
  for (const t of ["subscriptions", "checkouts", "customers"]) db.prepare(`DELETE FROM ${t} WHERE player_id = ?`).run(playerId);
});

export interface Subscription {
  id: string;
  game: string;
  playerId: string;
  entitlementId: string;
  status: string;
  amount: number;
  currency: string;
  periodStart: string;
  periodEnd: string;
  cancels: string | null;
  started: string;
}
const COLUMNS = "id, game, player_id AS playerId, entitlement_id AS entitlementId, status, amount, currency, period_start AS periodStart, period_end AS periodEnd, cancels, started";
/** Those that still are: paid, or about to be. */
const LIVE = "status IN ('active', 'trialing', 'past_due')";

/** The subscription a player has in a game, the newest. */
export const subscriptionOf = (game: Game, playerId: string) =>
  db.prepare(`SELECT ${COLUMNS} FROM subscriptions WHERE game = ? AND player_id = ? ORDER BY (${LIVE}) DESC, started DESC LIMIT 1`).get(game.id, playerId) as Subscription | undefined;
export const isLive = (s: Subscription | undefined) => !!s && ["active", "trialing", "past_due"].includes(s.status);
/** Will a player be charged again, in any game, if nothing is done? */
export const willBeCharged = (playerId: string) => !!db.prepare(`SELECT 1 FROM subscriptions WHERE player_id = ? AND ${LIVE} AND cancels IS NULL`).get(playerId);

// --- What it costs -------------------------------------------------------------------------------

export const priceIdOf = (g: Game) => process.env[`STRIPE_PRICE_${g.id.toUpperCase().replaceAll("-", "_")}`]?.trim() ?? "";
/** Can this game be subscribed to? */
export const sells = (g: Game) => stripeOn() && !!priceIdOf(g);

export interface Price {
  amount: number;
  currency: string;
  interval: string;
}
const prices = new Map<string, { price: Price; at: number }>();
/** The price, as it is in Stripe; null when it cannot be known now. */
export async function priceOf(g: Game): Promise<Price | null> {
  const id = priceIdOf(g);
  if (!sells(g)) return null;
  const known = prices.get(id);
  if (known && Date.now() - known.at < 600_000) return known.price;
  try {
    const p = await stripe("GET", `/prices/${encodeURIComponent(id)}`);
    if (typeof p.unit_amount !== "number" || !p.recurring?.interval) throw new Error(`the price ${id} is not a recurring one`);
    const price = { amount: p.unit_amount, currency: String(p.currency), interval: String(p.recurring.interval) };
    prices.set(id, { price, at: Date.now() });
    return price;
  } catch (err) {
    console.error("[stripe]", err instanceof Error ? err.message : err);
    return known?.price ?? null;
  }
}

/** What the game shows of it all. */
export async function billingOf(g: Game, playerId: string) {
  if (!sells(g) && !packsOf(g).length) return null;
  const s = subscriptionOf(g, playerId);
  return {
    price: sells(g) ? await priceOf(g) : null,
    packs: await packOffer(g),
    gives: Object.fromEntries(g.kinds.map((k) => [k.id, setting(g, `subscriber.${k.id}`, playerId) ?? 0])),
    per: Object.fromEntries(g.kinds.map((k) => [k.id, k.subscriberPer])),
    limits: limitsOf(g, "subscriber", playerId),
    subscription: s && isLive(s) ? { status: s.status, until: s.cancels ?? s.periodEnd, cancels: s.cancels !== null } : null,
  };
}

// --- Paying ----------------------------------------------------------------------------------------

/** An address to come back to: the game's, that its server has said. */
export const backUrl = (raw: unknown): string | null => {
  if (typeof raw !== "string" || raw.length > 300 || !URL.canParse(raw)) return null;
  const u = new URL(raw);
  const local = ["localhost", "127.0.0.1"].includes(u.hostname);
  return u.protocol === "https:" || (u.protocol === "http:" && local) ? `${u.origin}${u.pathname}` : null;
};
const LOCALES = ["en", "ca", "es"];
const langOf = (raw: unknown) => LOCALES.find((l) => l === String(raw ?? "").split("-")[0]) ?? "en";
/** (Stripe's page has no Catalan.) */
const pageLocale = (raw: unknown) => ({ en: "en", ca: "es", es: "es" })[langOf(raw)];

/** Stripe's page to pay on. `error`: why not. */
export function checkout(g: Game, p: Player, back: string, locale?: unknown): Promise<{ url: string } | { error: string }> {
  // (one at a time: two at once would open two pages, task 0286)
  return inTurn(`checkout ${g.id} ${p.id}`, () => openPage(g, p, back, locale));
}
async function openPage(g: Game, p: Player, back: string, locale?: unknown): Promise<{ url: string } | { error: string }> {
  const email = emailOf(p.id);
  if (!email) return { error: "account.noEmail" };
  if (isLive(subscriptionOf(g, p.id))) return { error: "billing.already" };
  // One page at a time: one left open in another tab could be paid too.
  const open = db.prepare("SELECT session FROM checkouts WHERE player_id = ? AND game = ?").get(p.id, g.id) as { session: string } | undefined;
  if (open) {
    const before = await checked(g, p, open.session);
    if (before === "paid") return { error: "billing.already" };
    if (before === "open") {
      try {
        await expire(open.session);
      } catch (err) {
        // (it was being paid, perhaps)
        if ((await checked(g, p, open.session)) === "paid") return { error: "billing.already" };
        throw err;
      }
    }
  }
  const customer = (db.prepare("SELECT customer FROM customers WHERE player_id = ?").get(p.id) as { customer: string } | undefined)?.customer;
  const session = await stripe(
    "POST",
    "/checkout/sessions",
    {
      mode: "subscription",
      line_items: [{ price: priceIdOf(g), quantity: 1 }],
      ...(customer ? { customer } : { customer_email: email }),
      client_reference_id: p.id,
      metadata: { game: g.id, player: p.id },
      subscription_data: { metadata: { game: g.id, player: p.id } },
      ...(managed() ? { managed_payments: { enabled: true } } : { automatic_tax: { enabled: process.env.STRIPE_TAX === "1" } }),
      locale: pageLocale(locale),
      success_url: `${back}?lang=${langOf(locale)}&paid={CHECKOUT_SESSION_ID}`,
      cancel_url: `${back}?lang=${langOf(locale)}&paid=no`,
    },
    randomUUID(),
  );
  // (the account may have been deleted meanwhile)
  if (!db.prepare("SELECT 1 FROM players WHERE id = ?").get(p.id)) {
    db.prepare("INSERT OR IGNORE INTO gone_payers (player_id, session) VALUES (?, ?)").run(p.id, String(session.id));
    await closePages().catch(() => {});
    return { error: "account.noEmail" };
  }
  db.prepare("INSERT INTO checkouts (player_id, game, session) VALUES (?, ?, ?) ON CONFLICT (player_id, game) DO UPDATE SET session = excluded.session").run(p.id, g.id, String(session.id));
  return { url: String(session.url) };
}

const expire = (session: string) => stripe("POST", `/checkout/sessions/${encodeURIComponent(session)}/expire`, {});

/** The pages of players who are no more. */
export async function closePages(): Promise<void> {
  if (!stripeOn()) return;
  for (const { session } of db.prepare("SELECT session FROM gone_payers WHERE closed = 0").all() as { session: string }[]) {
    try {
      const s = await stripe("GET", `/checkout/sessions/${encodeURIComponent(session)}`);
      if (s.status === "open") await expire(session);
      else if (s.subscription) await sync(idOf(s.subscription)); // paid: it is cancelled there
      else if (s.mode === "payment" && s.payment_status === "paid") console.error(`[stripe] ${session}: a pack paid by a player who deleted their account: refund it in Stripe`);
    } catch (err) {
      if (!(err instanceof StripeError) || err.status !== 404) throw err;
    }
    db.prepare("UPDATE gone_payers SET closed = 1 WHERE session = ?").run(session);
  }
}

/** How a page to pay on ended, asking Stripe. Only the player's own. */
export async function checked(g: Game, p: Player, sessionId: string): Promise<"paid" | "open" | "no"> {
  if (!/^cs_[A-Za-z0-9_]{5,200}$/.test(sessionId)) return "no";
  let s;
  try {
    s = await stripe("GET", `/checkout/sessions/${encodeURIComponent(sessionId)}`);
  } catch (err) {
    if (err instanceof StripeError && err.status === 404) return "no";
    throw err;
  }
  if (s.client_reference_id !== p.id || s.metadata?.game !== g.id) return "no";
  if (s.status === "open") return "open";
  if (s.status !== "complete" || !s.subscription) return "no";
  await sync(idOf(s.subscription));
  return allowancesOf(g).isSubscriber(p.id) ? "paid" : "no";
}

/** Stripe's page to change the card, cancel and see the receipts. */
export async function portal(p: Player, back: string, locale?: unknown): Promise<{ url: string } | { error: string }> {
  const row = db.prepare("SELECT customer FROM customers WHERE player_id = ?").get(p.id) as { customer: string } | undefined;
  if (!row) return { error: "billing.none" };
  const s = await stripe("POST", "/billing_portal/sessions", { customer: row.customer, return_url: `${back}?lang=${langOf(locale)}&billing=1`, locale: pageLocale(locale) });
  return { url: String(s.url) };
}

/** Back from that page: Stripe is asked how the player's own are now. */
export async function refresh(g: Game, playerId: string): Promise<void> {
  const rows = db.prepare(`SELECT id FROM subscriptions WHERE game = ? AND player_id = ? AND ${LIVE}`).all(g.id, playerId) as { id: string }[];
  for (const { id } of rows) await sync(id);
}

// --- What Stripe says --------------------------------------------------------------------------------

/** A reference, whole or only its id. */
const idOf = (x: unknown): string => (typeof x === "string" ? x : String((x as { id?: unknown } | null)?.id ?? ""));
const date = (seconds: unknown) => new Date(Number(seconds) * 1000).toISOString();

/** Until when a subscription like this entitles; null: not (any more). */
export function entitledUntil(s: { status: string; periodStart: string; periodEnd: string; cancels: string | null }): string | null {
  const grace = (iso: string) => new Date(Date.parse(iso) + GRACE_DAYS * DAY).toISOString();
  if (s.status === "active" || s.status === "trialing") return s.cancels ?? grace(s.periodEnd);
  // The month it is in is the one that has not been paid.
  if (s.status === "past_due") return grace(s.periodStart);
  return null;
}

/** How a subscription is now, from Stripe, and the player's entitlement like it. One at a time each: an answer of before never goes over a later one. */
export const sync = (id: string): Promise<void> => inTurn(`sync ${id}`, () => ask(id));
/** One after another, those of the same name. */
const turns = new Map<string, Promise<unknown>>();
function inTurn<T>(name: string, f: () => Promise<T>): Promise<T> {
  const run = (turns.get(name) ?? Promise.resolve()).catch(() => {}).then(f);
  turns.set(name, run);
  const done = () => void (turns.get(name) === run && turns.delete(name));
  run.then(done, done);
  return run;
}
async function ask(id: string): Promise<void> {
  if (!/^sub_[A-Za-z0-9_]+$/.test(id)) return;
  let s;
  try {
    s = await stripe("GET", `/subscriptions/${encodeURIComponent(id)}`);
  } catch (err) {
    if (!(err instanceof StripeError) || err.status !== 404) throw err;
    // (it is no more: in test mode they can be deleted)
    const known = db.prepare(`SELECT ${COLUMNS} FROM subscriptions WHERE id = ?`).get(id) as Subscription | undefined;
    if (!known) return;
    together(() => {
      db.prepare("UPDATE subscriptions SET status = 'canceled' WHERE id = ?").run(id);
      endEntitlement(known.entitlementId);
    });
    return;
  }
  const game = gameById(String(s.metadata?.game ?? ""));
  const playerId = String(s.metadata?.player ?? "");
  if (!game) return; // not one of ours
  if (!db.prepare("SELECT 1 FROM players WHERE id = ?").get(playerId)) {
    if (!["active", "trialing", "past_due"].includes(String(s.status)) || s.cancel_at || s.cancel_at_period_end) return;
    if (db.prepare("SELECT 1 FROM gone_payers WHERE player_id = ?").get(playerId)) {
      await stripe("DELETE", `/subscriptions/${encodeURIComponent(id)}`);
      console.error(`[stripe] ${id} is of a player who deleted their account: it is cancelled, refund it in Stripe`);
    } else console.error(`[stripe] ${id} is of a player who is no more, and still charges: cancel it in Stripe`);
    return;
  }
  const item = s.items?.data?.[0];
  const ends = s.ended_at ? date(s.ended_at) : null;
  const now = {
    status: String(s.status),
    periodStart: date(item?.current_period_start ?? s.start_date),
    periodEnd: date(item?.current_period_end ?? s.start_date),
    cancels: s.cancel_at ? date(s.cancel_at) : s.cancel_at_period_end ? date(item?.current_period_end) : null,
    started: date(s.start_date),
  };
  const until = entitledUntil(now);
  const a = allowancesOf(game);
  together(() => {
    const known = db.prepare("SELECT entitlement_id AS e FROM subscriptions WHERE id = ?").get(id) as { e: string } | undefined;
    let entitlement = known?.e ?? "";
    // One that was never paid entitles to nothing, and leaves no trace of it.
    if (!entitlement) {
      if (!until) return;
      entitlement = a.entitle(playerId, "stripe", now.started, until);
    }
    if (until) {
      db.prepare("UPDATE entitlements SET ends = ?, paid = ? WHERE id = ?").run(until, now.status === "past_due" ? now.periodStart : now.periodEnd, entitlement);
      if (until <= new Date().toISOString()) endEntitlement(entitlement, until);
    } else endEntitlement(entitlement, ends ?? new Date().toISOString());
    db.prepare(
      `INSERT INTO subscriptions (id, game, player_id, entitlement_id, status, amount, currency, period_start, period_end, cancels, started, checked, customer) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET status = excluded.status, amount = excluded.amount, currency = excluded.currency, period_start = excluded.period_start, period_end = excluded.period_end, cancels = excluded.cancels, checked = excluded.checked, customer = excluded.customer`,
    ).run(id, game.id, playerId, entitlement, now.status, Number(item?.price?.unit_amount ?? 0), String(s.currency ?? ""), now.periodStart, now.periodEnd, now.cancels, now.started, new Date().toISOString(), idOf(s.customer));
    // (a player has one customer: the first that paid; the portal opens it)
    db.prepare("INSERT INTO customers (player_id, customer) VALUES (?, ?) ON CONFLICT DO NOTHING").run(playerId, idOf(s.customer));
  });
  const twice = db.prepare(`SELECT COUNT(*) AS n FROM subscriptions WHERE game = ? AND player_id = ? AND ${LIVE}`).get(game.id, playerId) as { n: number };
  if (twice.n > 1) console.error(`[stripe] player ${playerId} pays for ${twice.n} subscriptions to ${game.id}: refund one`);
}

/** The money of this month went back (a refund, or a dispute): it is over now, and it is not charged again. */
async function moneyBack(charge: { customer?: unknown; created?: unknown }) {
  const customer = idOf(charge.customer);
  const created = date(charge.created);
  const list = db.prepare(`SELECT ${COLUMNS} FROM subscriptions s WHERE ${LIVE} AND COALESCE(customer, (SELECT c.customer FROM customers c WHERE c.player_id = s.player_id)) = ?`).all(customer) as unknown as Subscription[];
  // Of several of one customer, the one whose month was charged then: the others are paid.
  const gap = (s: Subscription) => Math.abs(Date.parse(s.periodStart) - Date.parse(created));
  for (const s of list.sort((a, b) => gap(a) - gap(b)).slice(0, 1)) {
    // (of a month of before: the one that goes on is paid)
    if (created < new Date(Date.parse(s.periodStart) - DAY).toISOString()) continue;
    await stripe("DELETE", `/subscriptions/${encodeURIComponent(s.id)}`).catch((err) => {
      if (!(err instanceof StripeError) || err.status !== 404) throw err;
    });
    console.log(`[stripe] ${s.id}: the money went back, it is cancelled`);
    await sync(s.id);
  }
}

/** A notice of Stripe's, already known to be its own. Throws when it has to be told again. */
export async function heard(n: Record<string, any>): Promise<void> {
  const type = String(n.type ?? "");
  const o = n.data?.object ?? {};
  if (await heardPack(type, o)) return;
  if (type.startsWith("customer.subscription.")) return sync(idOf(o));
  if (type.startsWith("checkout.session.")) return o.subscription ? sync(idOf(o.subscription)) : undefined;
  if (type.startsWith("invoice.")) {
    const sub = o.parent?.subscription_details?.subscription;
    return sub ? sync(idOf(sub)) : undefined;
  }
  if (type === "charge.refunded") return o.refunded === true && !packMoneyBack(idOf(o.payment_intent)) ? moneyBack(o) : undefined;
  if (type === "charge.dispute.created") {
    const charge = await stripe("GET", `/charges/${encodeURIComponent(idOf(o.charge))}`);
    return packMoneyBack(idOf(charge.payment_intent)) ? undefined : moneyBack(charge);
  }
}

/** Those whose month is over, asked again: a notice may never have come. */
export async function round(): Promise<void> {
  if (!stripeOn()) return;
  await closePages().catch((err) => console.error("[stripe]", err instanceof Error ? err.message : err));
  await packRound().catch((err) => console.error("[stripe]", err instanceof Error ? err.message : err));
  const at = new Date().toISOString();
  const due = db.prepare(`SELECT id FROM subscriptions WHERE ${LIVE} AND (period_end < ? OR cancels < ? OR (status = 'past_due' AND checked < ?))`).all(at, at, new Date(Date.now() - 3_600_000).toISOString()) as { id: string }[];
  for (const { id } of due) await sync(id).catch((err) => console.error("[stripe]", err instanceof Error ? err.message : err));
}

/** For the panel: who pays, and what it makes a month. */
export function income(g: Game) {
  const rows = db.prepare(`SELECT currency, COUNT(*) AS n, SUM(amount) AS amount, SUM(status = 'past_due') AS late, SUM(cancels IS NOT NULL) AS leaving FROM subscriptions WHERE game = ? AND ${LIVE} GROUP BY currency`).all(g.id) as { currency: string; n: number; amount: number; late: number; leaving: number }[];
  return { sells: sells(g), price: priceIdOf(g) !== "", paying: rows };
}
