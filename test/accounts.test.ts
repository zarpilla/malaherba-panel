import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { codeTo, start } from "./setup.ts";

const s = await start();
after(() => s.stop());
const a = await import("../src/accounts.ts");
const { db } = await import("../src/db.ts");
const { newHandoff, takeHandoff } = await import("../src/handoff.ts");

test("addresses", () => {
  assert.equal(a.cleanEmail(" Roser@Example.com "), "roser@example.com");
  for (const bad of ["", "roser", "a@b", "a b@c.cat", "a@b.cat\nBcc: x@y.cat", "a@-b.cat"]) assert.equal(a.cleanEmail(bad), null, bad);
  assert.equal(a.mailboxOf("ro.ser+x@googlemail.com"), "roser@gmail.com");
  assert.equal(a.throwaway("x@sub.mailinator.com"), true);
  assert.equal(a.throwaway("x@example.com"), false);
});

test("sessions are kept hashed, and end", () => {
  const p = a.anonymousPlayer();
  assert.equal(a.playerOfSession(p.token)?.id, p.player.id);
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM sessions").all()).includes(p.token));
  db.prepare("UPDATE sessions SET used_on = '2020-01-01' WHERE player_id = ?").run(p.player.id);
  assert.equal(a.playerOfSession(p.token), null);
});

test("codes: once, for who asked, few tries, ten minutes", () => {
  const p = a.anonymousPlayer().player;
  const other = a.anonymousPlayer().player;
  const take = (who: { id: string }, code: string, purpose: "signin" | "delete" = "signin") => a.takeCode("roser@example.com", who.id, purpose, code);
  const code = a.newCode("roser@example.com", p.id, "signin")!;
  assert.match(code, /^\d{6}$/);
  assert.equal(take(other, code), false);
  assert.equal(take(p, code, "delete"), false);
  assert.equal(take(p, code), true);
  assert.equal(take(p, code), false);
  const second = a.newCode("roser@example.com", p.id, "signin")!;
  for (let i = 0; i < a.CODE_TRIES; i++) assert.equal(take(p, second === "000000" ? "000001" : "000000"), false);
  assert.equal(take(p, second), false, "no tries left");
  const third = a.newCode("roser@example.com", p.id, "signin")!;
  db.prepare("UPDATE email_codes SET expires = '2020-01-01'").run();
  assert.equal(take(p, third), false);
  let sent = 3;
  while (a.newCode("roser+x@example.com", other.id, "signin")) assert.ok(sent++ < 50);
  assert.equal(sent, a.CODES_A_DAY, "each mailbox, however it is written");
});

test("handoff: once, five minutes, hashed", () => {
  const { player } = a.anonymousPlayer();
  const late = newHandoff(player.id, null);
  db.prepare("UPDATE handoffs SET expires = '2020-01-01'").run();
  assert.equal(takeHandoff(late), null);
  const code = newHandoff(player.id, "isle");
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM handoffs").all()).includes(code));
  assert.equal(takeHandoff(code)?.island, "isle");
  assert.equal(takeHandoff(code), null);
});

test("only a game's server, with its key", async () => {
  for (const key of [undefined, "", "no"]) {
    for (const route of ["/api/account/new", "/api/service/whois", "/api/service/take"]) assert.equal((await s.call("POST", route, {}, key === undefined ? {} : { "X-Game-Key": key })).status, 403);
  }
  const had = process.env.GAME_KEY_VERBA!;
  process.env.GAME_KEY_VERBA = "";
  assert.equal((await s.call("POST", "/api/account/new", {}, { "X-Game-Key": "" })).status, 403, "no key set: closed");
  process.env.GAME_KEY_VERBA = had;
});

