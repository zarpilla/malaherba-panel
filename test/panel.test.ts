import assert from "node:assert/strict";
import { after, test } from "node:test";
import { PASSWORD, start } from "./setup.ts";

const s = await start();
after(() => s.stop());
const login = async () => ({ Cookie: (await s.call("POST", "/api/login", { password: PASSWORD })).headers.get("set-cookie")!.split(";")[0] });
const me = await login();
const get = (route: string) => s.call("GET", `/api/admin${route}`, undefined, me);
const post = (route: string, body: unknown) => s.call("POST", `/api/admin${route}`, body, me);

test("the owner's session", async () => {
  assert.equal((await s.call("GET", "/api/admin/overview")).status, 401);
  assert.equal((await s.call("GET", "/api/admin/overview", undefined, { "X-Game-Key": process.env.GAME_KEY_VERBA! })).status, 401, "a game's key is not the owner's");
  assert.equal((await get("/overview")).status, 200);
  const c = (await s.call("POST", "/api/login", { password: PASSWORD })).headers.get("set-cookie")!;
  assert.match(c, /HttpOnly; SameSite=Strict/);
  // Only JSON, and only from its own page.
  assert.equal((await s.call("POST", "/api/admin/games/verba/settings", {}, { ...me, Origin: "https://evil.example" })).status, 403);
  assert.equal((await fetch(`${s.url}/api/admin/games/verba/settings`, { method: "POST", headers: { ...me, "Content-Type": "text/plain" }, body: "{}" })).status, 415);
  const out = { Cookie: c.split(";")[0] };
  await s.call("POST", "/api/logout", {}, out);
  assert.equal((await s.call("GET", "/api/admin/overview", undefined, out)).status, 401);
  const page = await fetch(s.url);
  assert.match(page.headers.get("content-security-policy")!, /frame-ancestors 'none'/);
  assert.equal((await fetch(`${s.url}/../.env`)).status, 404);
  assert.equal((await fetch(`${s.url}/%2e%2e/package.json`)).status, 404);
});

test("settings and players", async () => {
  const player = (await s.post("/account/new", { name: "Ro.ser" })).body;
  const other = (await s.post("/account/new", { name: "Roxser" })).body;
  const left = async (p: { token: string }) => (await s.get("/account", p.token)).body.left;
  assert.equal((await post("/games/verba/settings", { "demo.inspirations": 20 })).body.own["demo.inspirations"], 20);
  assert.deepEqual(await left(player), { inspirations: 20 });
  assert.equal((await post(`/games/verba/players/${player.id}/settings`, { "demo.inspirations": 3 })).body.left.inspirations, 3);
  await post("/games/verba/settings", { "demo.inspirations": 8 });
  assert.equal((await left(player)).inspirations, 3, "their own stays");
  assert.equal((await left(other)).inspirations, 8);
  await post(`/games/verba/players/${player.id}/settings`, { "demo.inspirations": null });
  assert.equal((await left(player)).inspirations, 8);
  await s.post("/service/take", { id: "take-0001", player: player.id, kind: "inspirations", usd: 0.01 });
  await post(`/games/verba/players/${player.id}/settings`, { "demo.inspirations": 0 });
  await post(`/games/verba/players/${player.id}/extra`, { kind: "inspirations", n: 4 });
  assert.equal((await left(player)).inspirations, 4, "less than what was used is none, not a debt");
  for (const bad of [{ "demo.inspirations": -1 }, { "demo.inspirations": "9" }, { "demo.gold": 1 }, { "demo.inspirations": 1e9 }, { dailyUsd: -1 }, { counted: 2 }, [1]]) assert.equal((await post("/games/verba/settings", bad)).status, 400, JSON.stringify(bad));
  assert.equal((await post(`/games/verba/players/${player.id}/settings`, { dailyUsd: 1 })).status, 400);
  for (const bad of [{ kind: "gold", n: 1 }, { kind: "inspirations", n: 0 }, { kind: "inspirations" }]) assert.equal((await post(`/games/verba/players/${player.id}/extra`, bad)).status, 400);
  for (const r of ["/games/ferro", "/games/ferro/players", `/games/ferro/players/${player.id}`, "/games/verba/players/nobody"]) assert.equal((await get(r)).status, 404);

  assert.equal((await post(`/games/verba/players/${other.id}/entitle`, { months: 0 })).status, 400);
  const gift = await post(`/games/verba/players/${other.id}/entitle`, { months: 2 });
  assert.equal(gift.body.subscriber, true);
  assert.equal((await post(`/games/verba/players/${other.id}/entitle`, { months: 1 })).status, 409);
  const id = gift.body.entitlements[0].id;
  assert.equal((await post(`/games/verba/players/${player.id}/entitlements/${id}/end`, {})).status, 404);
  assert.equal((await post(`/games/verba/players/${other.id}/entitlements/${id}/end`, {})).body.subscriber, false);

  assert.deepEqual((await get("/games/verba/players?q=ro.s")).body.players.map((p: any) => p.name), ["Ro.ser"]);
  assert.equal((await get("/games/verba/players?q=ro_ser")).body.total, 0);
  assert.equal((await get("/games/verba/players?q=%25")).body.total, 0);
  const o = (await get("/games/verba")).body;
  assert.equal(o.stats, null, "its server does not answer");
  assert.ok(o.log.length >= 8);
  assert.equal((await get("/overview")).body.games[0].key, true);
  assert.ok(!JSON.stringify((await get(`/games/verba/players/${player.id}`)).body).includes(player.token));
  await post("/games/verba/settings", { counted: 0 });
  assert.equal(await left(player), null);
});

test("too many wrong passwords", async () => {
  for (let i = 0; i < 8; i++) assert.equal((await s.call("POST", "/api/login", { password: "no" })).status, 403);
  assert.equal((await s.call("POST", "/api/login", { password: PASSWORD })).status, 429);
  assert.equal((await get("/overview")).status, 200, "whoever is in stays in");
});
