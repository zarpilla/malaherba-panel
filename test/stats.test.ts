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
  assert.equal(await beacon({ joc: "vesper", ev: "fase", v: "sis:0" }), 204);
  assert.equal(await beacon({ joc: "vesper", ev: "fase", v: "sis:2" }), 204);
  assert.equal(await beacon({ joc: "vesper", ev: "valora", v: "sis:3" }), 204);
  assert.equal(await beacon({ joc: "vesper", ev: "valora", v: "sis:5" }), 204);
  assert.equal(await beacon({ joc: "vesper", ev: "desvalora", v: "sis:5" }), 204, "changed: the old one goes back");
  assert.equal(await beacon({ joc: "vesper", ev: "valora", v: "sis:4" }), 204);
  for (const bad of [{ joc: "vesper", ev: "fase", v: "sis" }, { joc: "vesper", ev: "valora", v: "sis:6" }, { joc: "vesper", ev: "valora", v: "sis:0" }, { joc: "ferro-9", ev: "valora", v: "sis:3" }, { joc: "vesper", ev: "fase", v: "sis:x" }, { joc: "ferro-9", ev: "fase", v: "sis:0" }, { joc: "pong", ev: "nova" }, { joc: "ferro-9", ev: "acte", v: "1" }, { joc: "ferro-9", ev: "missio", v: "sis" }, { joc: "vesper", ev: "acte", v: "2" }, { joc: "ferro-9", ev: "nova", v: "x" }, { joc: "ferro-9", ev: "temps", v: "-3" }, { joc: "ferro-9", ev: "final", v: "<b>" }, "{not json", null])
    assert.equal(await beacon(bad), 400, JSON.stringify(bad));
  assert.equal(await beacon(JSON.stringify({ joc: "ferro-9", ev: "final", v: "x".repeat(600) })), 413);
  const rows = db.prepare("SELECT * FROM counters").all();
  assert.ok(!JSON.stringify(rows).includes("203.0.113"), "no address is kept");
  assert.deepEqual(Object.keys(rows[0] as object).sort(), ["day", "ev", "game", "n", "origin", "v"]);
});

test("from the browser: where it is played from, and with nothing said, itch.io", async () => {
  for (const o of ["web", "itch", "escriptori", "altres"]) assert.equal(await beacon({ joc: "ni-un-ou", ev: "nova", o }, "192.0.2.9"), 204);
  assert.equal(await beacon({ joc: "ni-un-ou", ev: "nova", o: "<b>" }, "192.0.2.9"), 204, "anything else is «altres»");
  assert.equal(await beacon({ joc: "ni-un-ou", ev: "temps", v: "120", o: "web" }, "192.0.2.9"), 204);
  const by = Object.fromEntries((db.prepare("SELECT origin, SUM(n) AS n FROM counters WHERE game = 'ni-un-ou' AND ev = 'nova' GROUP BY origin").all() as { origin: string; n: number }[]).map((r) => [r.origin, r.n]));
  assert.deepEqual(by, { web: 1, itch: 1, escriptori: 1, altres: 2 });
  const p = (await admin("/games/ni-un-ou?days=7")).body.played;
  assert.deepEqual(p.origins, { web: { sessions: 1, minutes: 2 }, itch: { sessions: 1, minutes: 0 }, escriptori: { sessions: 1, minutes: 0 }, altres: { sessions: 2, minutes: 0 } });
  assert.deepEqual(p.daily[0].origins, { web: 1, itch: 1, escriptori: 1, altres: 2 });
  assert.equal(db.prepare("SELECT origin FROM counters WHERE game = 'ferro-9' LIMIT 1").get()!.origin, "itch", "the older builds say nothing");
});

