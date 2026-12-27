import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import express from "express";
import { accountRoutes } from "./accountroutes.ts";
import { adminRoutes } from "./adminroutes.ts";
import { fromGame, same } from "./gameauth.ts";
import { fromBrowser, reportRoutes } from "./reports.ts";
import { saveRoutes } from "./saves.ts";
import { serviceRoutes } from "./serviceroutes.ts";
import { allowed, countFromBrowser } from "./stats.ts";
import { countVisit, WEB } from "./visits.ts";
import { notice } from "./stripe.ts";
import { heard } from "./subscriptions.ts";

// The service: the accounts of the games (for the games' servers, with their keys) and the owner's panel (with a password).

const SESSION_MS = 12 * 3_600_000;
const WAIT_MS = 15 * 60_000;
const TRIES = 8;

export function app({ password, https = false, reportsKey = "" }: { password: string; https?: boolean; reportsKey?: string }) {
  if (password.length < 12) throw new Error("PANEL_PASSWORD must have at least 12 characters");
  if (reportsKey && reportsKey.length < 20) throw new Error("REPORTS_KEY must have at least 20 characters");
  const a = express();
  a.disable("x-powered-by");
  a.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'");
    if (https) res.setHeader("Strict-Transport-Security", "max-age=31536000");
    next();
  });
  // Stripe's notices, that a game's server passes on as they came: the signature is of the very bytes.
  a.post("/api/stripe", express.raw({ type: () => true, limit: "512kb" }), fromGame(async (_g, req, res) => {
    const n = Buffer.isBuffer(req.body) ? notice(req.body, req.get("stripe-signature")) : null;
    if (!n) return res.status(400).json({ error: "signature" });
    try {
      await heard(n);
      res.json({ ok: true });
    } catch (err) {
      console.error(`[stripe] ${String(n.type)}:`, err instanceof Error ? err.message : err);
      res.status(500).json({ error: "again" }); // Stripe tells it again later
    }
  }));
  // How much each game is played, from the browser: open to the world (nginx lets only this, /api/report and
  // /api/save/ through). sendBeacon sends it as text, and wants no answer. The address is only for the limit, a minute, in memory.
  a.post("/api/e", express.text({ type: () => true, limit: 512 }), (req, res) => {
    if (!allowed(req.get("x-real-ip") ?? req.ip ?? "")) return void res.status(429).end();
    let body: unknown;
    try {
      body = JSON.parse(String(req.body ?? ""));
    } catch {
      return void res.status(400).end();
    }
    const web = (body as { joc?: unknown } | null)?.joc === WEB;
    res.status((web ? countVisit(body) : countFromBrowser(body)) ? 204 : 400).end();
  });
  // What players report from inside the games (task 1053): open to the world as well.
  a.post("/api/report", ...fromBrowser);
  // The saved games of the games with no server (Vesper), each with its token.
  a.use("/api/save", saveRoutes);
  a.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  }, express.json({ limit: "256kb" }));
  a.use("/api/account", accountRoutes);
  a.use("/api/service", serviceRoutes);
  // The inbox of reports, for `node tasques.mjs` (through SSH, as the panel): with REPORTS_KEY, and with nothing without it.
  a.use("/api/reports", (req, res, next) => (reportsKey && same(req.get("x-reports-key") ?? "", reportsKey) ? next() : void res.status(403).json({ error: "key" })), reportRoutes);

  // --- The owner ---------------------------------------------------------------------------------

  const cookie = https ? "__Host-panel" : "panel";
  const sessions = new Map<string, number>();
  let failures: number[] = []; // of everyone: there is one owner
  const keyOfSession = (value: string) => createHash("sha256").update(value).digest("hex");
  const sessionOf = (req: express.Request) => {
    const value = req.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(`${cookie}=`))?.slice(cookie.length + 1);
    const key = value ? keyOfSession(value) : "";
    return (sessions.get(key) ?? 0) > Date.now() ? key : null;
  };
  const setCookie = (res: express.Response, value: string, ms: number) => res.setHeader("Set-Cookie", `${cookie}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${ms / 1000}${https ? "; Secure" : ""}`);

  // Only the page itself changes anything: JSON, and from here.
  const fromHere: express.RequestHandler = (req, res, next) => {
    if (req.method !== "GET") {
      if (!req.is("application/json")) return void res.status(415).json({ error: "json" });
      const from = req.get("origin");
      if (from && (!URL.canParse(from) || new URL(from).host !== req.get("host"))) return void res.status(403).json({ error: "origin" });
    }
    next();
  };
  a.post("/api/login", fromHere, (req, res) => {
    failures = failures.filter((t) => t > Date.now() - WAIT_MS);
    if (failures.length >= TRIES) return void res.status(429).json({ error: "tries" });
    if (!same(String(req.body?.password ?? ""), password)) {
      failures.push(Date.now());
      console.warn("[panel] wrong password");
      return void res.status(403).json({ error: "password" });
    }
    failures = [];
    for (const [k, until] of sessions) if (until <= Date.now()) sessions.delete(k);
    const id = randomBytes(32).toString("base64url");
    sessions.set(keyOfSession(id), Date.now() + SESSION_MS);
    setCookie(res, id, SESSION_MS);
    res.json({ ok: true });
  });
  a.use("/api/admin", fromHere, (req, res, next) => (sessionOf(req) ? next() : void res.status(401).json({ error: "login" })), adminRoutes);
  a.post("/api/logout", fromHere, (req, res) => {
    const s = sessionOf(req);
    if (s) sessions.delete(s);
    setCookie(res, "", 0);
    res.json({ ok: true });
  });

  a.use(express.static(path.resolve(import.meta.dirname, "../public")));
  a.use("/api", (_req, res) => void res.status(404).json({ error: "not found" }));
  const failed: express.ErrorRequestHandler = (err: { status?: number }, _req, res, next) => {
    const status = err.status && err.status < 500 ? err.status : 500;
    if (status === 500) console.error("[panel]", err);
    if (res.headersSent) return next(err);
    res.status(status).json({ error: status === 500 ? "error" : "bad request" });
  };
  a.use(failed);
  return a;
}
