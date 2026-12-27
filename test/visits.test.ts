import assert from "node:assert/strict";
import { after, test } from "node:test";
import { PASSWORD, start } from "./setup.ts";

const s = await start();
after(() => s.stop());
const me = { Cookie: (await s.call("POST", "/api/login", { password: PASSWORD })).headers.get("set-cookie")!.split(";")[0] };
const beacon = (body: unknown) => fetch(`${s.url}/api/e`, { method: "POST", headers: { "Content-Type": "text/plain", "X-Real-IP": "203.0.113.8" }, body: JSON.stringify(body) }).then((r) => r.status);

test("the site: pages, sessions and where they come from", async () => {
  const visita = { joc: "web", ev: "visita" };
  for (const b of [{ v: "inici", o: "cercador" }, { v: "vesper", o: "dins" }, { v: "vesper", o: "xarxes" }, {}]) assert.equal(await beacon({ ...visita, ...b }), 204);
  for (const b of [{ v: "inici" }, { o: "directe" }, { v: "<b>", o: "directe" }, { v: "inici", o: "google" }, { v: 3, o: "dins" }, { ev: "nova" }]) assert.equal(await beacon({ ...visita, ...b }), 400, JSON.stringify(b));
  for (const [v, code] of [["cafe", 204], ["cafe", 204], ["altre", 400]]) assert.equal(await beacon({ joc: "web", ev: "clic", v }), code);
  const o = (await s.call("GET", "/api/admin/overview?days=7", undefined, me)).body;
  assert.deepEqual([o.web.sessions, o.web.pages, o.web.daily.length], [3, 4, 1]);
  assert.deepEqual(o.web.byPage, { inici: { views: 1, entries: 1 }, vesper: { views: 2, entries: 1 }, "": { views: 1, entries: 1 } });
  assert.deepEqual(o.web.from, { cercador: 1, xarxes: 1, "": 1 });
  assert.deepEqual(o.web.clicks, { cafe: 2 });
  assert.ok(!o.games.some((g: any) => g.id === "web"), "it is not a game");
  const before = (await s.call("GET", "/api/admin/overview?days=1&ago=1", undefined, me)).body;
  assert.equal(before.web.sessions, 0);
});
