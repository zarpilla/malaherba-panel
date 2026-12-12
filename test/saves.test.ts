import assert from "node:assert/strict";
import { after, test } from "node:test";
import { codeTo, mails, start } from "./setup.ts";

const s = await start();
after(() => s.stop());
const { db } = await import("../src/db.ts");

// From the browser: no key, and the token in a header. Each call from its own address, for the limit of the minute.
let ip = 0;
const call = async (method: string, route: string, body?: unknown, token?: string) => {
  const r = await fetch(`${s.url}/api/save${route}`, {
    method,
    headers: { "X-Real-IP": `10.0.${ip++ >> 8}.${ip & 255}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, headers: r.headers, body: (await r.json().catch(() => null)) as any };
};
async function enter(email: string) {
  const asked = await call("POST", "/vesper/email", { email, lang: "ca" });
  assert.equal(asked.status, 200);
  const r = await call("POST", "/vesper/enter", { email, attempt: asked.body.attempt, code: codeTo(email) });
  assert.equal(r.status, 200);
  return r.body.token as string;
}
const data = (n: number) => ({ season: { merit: n }, state: null });

test("a saved game goes from one browser to another", async () => {
  const one = await enter("nora@example.com");
  assert.match(mails.at(-1)!, /codi de Vesper/);
  assert.deepEqual((await call("GET", "/vesper", undefined, one)).body, { email: "nora@example.com", save: null });
  const kept = await call("PUT", "/vesper", { base: 0, format: 1, data: data(1) }, one);
  assert.equal(kept.status, 200);
  const two = await enter("nora@example.com");
  const got = await call("GET", "/vesper", undefined, two);
  assert.equal(got.body.save.rev, kept.body.rev);
  assert.deepEqual(got.body.save.data, data(1));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM identities WHERE subject = 'nora@example.com'").get()!.n, 1);
  // the second goes on; the first, that does not know, writes nothing over it
  const on = await call("PUT", "/vesper", { base: kept.body.rev, format: 1, data: data(2) }, two);
  assert.equal(on.status, 200);
  assert.equal((await call("PUT", "/vesper", { base: kept.body.rev, format: 1, data: data(9) }, one)).status, 409);
  assert.equal((await call("PUT", "/vesper", { base: 0, format: 1, data: data(9) }, one)).status, 409);
  assert.deepEqual((await call("GET", "/vesper", undefined, one)).body.save.data, data(2));
  // deleted and saved again is not taken for the one before
  assert.equal((await call("DELETE", "/vesper", undefined, one)).status, 200);
  assert.equal((await call("PUT", "/vesper", { base: on.body.rev, format: 1, data: data(3) }, two)).status, 409);
  assert.equal((await call("POST", "/vesper/leave", {}, one)).status, 200);
  assert.equal((await call("GET", "/vesper", undefined, one)).status, 401);
});

test("the code: of who asked for it, and only once", async () => {
  const a = await call("POST", "/vesper/email", { email: "pol@example.com" });
  const code = codeTo("pol@example.com");
  const b = await call("POST", "/vesper/email", { email: "pol@example.com" });
  assert.equal((await call("POST", "/vesper/enter", { email: "pol@example.com", attempt: b.body.attempt, code })).status, code === codeTo("pol@example.com") ? 200 : 400);
  assert.equal((await call("POST", "/vesper/enter", { email: "pol@example.com", attempt: "x", code })).status, 400);
  assert.equal((await call("POST", "/vesper/enter", { email: "pol@example.com", attempt: a.body.attempt, code })).status, 200);
  assert.equal((await call("POST", "/vesper/enter", { email: "pol@example.com", attempt: a.body.attempt, code })).status, 400);
  assert.equal((await call("POST", "/vesper/email", { email: "pol" })).body.error, "badEmail");
  // another way of writing the same mailbox does not enter, nor makes a second account
  const c = await call("POST", "/vesper/email", { email: "pol+2@example.com" });
  assert.equal((await call("POST", "/vesper/enter", { email: "pol+2@example.com", attempt: c.body.attempt, code: codeTo("pol\\+2@example.com") })).body.error, "sameMailbox");
});

test("the token is only of the saved game", async () => {
  const token = await enter("mar@example.com");
  assert.equal((await s.get("/account", token)).status, 401, "not of VERBA");
  assert.equal((await s.post("/service/whois", { token })).body.player, null);
  const verba = (await s.post("/account/new")).body.token as string;
  assert.equal((await call("GET", "/vesper", undefined, verba)).status, 401, "nor VERBA's of this");
  assert.equal((await call("GET", "/vesper")).status, 401);
  for (const other of ["verba", "suma-zero", "nothing"]) assert.equal((await call("GET", `/${other}`, undefined, token)).status, 404, other);
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM save_sessions").all()).includes(token), "kept hashed");
});

test("one account with VERBA, with its demo for the email", async () => {
  await enter("aina@example.com");
  const made = (await s.post("/account/new")).body;
  await s.post("/account/email", { email: "aina@example.com" }, made.token);
  const r = await s.post("/account/email/confirm", { email: "aina@example.com", code: codeTo("aina@example.com") }, made.token);
  assert.equal(r.status, 200);
  assert.equal(r.body.merged, true);
  assert.equal(r.body.left.inspirations, 40, "what the demo and the email give");
  // and the other way round: whoever had a city enters as themselves
  const save = await enter("aina@example.com");
  await call("PUT", "/vesper", { base: 0, format: 1, data: data(7) }, save);
  const all = await s.get("/account/export", r.body.token);
  assert.deepEqual(all.body.saves.map((x: any) => [x.game, x.data]), [["vesper", data(7)]]);
});

test("what is not a saved game", async () => {
  const token = await enter("laia@example.com");
  const put = async (body: unknown) => (await call("PUT", "/vesper", body, token)).status;
  for (const bad of [{}, { base: 0, format: 1 }, { base: 0, format: 1, data: [] }, { base: -1, format: 1, data: {} }, { base: "0", format: 1, data: {} }]) assert.equal(await put(bad), 400, JSON.stringify(bad));
  assert.equal(await put({ base: 0, format: 1, data: { x: "a".repeat(201_000) } }), 413);
  assert.equal(await put({ base: 0, format: 1, data: { x: "a".repeat(400_000) } }), 413);
});

test("from any page, and at most so many a minute", async () => {
  const pre = await fetch(`${s.url}/api/save/vesper`, { method: "OPTIONS", headers: { Origin: "https://html-classic.itch.zone", "Access-Control-Request-Method": "PUT" } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), "*");
  assert.match(pre.headers.get("access-control-allow-headers")!, /Authorization/);
  let last = 0;
  for (let i = 0; i < 61; i++) last = (await fetch(`${s.url}/api/save/vesper`, { headers: { "X-Real-IP": "203.0.113.9" } })).status;
  assert.equal(last, 429);
});

test("deleting the account, with a code", async () => {
  const token = await enter("quim@example.com");
  await call("PUT", "/vesper", { base: 0, format: 1, data: data(1) }, token);
  assert.deepEqual((await call("GET", "/vesper/export", undefined, token)).body.saves[0].data, data(1));
  assert.equal((await call("POST", "/vesper/delete", { code: "" }, token)).status, 400);
  await call("POST", "/vesper/delete/code", { lang: "ca" }, token);
  assert.match(mails.at(-1)!, /ciutats de VERBA/);
  const before = db.prepare("SELECT COUNT(*) AS n FROM saves").get()!.n as number;
  assert.equal((await call("POST", "/vesper/delete", { code: codeTo("quim@example.com") }, token)).status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM saves").get()!.n, before - 1);
  assert.equal((await call("GET", "/vesper", undefined, token)).status, 401);
});
