import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { start } from "./setup.ts";

const s = await start();
after(() => s.stop());
const acc = await import("../src/accounts.ts");
const al = await import("../src/allowances.ts");
const { amountSettings, COUNTED, GAMES } = await import("../src/games.ts");
const { setSetting, setting } = await import("../src/settings.ts");
const VERBA = GAMES[0];
const v = al.allowancesOf(VERBA);

test("the demo, and what an email adds, once for each mailbox and each player", () => {
  const p = acc.anonymousPlayer().player;
  assert.deepEqual(v.left(p.id), { orders: 10, voice: 0, drawings: 0 });
  acc.confirmEmail(p, "ro.ser+a@gmail.com");
  assert.deepEqual(v.left(p.id), { orders: 40, voice: 20, drawings: 3 });
  acc.confirmEmail(p, "another@example.com");
  assert.equal(v.left(p.id)!.orders, 40);
  const q = acc.anonymousPlayer().player;
  acc.confirmEmail(q, "roser@gmail.com");
  assert.deepEqual(v.left(q.id), { orders: 10, voice: 0, drawings: 0 });
  acc.deleteAccount(p.id);
  const again = acc.anonymousPlayer().player;
  acc.confirmEmail(again, "r.o.s.e.r@gmail.com");
  assert.equal(v.left(again.id)!.voice, 0, "deleting the account is no second demo");
});

test("a take is made once and given back once, whatever is lost on the way", () => {
  const p = acc.anonymousPlayer().player;
  const id = randomUUID();
  assert.equal(v.take(id, p.id, "orders"), true);
  assert.equal(v.take(id, p.id, "orders"), true, "asked again");
  assert.equal(v.left(p.id)!.orders, 9);
  v.giveBack(id);
  v.giveBack(id);
  assert.equal(v.left(p.id)!.orders, 10);
  const early = randomUUID();
  v.giveBack(early); // it got here before its take
  assert.equal(v.take(early, p.id, "orders"), false);
  assert.equal(v.left(p.id)!.orders, 10);
  for (let i = 0; i < 10; i++) assert.ok(v.take(randomUUID(), p.id, "orders"));
  assert.equal(v.take(randomUUID(), p.id, "orders"), false);
  assert.equal(v.take(randomUUID(), p.id, "voice"), false);
});

test("a subscriber: so much a month, that does not add up; drawings by the day", () => {
  assert.equal(al.addMonths("2027-01-31T10:00:00.000Z", 1), "2027-02-28T10:00:00.000Z");
  assert.equal(al.addMonths("2027-01-31T10:00:00.000Z", 2), "2027-03-31T10:00:00.000Z");
  const p = acc.anonymousPlayer().player;
  const id = v.entitle(p.id, "gift", "2027-01-31T10:00:00.000Z");
  const at = "2027-02-10T10:00:00.000Z";
  assert.deepEqual(v.left(p.id, at), { orders: 1510, voice: 600, drawings: 3 });
  assert.ok(v.take(randomUUID(), p.id, "orders", at));
  assert.equal(v.left(p.id, "2027-02-28T10:00:00.000Z")!.orders, 1510, "a new month");
  for (let i = 0; i < 3; i++) assert.ok(v.take(randomUUID(), p.id, "drawings", at));
  assert.equal(v.take(randomUUID(), p.id, "drawings", at), false);
  assert.equal(v.left(p.id, "2027-02-11T00:00:00.000Z")!.drawings, 3);
  al.endEntitlement(id, "2027-04-02T00:00:00.000Z");
  assert.equal(v.isSubscriber(p.id, "2027-04-01T00:00:00.000Z"), true);
  assert.equal(v.left(p.id, "2027-04-02T00:00:00.000Z")!.orders, 10);
  assert.equal(al.isPaying(p.id, at), false, "a gift is not paid for");
});

test("several games: nothing of one is the other's", () => {
  const kinds = [{ id: "hints", label: "Pistes", subscriberPer: "day" as const }];
  const other = { id: "other", name: "Other", color: "#ffffff", kinds, settings: [...amountSettings(kinds, { demo: { hints: 2 }, email: { hints: 3 }, subscriber: { hints: 9 } }), COUNTED] };
  const o = al.allowancesOf(other);
  const p = acc.anonymousPlayer().player;
  acc.confirmEmail(p, "two@example.com");
  assert.deepEqual(o.left(p.id), { hints: 5 });
  assert.deepEqual(v.left(p.id), { orders: 40, voice: 20, drawings: 3 });
  o.entitle(p.id, "gift");
  assert.equal(v.isSubscriber(p.id), false);
  const id = randomUUID();
  o.take(id, p.id, "hints");
  v.giveBack(id);
  assert.equal(o.left(p.id)!.hints, 13, "a take is of its game");
  setSetting(other, "demo.hints", 4);
  assert.equal(setting(VERBA, "demo.orders", p.id), 10);
  setSetting(other, "counted", 0);
  assert.equal(o.left(p.id), null);
  assert.ok(o.take(randomUUID(), p.id, "hints"));
});

test("as the game's server asks for it", async () => {
  const { id: player } = (await s.post("/account/new")).body;
  const all = await Promise.all(Array.from({ length: 12 }, () => s.post("/service/take", { id: randomUUID(), player, kind: "orders" })));
  assert.equal(all.filter((r) => r.body.taken).length, 10, "two at once do not spend the same one");
  assert.equal((await s.get(`/service/left/${player}`)).body.left.orders, 0);
  for (const bad of [{ id: "x", player, kind: "orders" }, { id: randomUUID(), player, kind: "gold" }]) assert.equal((await s.post("/service/take", bad)).status, 400);
  assert.equal((await s.post("/service/take", { id: randomUUID(), player: "nobody", kind: "orders" })).status, 404);
  const day = new Date().toISOString().slice(0, 10);
  const told = { id: randomUUID(), entries: [{ player, day, usd: 0.5 }, { player: null, day, usd: 0.25 }, { player: "nobody", day, usd: 0.25 }] };
  await s.post("/service/spend", told);
  await s.post("/service/spend", told);
  const { spentBy, spentToday } = await import("../src/spend.ts");
  assert.equal(spentToday(VERBA), 1, "told twice, once counted");
  assert.equal(spentBy(VERBA, player), 0.5);
  assert.equal((await s.post("/service/spend", { id: randomUUID(), entries: [{ player, day, usd: -1 }] })).status, 400);
  setSetting(VERBA, "dictationPlayer", 60, player);
  assert.equal((await s.get("/service/settings")).body.settings.dictationPlayer, 900);
  assert.ok(!("demo.orders" in (await s.get("/service/settings")).body.settings));
});
