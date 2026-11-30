import { createHmac, randomBytes } from "node:crypto";
import { db } from "./db.ts";

// The server's secret: what is kept of a token, a code or an email that only has to be recognised again. From SECRET, or
// made once and kept in the database.

db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('secret', ?)").run(randomBytes(32).toString("hex"));
const secret = process.env.SECRET?.trim() || (db.prepare("SELECT value FROM meta WHERE key = 'secret'").get() as { value: string }).value;

/** A keyed hash: `use` keeps the hashes of one thing from being taken for those of another. */
export const keyed = (use: string, value: string) => createHmac("sha256", secret).update(`${use}\0${value}`).digest("hex");