test("an email brings the account to another browser, and the game is told", async () => {
  const guest = (await s.post("/account/new")).body;
  assert.equal(guest.anonymous, true);
  assert.equal((await s.post("/account/email", { email: "a@example.com" })).status, 401);
  assert.equal((await s.post("/account/email", { email: "x@mailinator.com" }, guest.token)).body.error, "account.throwaway");
  assert.deepEqual((await s.post("/account/email", { email: "a@example.com", locale: "ca" }, guest.token)).body, { ok: true });
  const c = codeTo("a@example.com");
  assert.equal((await s.post("/account/email/confirm", { email: "a@example.com", code: c === "111111" ? "111112" : "111111" }, guest.token)).status, 400);
  assert.equal((await s.post("/account/email/confirm", { email: "a@example.com", code: ` ${c.slice(0, 3)} ${c.slice(3)}` }, guest.token)).body.email, "a@example.com");
  assert.equal((await s.post("/account/name", { name: "Roser" }, guest.token)).body.anonymous, false);
  assert.equal((await s.post("/account/new", { name: "ROSER" })).status, 409);
  const other = (await s.post("/account/new")).body;
  assert.deepEqual((await s.post("/account/email", { email: "a@example.com" }, other.token)).body, { ok: true }, "the same answer for anyone");
  const back = (await s.post("/account/email/confirm", { email: "a@example.com", code: codeTo("a@example.com") }, other.token)).body;
  assert.equal(back.id, guest.id);
  assert.equal(back.merged, true);
  assert.equal((await s.post("/service/whois", { token: other.token })).body.player, null, "the guest is no more");
  const { events } = (await s.get("/service/events?after=0")).body;
  assert.deepEqual(events.map((e: any) => e.event.type), ["rename", "merge"]);
  assert.deepEqual([events[1].event.from, events[1].event.to], [other.id, guest.id]);
  assert.deepEqual((await s.get(`/service/events?after=${events[1].seq}`)).body.events, []);
  // Two accounts with an email each stay two.
  const two = a.namedPlayer("Pau")!;
  a.confirmEmail(two.player, "p@example.com");
  assert.equal(a.confirmEmail(two.player, "a@example.com").merged, false);
  assert.equal(a.emailOf(two.player.id), "p@example.com");
  // Signing out one browser leaves the other.
  assert.equal((await s.post("/account/signout", {}, back.token)).status, 200);
  assert.equal((await s.get("/account", back.token)).status, 401);
  assert.equal((await s.get("/account", guest.token)).body.name, "Roser");
});

test("a player of before keeps their id and their token; nobody else's is taken", async () => {
  const old = { id: "11111111-old", name: "Roser", token: "an-old-token" };
  const adopted = (await s.post("/service/adopt", old)).body.player;
  assert.equal(adopted.id, old.id);
  assert.match(adopted.name, /^Roser \d+$/, "the name was someone's");
  assert.equal((await s.post("/service/whois", { token: old.token })).body.player.id, old.id);
  assert.equal((await s.post("/service/adopt", { ...old, token: "another-token" })).body.player.id, old.id, "another browser of theirs");
  const victim = (await s.post("/account/new")).body;
  assert.equal((await s.post("/service/adopt", { id: victim.id, name: "x1", token: "stolen-token" })).body.player, null);
  assert.equal((await s.post("/service/whois", { token: "stolen-token" })).body.player, null);
  assert.equal((await s.post("/service/adopt", { ...old, token: victim.token })).body.player, null, "a token that is someone's");
});

test("news, export and deleting", async () => {
  const p = (await s.post("/account/new")).body;
  assert.equal((await s.post("/account/news", { on: true }, p.token)).status, 400);
  await s.post("/account/email", { email: "del@example.com" }, p.token);
  await s.post("/account/email/confirm", { email: "del@example.com", code: codeTo("del@example.com") }, p.token);
  assert.equal((await s.get("/account", p.token)).body.news, false);
  assert.equal((await s.post("/account/news", { on: true }, p.token)).body.news, true);
  const all = (await s.get("/account/export", p.token)).body;
  assert.equal(all.identities[0].subject, "del@example.com");
  assert.equal((await s.post("/account/delete", { code: "000000", name: p.name }, p.token)).status, 400);
  await s.post("/account/delete/code", {}, p.token);
  assert.equal((await s.post("/account/delete", { code: codeTo("del@example.com") }, p.token)).status, 200);
  assert.equal((await s.get("/account", p.token)).status, 401);
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'events'").all() as { name: string }[]).map((t) => JSON.stringify(db.prepare(`SELECT * FROM "${t.name}"`).all())).join();
  assert.ok(!tables.includes(p.id) && !tables.includes("del@example"));
  assert.deepEqual((await s.get("/service/events?after=0")).body.events.at(-1).event.type, "delete");
  const guest = (await s.post("/account/new")).body;
  assert.equal((await s.post("/account/delete", { name: "x" }, guest.token)).status, 400);
  assert.equal((await s.post("/account/delete", { name: guest.name }, guest.token)).status, 200);
});

