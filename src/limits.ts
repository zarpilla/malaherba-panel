import { db } from "./db.ts";
import { networkOf, WIDE, wideOf } from "./network.ts";
import { keyed } from "./secret.ts";

// How many of each a network may do a day: in production even when not set, in development only when it is. Networks are
// kept hashed, and for a day.

db.exec("CREATE TABLE IF NOT EXISTS ip_use (day TEXT NOT NULL, ip TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, ip, kind))");
const LIMITS = { emails: { env: "IP_EMAILS_DAY", production: 20 }, tries: { env: "IP_TRIES_DAY", production: 60 }, reports: { env: "IP_REPORTS_DAY", production: 20 } };

export function ipAllows(ip: string | undefined, kind: keyof typeof LIMITS): boolean {
  const raw = process.env[LIMITS[kind].env]?.trim();
  const limit = raw && Number.isFinite(Number(raw)) ? Number(raw) : process.env.NODE_ENV === "production" ? LIMITS[kind].production : null;
  if (limit === null) return true;
  const day = new Date().toISOString().slice(0, 10);
  db.prepare("DELETE FROM ip_use WHERE day < ?").run(day);
  const one = (net: string, most: number) => db.prepare("INSERT INTO ip_use (day, ip, kind, n) SELECT ?, ?, ?, 1 WHERE ? > 0 ON CONFLICT (day, ip, kind) DO UPDATE SET n = n + 1 WHERE n < ?").run(day, keyed("ip", `${day} ${net}`).slice(0, 24), kind, most, most).changes > 0;
  const wide = wideOf(ip);
  return one(networkOf(ip), limit) && (!wide || one(wide, limit * WIDE));
}