test("from the browser: the rooms of Cota 90", async () => {
  const room = "1-02-el-moll";
  for (const e of [{ ev: "nova" }, { ev: "fase", v: `${room}:0` }, { ev: "fase", v: `${room}:1` }, { ev: "fase", v: `${room}:2` }, { ev: "missio", v: room }]) assert.equal(await beacon({ joc: "cota-90", o: "web", ...e }, "192.0.2.10"), 204);
  const { rooms, played } = (await admin("/games/cota-90?days=7")).body;
  assert.equal(rooms, true);
  assert.deepEqual(played.phases, { [room]: { 0: 1, 1: 1, 2: 1 } });
  assert.deepEqual(played.missions, { [room]: 1 });
  // an open tab from when it was Resclosa 90
  assert.equal(await beacon({ joc: "resclosa-90", o: "web", ev: "nova" }, "192.0.2.10"), 204);
  assert.equal((await admin("/games/cota-90?days=7")).body.played.sessions, 2);
});

test("from the browser: the parts of Lluna Grisa", async () => {
  for (const e of [{ ev: "nova" }, { ev: "fase", v: "vall:0" }, { ev: "fase", v: "vall:9" }, { ev: "missio", v: "vall" }, { ev: "final", v: "cantimplora" }]) assert.equal(await beacon({ joc: "lluna-grisa", o: "web", ...e }, "192.0.2.11"), 204);
  const { parts, played } = (await admin("/games/lluna-grisa?days=7")).body;
  assert.deepEqual(parts.map((x: any) => x.id), ["vall", "presa", "cisterna", "negada", "terminal", "hangar", "vol", "epileg"]);
  assert.deepEqual([played.sessions, played.phases, played.missions, played.endings], [1, { vall: { 0: 1, 9: 1 } }, { vall: 1 }, { cantimplora: 1 }]);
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
  assert.deepEqual(o.games.find((g: any) => g.id === "vesper").played.phases, { sis: { 0: 1, 2: 1 } });
  assert.deepEqual(o.games.find((g: any) => g.id === "vesper").played.ratings, { sis: { 3: 1, 4: 1, 5: 0 } });
  assert.equal(o.games.find((g: any) => g.id === "ultima-arrel").played, null, "not played: nothing");
  assert.equal(ferro.inRange, null, "no accounts: no players, subscribers or spend");
  assert.deepEqual(Object.keys(o.games.find((g: any) => g.id === "verba").inRange), ["players", "subscribers", "spent"], "of the days chosen");
  const page = (await admin("/games/ferro-9")).body;
  assert.equal(page.played.daily.length, 1);
  assert.equal(page.players, undefined, "a game with no accounts has no players");
  assert.equal((await admin("/games/ferro-9/players")).status, 404);
});

test("today and yesterday: a day that ends so many days back", async () => {
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  db.prepare("INSERT INTO counters (day, game, origin, ev, v, n) VALUES (?, 'aigua-verne', 'web', 'nova', '', 3)").run(yesterday);
  const of = async (q: string) => (await admin(`/games/aigua-verne?${q}`)).body.played;
  assert.equal((await of("days=1&ago=1")).sessions, 3, "yesterday");
  assert.equal((await of("days=1&ago=1")).daily[0].day, yesterday);
  assert.equal((await of("days=1")).sessions, undefined, "today: nothing");
  assert.equal((await of("days=2")).sessions, 3, "today and yesterday");
  assert.equal((await of("days=1&ago=2")).sessions, undefined, "the day before");
});

test("the players of some days: also those who came in and never told any time", async () => {
  const players = async (q: string) => (await admin(`/overview?${q}`)).body.games.find((g: any) => g.id === "verba").inRange.players;
  const before = [await players("days=7"), await players("days=30")];
  const p = (await s.post("/account/new")).body;
  assert.equal(await players("days=7"), before[0] + 1, "came in today");
  const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString();
  db.prepare("UPDATE sessions SET created_at = ?, used_on = ? WHERE player_id = ?").run(tenDaysAgo, tenDaysAgo.slice(0, 10), p.id);
  assert.equal(await players("days=7"), before[0], "ten days ago: not in the last seven");
  assert.equal(await players("days=30"), before[1] + 1, "but in the last thirty");
});