test("limits for each address, the player's and not the game's", async () => {
  process.env.IP_EMAILS_DAY = "1";
  const p = (await s.post("/account/new")).body;
  const send = (ip: string, n: number) => s.call("POST", "/api/account/email", { email: `n${n}@example.com` }, { "X-Game-Key": process.env.GAME_KEY_VERBA!, Authorization: `Bearer ${p.token}`, "X-Client-Ip": ip });
  assert.equal((await send("1.1.1.1", 1)).status, 200);
  assert.equal((await send("1.1.1.1", 2)).status, 429);
  assert.equal((await send("2.2.2.2", 3)).status, 200);
  assert.equal((await send("::ffff:2.2.2.2", 4)).status, 429, "the same one, in IPv6");
  assert.equal((await send("2001:db8:1:2::1", 5)).status, 200);
  assert.equal((await send("2001:db8:1:2:ffff:1:2:3", 6)).status, 429, "the same network");
  assert.equal((await send("2001:db8:1:3::1", 7)).status, 200);
  delete process.env.IP_EMAILS_DAY;
});

test("confirming an email signs out whoever was in before, and voids the links (task 0270)", async () => {
  const first = (await s.post("/account/new")).body;
  const code = (await s.post("/account/handoff", {}, first.token)).body.code;
  const victim = (await s.post("/account/handoff/take", { code })).body;
  const more = (await s.post("/account/handoff", {}, first.token)).body.code;
  await s.post("/account/email", { email: "planted@example.com" }, victim.token);
  assert.equal((await s.post("/account/email/confirm", { email: "planted@example.com", code: codeTo("planted@example.com") }, victim.token)).status, 200);
  assert.equal((await s.get("/account", victim.token)).body.email, "planted@example.com");
  assert.equal((await s.get("/account", first.token)).status, 401);
  assert.equal((await s.post("/account/handoff/take", { code: more })).status, 400);
  // Nor does a game bring an old token back.
  const id = "old-player-planted";
  assert.ok((await s.post("/service/adopt", { id, name: "Old", token: "old-token-1" })).body.player);
  assert.ok((await s.post("/service/adopt", { id, name: "Old", token: "old-token-2" })).body.player, "another browser, with no email");
  await s.post("/account/email", { email: "old@example.com" }, "old-token-2");
  await s.post("/account/email/confirm", { email: "old@example.com", code: codeTo("old@example.com") }, "old-token-2");
  assert.equal((await s.post("/service/adopt", { id, name: "Old", token: "old-token-1" })).body.player, null);
});

test("an email is not replaced with only a session (task 0271)", async () => {
  const p = (await s.post("/account/new")).body;
  const confirm = async (email: string) => {
    await s.post("/account/email", { email }, p.token);
    return s.post("/account/email/confirm", { email, code: codeTo(email) }, p.token);
  };
  assert.equal((await confirm("mine@example.com")).status, 200);
  assert.equal((await confirm("thief@example.com")).body.error, "account.hasEmail");
  assert.equal(a.emailOf(p.id), "mine@example.com");
  assert.equal((await confirm("mine@example.com")).status, 200, "its own, again");
});

test("whoever asks for someone else's codes does not use up the owner's (task 0276)", () => {
  const stranger = a.anonymousPlayer().player;
  const owner = a.anonymousPlayer().player;
  for (let i = 0; i < a.CODES_A_DAY; i++) assert.ok(a.newCode("locked@example.com", stranger.id, "signin", "8.8.8.8"));
  assert.equal(a.newCode("locked@example.com", stranger.id, "signin", "8.8.8.8"), null);
  assert.equal(a.newCode("locked@example.com", a.anonymousPlayer().player.id, "signin", "8.8.8.8"), null, "nor as another player");
  assert.ok(a.newCode("locked@example.com", owner.id, "signin", "7.7.7.7"));
  let sent = a.CODES_A_DAY + 1;
  for (let i = 0; i < 99; i++) if (a.newCode("locked@example.com", stranger.id, "signin", `6.6.6.${i}`)) sent++;
  assert.equal(sent, a.CODES_A_MAILBOX, "and the mailbox is not flooded");
  assert.ok(a.newCode("locked@example.com", owner.id, "delete", "8.8.8.8"), "the account can still be deleted");
});

test("the domain someone owns", () => {
  for (const [email, domain] of [["a@gmail.com", null], ["a@googlemail.com", null], ["a@mine.example", "mine.example"], ["a@x.y.mine.example", "mine.example"], ["a@x.mine.co.uk", "mine.co.uk"], ["a@mine.cat", "mine.cat"], ["a@hotmail.co.uk", null]] as const) assert.equal(a.domainOf(email), domain, email);
});

