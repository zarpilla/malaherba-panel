import assert from "node:assert/strict";
import { after, test } from "node:test";
import { codeTo, PASSWORD, start } from "./setup.ts";

const s = await start();
after(() => s.stop());
const { db } = await import("../src/db.ts");
const me = { Cookie: (await s.call("POST", "/api/login", { password: PASSWORD })).headers.get("set-cookie")!.split(";")[0] };
const admin = (route: string) => s.call("GET", `/api/admin${route}`, undefined, me);
/** As the browser sends it: text, with no key. */
const beacon = (body: unknown, ip = "203.0.113.7") =>
  fetch(`${s.url}/api/e`, { method: "POST", headers: { "Content-Type": "text/plain", "X-Real-IP": ip }, body: typeof body === "string" ? body : JSON.stringify(body) }).then((r) => r.status);

test("from the browser: only what is an event of a game, and nothing of who sends it", async () => {
  assert.equal(await beacon({ joc: "ferro-9", ev: "nova" }), 204);
  assert.equal(await beacon({ joc: "ferro-9", ev: "acte", v: "2" }), 204);
  assert.equal(await beacon({ joc: "ferro-9", ev: "temps", v: "600" }), 204);
  assert.equal(await beacon({ joc: "ferro-9", ev: "temps", v: 999_999 }), 204, "it adds 4 hours at most");
  assert.equal(await beacon({ joc: "ferro-9", ev: "final", v: "bo" }), 204);
  assert.equal(await beacon({ joc: "conjura-avet", ev: "continua" }), 204);
  assert.equal(await beacon({ joc: "vesper", ev: "missio", v: "sis" }), 204);
  for (const bad of [{ joc: "pong", ev: "nova" }, { joc: "ferro-9", ev: "acte", v: "1" }, { joc: "ferro-9", ev: "missio", v: "sis" }, { joc: "vesper", ev: "acte", v: "2" }, { joc: "ferro-9", ev: "nova", v: "x" }, { joc: "ferro-9", ev: "temps", v: "-3" }, { joc: "ferro-9", ev: "final", v: "<b>" }, "{not json", null])
    assert.equal(await beacon(bad), 400, JSON.stringify(bad));
  assert.equal(await beacon(JSON.stringify({ joc: "ferro-9", ev: "final", v: "x".repeat(600) })), 413);
  const rows = db.prepare("SELECT * FROM counters").all();
  assert.ok(!JSON.stringify(rows).includes("203.0.113"), "no address is kept");
  assert.deepEqual(Object.keys(rows[0] as object).sort(), ["day", "ev", "game", "n", "v"]);
});

test("from the browser: so many a minute from an address", async () => {
  let last = 0;
  for (let i = 0; i < 61; i++) last = await beacon({ joc: "suma-zero", ev: "nova" }, "198.51.100.1");
  assert.equal(last, 429);
  assert.equal(await beacon({ joc: "suma-zero", ev: "nova" }, "198.51.100.2"), 204);
});

test("the owner sees every game: sessions, minutes, and how far they get", async () => {
  const o = (await admin("/overview?days=7")).body;
  assert.equal(o.days, 7);
  const ferro = o.games.find((g: any) => g.id === "ferro-9");
  assert.equal(ferro.accounts, false);
  assert.equal(ferro.played.sessions, 1);
  assert.equal(ferro.played.minutes, 10 + 240);
  assert.equal(ferro.played.perSession, 250);
  assert.deepEqual([ferro.played.acts, ferro.played.endings], [{ 2: 1 }, { bo: 1 }]);
  assert.equal(o.games.find((g: any) => g.id === "vesper").played.missions.sis, 1);
  assert.equal(o.games.find((g: any) => g.id === "ultima-arrel").played, null, "not played: nothing");
  const page = (await admin("/games/ferro-9")).body;
  assert.equal(page.played.daily.length, 1);
  assert.equal(page.players, undefined, "a game with no accounts has no players");
  assert.equal((await admin("/games/ferro-9/players")).status, 404);
});

test("a game's server tells it, and with a player it is also their account's", async () => {
  const p = (await s.post("/account/new")).body;
  assert.equal((await s.call("POST", "/api/service/play", { ev: "nova" })).status, 403, "only with the game's key");
  assert.equal((await s.post("/service/play", { ev: "nova", player: p.id })).status, 200);
  assert.equal((await s.post("/service/play", { ev: "temps", v: "300", player: p.id })).status, 200);
  assert.equal((await s.post("/service/play", { ev: "continua", player: null })).status, 200);
  assert.equal((await s.post("/service/play", { ev: "acte", v: "2" })).status, 400, "VERBA has no acts");
  assert.equal((await s.post("/service/play", { ev: "nova", player: 7 })).status, 400);
  const verba = (await admin("/games/verba")).body.played;
  assert.deepEqual([verba.sessions, verba.minutes, verba.players], [2, 5, 1]);
  assert.deepEqual((await admin(`/games/verba/players/${p.id}`)).body.played, { sessions: 1, minutes: 5, days: 1, last: new Date().toISOString().slice(0, 10) });
  assert.equal((await s.get("/account/export", p.token)).body.played[0].seconds, 300, "they can read it");

  // With an email of an account that already had one: the time goes with them.
  const account = (await s.post("/account/new")).body;
  await s.post("/account/email", { email: "t@example.com" }, account.token);
  await s.post("/account/email/confirm", { email: "t@example.com", code: codeTo("t@example.com") }, account.token);
  await s.post("/service/play", { ev: "temps", v: "60", player: account.id });
  await s.post("/account/email", { email: "t@example.com" }, p.token);
  assert.equal((await s.post("/account/email/confirm", { email: "t@example.com", code: codeTo("t@example.com") }, p.token)).body.merged, true);
  assert.deepEqual((await admin(`/games/verba/players/${account.id}`)).body.played.minutes, 6);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM player_time WHERE player_id = ?").get(p.id)!.n, 0);

  // Deleted: forgotten; what is of everyone stays.
  const { deleteAccount } = await import("../src/accounts.ts");
  deleteAccount(account.id);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM player_time").get()!.n, 0);
  assert.equal((await admin("/games/verba")).body.played.minutes, 6);
});