test("a game's server tells it, and with a player it is also their account's", async () => {
  const p = (await s.post("/account/new")).body;
  assert.equal((await s.call("POST", "/api/service/play", { ev: "nova" })).status, 403, "only with the game's key");
  assert.equal((await s.post("/service/play", { ev: "nova", player: p.id })).status, 200);
  assert.equal((await s.post("/service/play", { ev: "temps", v: "300", player: p.id })).status, 200);
  assert.equal((await s.post("/service/play", { ev: "continua", player: null })).status, 200);
  assert.equal((await s.post("/service/play", { ev: "acte", v: "2" })).status, 400, "VERBA has no acts");
  assert.equal((await s.post("/service/play", { ev: "nova", player: 7 })).status, 400);
  const verba = (await admin("/games/verba?days=1")).body.played;
  assert.deepEqual([verba.sessions, verba.minutes, verba.players], [2, 5, 1]);
  assert.deepEqual(verba.origins, { "": { sessions: 2, minutes: 5 } }, "its server did not say where from");
  assert.equal((await s.post("/service/play", { ev: "nova", o: "web" })).status, 200);
  assert.equal((await admin("/games/verba")).body.played.origins.web.sessions, 1);
  assert.deepEqual((await admin(`/games/verba/players/${p.id}`)).body.played, { sessions: 1, minutes: 5, days: 1, last: new Date().toISOString().slice(0, 10) });
  assert.equal((await s.get("/account/export", p.token)).body.played[0].seconds, 300, "they can read it");

  // Where they play from: sessions of each place (the time alone is none), and the last day.
  const day = new Date().toISOString().slice(0, 10);
  const origins = async (id: string) => (await admin(`/games/verba/players/${id}`)).body.origins;
  assert.deepEqual(await origins(p.id), [], "its server did not say");
  for (const [ev, o] of [["nova", "itch"], ["continua", "web"], ["continua", "itch"], ["temps", "local"]]) await s.post("/service/play", { ev, o, player: p.id, ...(ev === "temps" ? { v: "1" } : {}) });
  assert.deepEqual(await origins(p.id), [{ origin: "itch", sessions: 2, last: day }, { origin: "web", sessions: 1, last: day }]);
  assert.equal((await admin("/games/verba/players")).body.players.find((x: { id: string }) => x.id === p.id).origins[0].origin, "itch");
  assert.equal((await s.get("/account/export", p.token)).body.playedFrom.length, 2);

  // With an email of an account that already had one: the time goes with them.
  const account = (await s.post("/account/new")).body;
  await s.post("/account/email", { email: "t@example.com" }, account.token);
  await s.post("/account/email/confirm", { email: "t@example.com", code: codeTo("t@example.com") }, account.token);
  await s.post("/service/play", { ev: "temps", v: "60", player: account.id });
  await s.post("/account/email", { email: "t@example.com" }, p.token);
  assert.equal((await s.post("/account/email/confirm", { email: "t@example.com", code: codeTo("t@example.com") }, p.token)).body.merged, true);
  assert.deepEqual((await admin(`/games/verba/players/${account.id}`)).body.played.minutes, 6);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM player_time WHERE player_id = ?").get(p.id)!.n, 0);
  assert.equal((await origins(account.id))[0].sessions, 2, "and where from");

  // Deleted: forgotten; what is of everyone stays.
  const { deleteAccount } = await import("../src/accounts.ts");
  deleteAccount(account.id);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM player_time").get()!.n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM player_origin").get()!.n, 0);
  assert.equal((await admin("/games/verba")).body.played.minutes, 6);
});

test("what was counted before there was an origin stays, with none", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const file = join(mkdtempSync(join(tmpdir(), "panel-")), "old.db");
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE counters (day TEXT NOT NULL, game TEXT NOT NULL, ev TEXT NOT NULL, v TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, game, ev, v)) WITHOUT ROWID");
  old.exec("INSERT INTO counters VALUES ('2026-12-08', 'aigua-verne', 'nova', '', 1), ('2026-12-08', 'aigua-verne', 'temps', '', 1099)");
  old.close();
  execFileSync(process.execPath, ["-e", 'await import("./src/stats.ts")', "--input-type=module"], { env: { ...process.env, DB_FILE: file }, stdio: "pipe" });
  const rows = new DatabaseSync(file, { readOnly: true }).prepare("SELECT origin, ev, n FROM counters ORDER BY ev").all();
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ origin: "", ev: "nova", n: 1 }, { origin: "", ev: "temps", n: 1099 }]);
});