test("a mailbox has one account, and only its very address signs in to it (tasks 0279 and 0288)", async () => {
  const confirm = async (email: string) => {
    const p = (await s.post("/account/new")).body;
    await s.post("/account/email", { email }, p.token);
    return { guest: p.id, ...(await s.post("/account/email/confirm", { email, code: codeTo(email.replace(/[+.]/g, "\\$&")) }, p.token)).body };
  };
  const first = await confirm("jordi@mailbox.example");
  assert.equal(first.id, first.guest);
  const plus = await confirm("jordi+more@mailbox.example");
  assert.equal(plus.error, "account.sameMailbox");
  assert.equal(plus.token, undefined);
  assert.equal((await confirm("jordi@mailbox.example")).id, first.id);
  assert.notEqual((await confirm("jor.di@mailbox.example")).id, first.id, "dots, only in Gmail");
  const g = await confirm("an.na+x@googlemail.com");
  assert.equal(g.email, "an.na+x@googlemail.com");
  assert.equal((await confirm("anna@gmail.com")).error, "account.sameMailbox");
  assert.equal((await confirm("an.na+x@googlemail.com")).id, g.id);
  assert.notEqual((await confirm("+a@mailbox.example")).id, (await confirm("+b@mailbox.example")).id, "nothing before the +");
  // Its own, written in another way: nothing changes.
  const p = a.anonymousPlayer().player;
  a.confirmEmail(p, "own@mailbox.example");
  assert.equal(a.wouldReplaceEmail(p.id, "own+x@mailbox.example"), false);
  assert.equal(a.confirmEmail(p, "own+x@mailbox.example").player.id, p.id);
  assert.equal(a.emailOf(p.id), "own@mailbox.example");
  assert.throws(() => db.prepare("INSERT INTO identities (kind, subject, player_id, created_at, mailbox) VALUES ('email', 'own+z@mailbox.example', ?, 'x', 'own@mailbox.example')").run(a.anonymousPlayer().player.id), /UNIQUE/);
});

test("a database of before, with two accounts of a mailbox, starts", () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "panel-old-")), "panel.db");
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE players (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, anonymous INTEGER NOT NULL DEFAULT 0, adopted_by TEXT, created_at TEXT NOT NULL);
    CREATE TABLE identities (kind TEXT NOT NULL, subject TEXT NOT NULL, player_id TEXT NOT NULL REFERENCES players(id), created_at TEXT NOT NULL, PRIMARY KEY (kind, subject));
    INSERT INTO players (id, name, created_at) VALUES ('1', 'One', 'x'), ('2', 'Two', 'x');
    INSERT INTO identities VALUES ('email', 'a@b.cat', '1', '2026-01-01'), ('email', 'a+x@b.cat', '2', '2026-01-02');`);
  old.close();
  const code = `const a = await import("./src/accounts.ts"); const as = (e) => a.confirmEmail(a.anonymousPlayer().player, e).player.id; console.log(["a@b.cat", "a+x@b.cat"].map(as).join(), a.mailboxTaken("3", "a+new@b.cat"));`;
  for (let i = 0; i < 2; i++) assert.equal(execFileSync(process.execPath, ["--input-type=module-typescript", "-e", code], { env: { ...process.env, DB_FILE: file }, encoding: "utf8", cwd: path.resolve(import.meta.dirname, "..") }).trim(), "1,2 true");
});

test("a code, and the next one half a minute later; someone else's do not make the owner wait", async () => {
  process.env.CODE_WAIT = "30";
  try {
    const p = a.anonymousPlayer();
    const ask = (email: string) => s.post("/account/email", { email, locale: "ca" }, p.token);
    assert.equal((await ask("wait@example.com")).status, 200);
    const code = codeTo("wait@example.com");
    const soon = await ask("wait@example.com");
    assert.equal(soon.status, 429);
    assert.equal(soon.body.error, "account.wait");
    assert.ok(soon.body.wait > 0 && soon.body.wait <= 30);
    assert.equal((await ask("other@example.com")).status, 200);
    assert.equal(a.codeWait("wait@example.com", "signin", "203.0.113.9"), 0);
    assert.equal(a.codeWait("wait@example.com", "delete"), 0);
    // The one that was sent is still good.
    assert.equal((await s.post("/account/email/confirm", { email: "wait@example.com", code }, p.token)).status, 200);
    process.env.CODE_WAIT = "0";
    assert.equal((await ask("wait@example.com")).status, 200);
  } finally {
    delete process.env.CODE_WAIT;
  }
});
