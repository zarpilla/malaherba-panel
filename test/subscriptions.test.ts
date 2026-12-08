import assert from "node:assert/strict";
import { after, test } from "node:test";
import { codeTo, PASSWORD, start } from "./setup.ts";
import { fakeStripe } from "./fakestripe.ts";

const st = await fakeStripe();
process.env.STRIPE_API = st.url;
process.env.STRIPE_KEY = "sk_test_x";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
process.env.STRIPE_PRICE_VERBA = "price_verba";
process.env.STRIPE_PACK_VERBA_5 = "price_pack_5";
delete process.env.STRIPE_MANAGED;
const s = await start();
after(() => (s.stop(), st.stop()));
const { db } = await import("../src/db.ts");
const { form, notice } = await import("../src/stripe.ts");
const subs = await import("../src/subscriptions.ts");
const { GAMES } = await import("../src/games.ts");
(await import("../src/settings.ts")).setSetting(GAMES[0], "demosPerDomain", 1000); // (they are all of example.com)
const VERBA = GAMES[0];
const BACK = "https://verba.malaherbasoft.cat/";
const DAY = 86_400;
const now = () => Math.floor(Date.now() / 1000);
const KEY = { "X-Game-Key": process.env.GAME_KEY_VERBA! };

let n = 0;
async function player() {
  const p = (await s.post("/account/new")).body as { id: string; token: string; name: string };
  const email = `buyer${n++}@example.com`;
  await s.post("/account/email", { email }, p.token);
  await s.post("/account/email/confirm", { email, code: codeTo(email) }, p.token);
  return { ...p, email };
}
const account = async (p: { token: string }) => (await s.get("/account", p.token)).body;
const tell = async (type: string, object: object, over: { t?: number; secret?: string; key?: boolean } = {}) => {
  const { raw, signature } = st.sign({ id: "evt", type, data: { object } }, over.secret ?? "whsec_test", over.t);
  return (await fetch(`${s.url}/api/stripe`, { method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": signature, ...(over.key === false ? {} : KEY) }, body: raw })).status;
};
const session = () => [...st.s.sessions.values()].at(-1)!;
async function bought() {
  const p = await player();
  assert.equal((await s.post("/account/subscribe", { back: BACK, locale: "ca" }, p.token)).status, 200);
  const sub = st.pay(session().id);
  assert.equal(await tell("checkout.session.completed", session()), 200);
  return { p, sub };
}

test("forms and signatures", () => {
  assert.deepEqual(form({ a: 1, b: { c: "x" }, d: [{ e: true }], f: undefined }), [["a", "1"], ["b[c]", "x"], ["d[0][e]", "true"]]);
  const { raw, signature } = st.sign({ type: "x" }, "whsec_test");
  assert.equal(notice(Buffer.from(raw), signature)?.type, "x");
  assert.equal(notice(Buffer.from(raw + " "), signature), null, "changed on the way");
  assert.equal(notice(Buffer.from(raw), st.sign({ type: "x" }, "other").signature), null);
  assert.equal(notice(Buffer.from(raw), st.sign({ type: "x" }, "whsec_test", now() - 400).signature), null, "an old one, played again");
  for (const bad of [undefined, "", "t=1", "v1=zz", "t=x,v1=00"]) assert.equal(notice(Buffer.from(raw), bad), null);
});

test("paying: Stripe's page, with what it has to have", async () => {
  const guest = (await s.post("/account/new")).body;
  assert.equal((await s.post("/account/subscribe", { back: BACK }, guest.token)).body.error, "account.noEmail");
  const p = await player();
  for (const back of [undefined, "", "javascript:alert(1)", "http://evil.example/"]) assert.equal((await s.post("/account/subscribe", { back }, p.token)).status, 409);
  const r = await s.post("/account/subscribe", { back: `${BACK}?x=1#y`, locale: "ca" }, p.token);
  assert.equal(r.body.url, "https://pay.example/x");
  const asked = st.s.asked.at(-1)!;
  assert.equal(asked.version, "2026-11-18.endive");
  assert.equal(asked.body.managed_payments.enabled, "true");
  assert.ok(!("automatic_tax" in asked.body), "not with Managed Payments");
  assert.equal(asked.body.customer_email, p.email);
  assert.equal(asked.body.line_items[0].price, "price_verba");
  assert.equal(asked.body.success_url, `${BACK}?lang=ca&paid={CHECKOUT_SESSION_ID}`);
  assert.deepEqual({ ...asked.body.subscription_data.metadata }, { game: "verba", player: p.id });
  const a = await account(p);
  assert.deepEqual(a.billing.price, { amount: 800, currency: "eur", interval: "month" });
  assert.equal(a.billing.gives.inspirations, 430);
  assert.equal(a.billing.limits.cities, 100);
  assert.equal(a.subscriber, false, "opening the page gives nothing");
  // Another page takes the place of the first.
  const first = session().id;
  await s.post("/account/subscribe", { back: BACK }, p.token);
  assert.equal(st.s.sessions.get(first)!.status, "expired");
});

test("the notice gives the subscription, only if it is Stripe's", async () => {
  const p = await player();
  await s.post("/account/subscribe", { back: BACK }, p.token);
  st.pay(session().id);
  assert.equal(await tell("checkout.session.completed", session(), { secret: "whsec_other" }), 400);
  assert.equal(await tell("checkout.session.completed", session(), { key: false }), 403, "and only from a game's server");
  assert.equal((await account(p)).subscriber, false);
  st.s.down = true;
  assert.equal(await tell("checkout.session.completed", session()), 500, "Stripe will tell it again");
  st.s.down = false;
  assert.equal(await tell("checkout.session.completed", session()), 200);
  let a = await account(p);
  assert.equal(a.subscriber, true);
  assert.equal(a.plan, "subscriber");
  assert.equal(a.left.inspirations, 470);
  assert.equal(a.billing.subscription.cancels, false);
  // Told twice, and others after: the same.
  await s.post("/service/take", { id: "take-sub-1", player: p.id, kind: "inspirations", usd: 0.01 });
  for (const type of ["checkout.session.completed", "customer.subscription.created"]) await tell(type, type.startsWith("c") && type.includes("session") ? session() : { id: session().subscription });
  await tell("invoice.paid", { parent: { subscription_details: { subscription: session().subscription } } });
  a = await account(p);
  assert.equal(a.left.inspirations, 469);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM entitlements WHERE player_id = ?").get(p.id) as { n: number }).n, 1);
  assert.equal((await s.post("/account/subscribe", { back: BACK }, p.token)).body.error, "billing.already");
  assert.match((await s.post("/account/billing", { back: BACK }, p.token)).body.url, /^https:\/\/billing\.example\/cus_/);
});

test("back from paying, before any notice: Stripe is asked, and only for one's own", async () => {
  const p = await player();
  const other = await player();
  await s.post("/account/subscribe", { back: BACK }, p.token);
  const id = session().id;
  assert.equal((await s.post("/account/subscribe/check", { session: id }, p.token)).body.state, "open");
  st.pay(id);
  assert.equal((await s.post("/account/subscribe/check", { session: id }, other.token)).body.state, "no");
  assert.equal((await account(other)).subscriber, false);
  for (const bad of ["", "no", "cs_../x", "cs_test_unknown12345"]) assert.equal((await s.post("/account/subscribe/check", { session: bad }, p.token)).body.state, "no");
  assert.equal((await s.post("/account/subscribe/check", { session: id }, p.token)).body.state, "paid");
  assert.equal((await account(p)).subscriber, true);
});

test("cancelled: until the end of what is paid, and no more", async () => {
  const { p, sub } = await bought();
  const end = sub.items.data[0].current_period_end;
  // As Stripe's page does it: with the day, and cancel_at_period_end stays false. The player comes back before any notice.
  sub.cancel_at = end;
  assert.equal((await account(p)).billing.subscription.cancels, false);
  assert.equal((await s.post("/account/billing", { back: BACK, locale: "ca" }, p.token)).status, 200);
  assert.equal(st.s.asked.at(-1)!.body.return_url, `${BACK}?lang=ca&billing=1`);
  assert.equal((await s.post("/account/billing/check", {}, p.token)).status, 200);
  await tell("customer.subscription.updated", sub);
  let a = await account(p);
  assert.equal(a.subscriber, true);
  assert.equal(a.billing.subscription.cancels, true);
  assert.equal(a.billing.subscription.until, new Date(end * 1000).toISOString());
  const e = () => db.prepare("SELECT ends FROM entitlements WHERE player_id = ?").get(p.id) as { ends: string };
  assert.equal(e().ends, new Date(end * 1000).toISOString(), "with no days more");
  // (the API can also say it the other way)
  Object.assign(sub, { cancel_at: null, cancel_at_period_end: true });
  await tell("customer.subscription.updated", sub);
  assert.equal(e().ends, new Date(end * 1000).toISOString());
  sub.cancel_at_period_end = false;
  // Thought better of it.
  sub.cancel_at = null;
  await tell("customer.subscription.updated", sub);
  assert.ok(e().ends > new Date(end * 1000).toISOString());
  Object.assign(sub, { status: "canceled", ended_at: now() - 5 });
  await tell("customer.subscription.deleted", sub);
  a = await account(p);
  assert.equal(a.subscriber, false);
  assert.equal(a.left.inspirations, 40, "what the demo had left");
  assert.equal(a.billing.subscription, null);
  // It can be subscribed to again, as the same customer.
  await s.post("/account/subscribe", { back: BACK }, p.token);
  assert.equal(session().customer, sub.customer);
});

test("a payment that fails: some days, then nothing; paid again, it goes on", async () => {
  const { p, sub } = await bought();
  const item = sub.items.data[0];
  // The new month has begun, unpaid.
  Object.assign(sub, { status: "past_due" });
  Object.assign(item, { current_period_start: now() - DAY, current_period_end: now() + 29 * DAY });
  await tell("invoice.payment_failed", { parent: { subscription_details: { subscription: sub.id } } });
  assert.equal((await account(p)).subscriber, true);
  Object.assign(item, { current_period_start: now() - 4 * DAY });
  await tell("customer.subscription.updated", sub);
  assert.equal((await account(p)).subscriber, false);
  sub.status = "active";
  await tell("invoice.paid", { parent: { subscription_details: { subscription: sub.id } } });
  const a = await account(p);
  assert.equal(a.subscriber, true);
  assert.equal(a.left.inspirations, 470);
  sub.status = "unpaid";
  await tell("customer.subscription.updated", sub);
  assert.equal((await account(p)).subscriber, false);
});

test("money back: it is over, and not charged again; part of it, or of a month before, is nothing", async () => {
  const { p, sub } = await bought();
  await tell("charge.refunded", { customer: sub.customer, refunded: false, created: now() });
  await tell("charge.refunded", { customer: sub.customer, refunded: true, created: now() - 40 * DAY });
  assert.equal((await account(p)).subscriber, true);
  await tell("charge.refunded", { customer: sub.customer, refunded: true, created: now() });
  assert.equal(sub.status, "canceled");
  assert.equal((await account(p)).subscriber, false);
  const second = await bought();
  st.s.charges.set("ch_1", { customer: second.sub.customer, created: now() });
  await tell("charge.dispute.created", { charge: "ch_1" });
  assert.equal((await account(second.p)).subscriber, false);
});

test("notices that never came: the round finds out", async () => {
  const { p, sub } = await bought();
  db.prepare("UPDATE subscriptions SET period_end = '2020-01-01' WHERE id = ?").run(sub.id);
  Object.assign(sub, { status: "canceled", ended_at: now() });
  await subs.round();
  assert.equal((await account(p)).subscriber, false);
  // One deleted in Stripe is over too.
  const b = await bought();
  st.s.subs.delete(b.sub.id);
  await tell("customer.subscription.deleted", b.sub);
  assert.equal((await account(b.p)).subscriber, false);
});

test("never paid, not ours, or of no one: nothing", async () => {
  const p = await player();
  await s.post("/account/subscribe", { back: BACK }, p.token);
  const sub = st.pay(session().id, { status: "incomplete" });
  await tell("customer.subscription.created", sub);
  assert.equal((await account(p)).subscriber, false);
  assert.equal(db.prepare("SELECT 1 FROM entitlements WHERE player_id = ?").get(p.id), undefined);
  for (const metadata of [{}, { game: "ferro", player: p.id }, { game: "verba", player: "nobody" }]) {
    st.s.subs.set("sub_x", { ...sub, id: "sub_x", status: "active", metadata });
    assert.equal(await tell("customer.subscription.created", { id: "sub_x" }), 200);
  }
  assert.equal((await account(p)).subscriber, false);
  assert.equal(await tell("product.created", { id: "prod_1" }), 200);
});

test("the account is not deleted while it will be charged", async () => {
  const { p, sub } = await bought();
  const del = async () => {
    await s.post("/account/delete/code", {}, p.token);
    return s.post("/account/delete", { code: codeTo(p.email) }, p.token);
  };
  assert.equal((await del()).body.error, "account.paying");
  sub.cancel_at = sub.items.data[0].current_period_end;
  await tell("customer.subscription.updated", sub);
  assert.equal((await del()).status, 200);
  for (const t of ["subscriptions", "customers", "checkouts", "entitlements"]) assert.equal(db.prepare(`SELECT 1 FROM ${t} WHERE player_id = ?`).get(p.id), undefined, t);
  assert.equal(await tell("customer.subscription.deleted", sub), 200);
});

test("one page to pay at a time, and the money that goes back ends what it paid (task 0286)", async () => {
  const p = await player();
  const before = new Set(st.s.sessions.keys());
  const both = await Promise.all([0, 1].map(() => s.post("/account/subscribe", { back: BACK }, p.token)));
  assert.deepEqual(both.map((r) => r.status), [200, 200]);
  const mine = [...st.s.sessions.values()].filter((x) => !before.has(x.id));
  assert.equal(mine.filter((x) => x.status === "open").length, 1);
  // Two all the same (by hand in Stripe): each is of its own customer.
  for (const x of mine) (st.pay(x.id), await tell("checkout.session.completed", x));
  const [one, two] = mine.map((x) => st.s.subs.get(x.subscription)!);
  await tell("charge.refunded", { customer: two.customer, refunded: true, created: now() });
  assert.deepEqual([one.status, two.status], ["active", "canceled"]);
  assert.equal((await account(p)).subscriber, true);
  await tell("charge.refunded", { customer: one.customer, refunded: true, created: now() });
  assert.equal((await account(p)).subscriber, false);
});

test("nobody pays for a deleted account (task 0287)", async () => {
  const del = async (p: { token: string; email: string }) => {
    await s.post("/account/delete/code", {}, p.token);
    return (await s.post("/account/delete", { code: codeTo(p.email) }, p.token)).status;
  };
  const page = async () => {
    const p = await player();
    await s.post("/account/subscribe", { back: BACK }, p.token);
    return { p, page: session() };
  };
  const a = await page();
  assert.equal(await del(a.p), 200);
  for (let i = 0; i < 50 && a.page.status === "open"; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(a.page.status, "expired");
  // Stripe did not answer, and it was paid in the meantime.
  const b = await page();
  st.s.down = true;
  assert.equal(await del(b.p), 200);
  await new Promise((r) => setTimeout(r, 50));
  st.s.down = false;
  const sub = st.pay(b.page.id);
  await subs.round();
  assert.equal(sub.status, "canceled");
  // One of a player this database never knew is let be.
  const c = await page();
  const other = st.pay(c.page.id);
  other.metadata = { game: "verba", player: "someone-else" };
  await tell("customer.subscription.updated", other);
  assert.equal(other.status, "active");
});

test("one sync at a time: an old answer does not go over a new one (task 0278)", async () => {
  const { p, sub } = await bought();
  const first = subs.sync(sub.id);
  sub.status = "canceled";
  await Promise.all([first, subs.sync(sub.id), subs.sync(sub.id)]);
  assert.equal((await account(p)).subscriber, false);
});

test("the days of grace give no month that is not paid (task 0272)", async () => {
  const { p, sub } = await bought();
  const item = sub.items.data[0];
  const { addMonths, allowancesOf } = await import("../src/allowances.ts");
  const a = allowancesOf(GAMES[0]);
  await s.post("/service/take", { id: "take-grace-1", player: p.id, kind: "inspirations", usd: 0.01 });
  // The next month is being charged, and the payment fails.
  const start = item.current_period_start;
  const next = Math.floor(Date.parse(addMonths(new Date(start * 1000).toISOString(), 1)) / 1000);
  Object.assign(item, { current_period_start: next, current_period_end: next + 30 * DAY });
  sub.status = "past_due";
  assert.equal(await tell("invoice.payment_failed", { parent: { subscription_details: { subscription: sub.id } } }), 200);
  const then = new Date((next + 3600) * 1000).toISOString();
  assert.equal(a.isSubscriber(p.id, then), true, "still in, for the days of grace");
  const demo = a.balance(p.id, then).inspirations;
  assert.ok(demo <= 40, String(demo));
  // Paid at last: the whole month.
  sub.status = "active";
  await tell("invoice.paid", { parent: { subscription_details: { subscription: sub.id } } });
  assert.equal(a.balance(p.id, then).inspirations, demo + 430);
});

test("in the panel: who pays and what it makes; with no Stripe, nothing is sold", async () => {
  const me = { Cookie: (await s.call("POST", "/api/login", { password: PASSWORD })).headers.get("set-cookie")!.split(";")[0] };
  const { p, sub } = await bought();
  const o = (await s.call("GET", "/api/admin/games/verba", undefined, me)).body.income;
  assert.equal(o.charged.amount, 800);
  assert.equal(o.test, true);
  assert.equal(o.paying[0].amount, o.paying[0].n * 800);
  const d = (await s.call("GET", `/api/admin/games/verba/players/${p.id}`, undefined, me)).body;
  assert.equal(d.subscription.id, sub.id);
  assert.equal((await s.call("POST", `/api/admin/games/verba/players/${p.id}/entitlements/${d.entitlements[0].id}/end`, {}, me)).status, 409, "it is cancelled in Stripe");
  st.s.down = true;
  const q = await player();
  assert.equal((await s.post("/account/subscribe", { back: BACK }, q.token)).body.error, "billing.down");
  assert.equal((await account(q)).billing.price.amount, 800, "the price it knew");
  st.s.down = false;
  process.env.STRIPE_MANAGED = "0";
  await s.post("/account/subscribe", { back: BACK }, q.token);
  assert.equal(st.s.asked.at(-1)!.body.managed_payments, undefined);
  process.env.STRIPE_KEY = "";
  assert.equal((await account(q)).billing, null);
  assert.equal((await s.post("/account/subscribe", { back: BACK }, q.token)).body.error, "billing.off");
  assert.equal(subs.sells(VERBA), false);
  process.env.STRIPE_KEY = "sk_test_x";
  delete process.env.STRIPE_MANAGED;
});

test("a pack: paid once, given once, never ends; the money back takes what is left of it (task 991)", async () => {
  const guest = (await s.post("/account/new")).body;
  assert.equal((await s.post("/account/buy", { back: BACK, pack: "5" }, guest.token)).body.error, "account.noEmail");
  const p = await player();
  const before = (await account(p)).left.inspirations;
  assert.deepEqual((await account(p)).billing.packs, [{ id: "5", kind: "inspirations", gives: 260, price: { amount: 500, currency: "eur" } }], "only those with a price in Stripe");
  assert.equal((await s.post("/account/buy", { back: BACK, pack: "10" }, p.token)).status, 409);
  const r = await s.post("/account/buy", { back: BACK, pack: "5", locale: "ca" }, p.token);
  assert.equal(r.body.url, "https://pay.example/x");
  const asked = st.s.asked.at(-1)!;
  assert.equal(asked.body.mode, "payment");
  assert.equal(asked.body.line_items[0].price, "price_pack_5");
  assert.equal(asked.body.success_url, `${BACK}?lang=ca&bought={CHECKOUT_SESSION_ID}`);
  assert.deepEqual({ ...asked.body.payment_intent_data.metadata }, { game: "verba", player: p.id, pack: "5" });
  const id = session().id;
  assert.equal((await s.post("/account/buy/check", { session: id }, p.token)).body.state, "open");
  st.payOnce(id);
  const other = await player();
  assert.equal((await s.post("/account/buy/check", { session: id }, other.token)).body.state, "no", "only one's own");
  assert.equal((await s.post("/account/buy/check", { session: id }, p.token)).body.state, "paid");
  assert.equal(await tell("checkout.session.completed", session()), 200);
  const a = await account(p);
  assert.equal(a.left.inspirations, before + 260, "given once, whichever comes first");
  assert.equal(a.subscriber, false);
  assert.equal(a.plan, "email", "the plan stays");
  // Spent some; the money goes back: what is left of it is over, what was spent stays spent.
  await s.post("/service/take", { id: "take-pack-1", player: p.id, kind: "inspirations", usd: (before + 10) / 100 });
  assert.equal((await account(p)).left.inspirations, 250);
  assert.equal(await tell("charge.refunded", { refunded: true, payment_intent: session().payment_intent, customer: "cus_x", created: now() }), 200);
  assert.equal((await account(p)).left.inspirations, 0);
});

test("a pack's page that nobody came back from: the round finds it paid", async () => {
  const p = await player();
  const before = (await account(p)).left.inspirations;
  await s.post("/account/buy", { back: BACK, pack: "5" }, p.token);
  st.payOnce(session().id);
  await subs.round();
  assert.equal((await account(p)).left.inspirations, before + 260);
});
