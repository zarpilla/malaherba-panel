import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import express from "express";
import { db } from "./db.ts";
import { gameById } from "./games.ts";
import { ipAllows } from "./limits.ts";
import { mailEnabled, sendMail } from "./mailer.ts";
import { triage, triagers, type Triage } from "./triage.ts";

// What players report from inside the games (task 1053): an error, an idea, something to change. It comes from the
// browser, with no account, to POST /api/report (the second route open to the world). It waits here, in the owner's inbox,
// with what an AI made of it, until the owner makes it a task in tasques/ (from the panel, or with `node tasques.mjs
// importa`), joins it to one, or throws it away. Whoever left an email is told when it is closed, and the email is then
// forgotten. The screenshots are files, next to the database.
//
//   new ──► task (became task NNN) ──► closed (the email, if any, is sent)
//       ──► joined (to task NNN)   ──►
//       ──► discarded (and back to new)

db.exec(`
  CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game TEXT NOT NULL,
    at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'new',
    text TEXT NOT NULL,
    email TEXT,
    lang TEXT NOT NULL,
    context TEXT NOT NULL,
    shots INTEGER NOT NULL DEFAULT 0,
    ai TEXT,
    ai_by TEXT,
    task TEXT,
    note TEXT,
    done_at TEXT
  );
  CREATE INDEX IF NOT EXISTS reports_status ON reports (status, id);
`);

export const STATUSES = ["new", "task", "joined", "discarded", "closed"] as const;
type Status = (typeof STATUSES)[number];
const OPEN: Status[] = ["new", "task", "joined"];
const LANGS = ["ca", "en", "es"];
export const MOST_TEXT = 4000;
const MOST_CONTEXT = 16_000;
const MOST_SHOT = 1_500_000;

const DIR = process.env.REPORTS_DIR?.trim() || (process.env.DB_FILE === ":memory:" ? path.resolve("data/reports") : path.join(path.dirname(process.env.DB_FILE || path.resolve(import.meta.dirname, "../data/panel.db")), "reports"));
const shotFile = (id: number, n: number, mime: string) => path.join(DIR, `${id}-${n}.${mime.split("/")[1]}`);
const SHOT_KINDS = ["image/jpeg", "image/png", "image/webp"] as const;

interface Row {
  id: number;
  game: string;
  at: string;
  status: Status;
  text: string;
  email: string | null;
  lang: string;
  context: string;
  shots: number;
  ai: string | null;
  ai_by: string | null;
  task: string | null;
  note: string | null;
  done_at: string | null;
}
const rowOf = (id: number) => db.prepare("SELECT * FROM reports WHERE id = ?").get(id) as Row | undefined;
const aiOf = (r: Row) => (r.ai ? (JSON.parse(r.ai) as Triage) : null);

// --- From the browser -------------------------------------------------------------------------------

type Shot = { mime: "image/jpeg" | "image/png" | "image/webp"; data: Buffer };
/** A screenshot as a data: URL, made sure it is the image it says. */
function shotOf(v: unknown): Shot | null | false {
  if (v == null || v === "") return null;
  const m = typeof v === "string" ? /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(v) : null;
  if (!m) return false;
  const data = Buffer.from(m[2], "base64");
  const mime = m[1] as Shot["mime"];
  const ok =
    mime === "image/jpeg" ? data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
    : mime === "image/png" ? data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    : data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP";
  return ok && data.length <= MOST_SHOT ? { mime, data } : false;
}

export interface Incoming {
  game: string;
  text: string;
  email: string | null;
  lang: string;
  context: string;
  shot: Shot | null;
}

/** The body of /api/report: {joc, text, email?, lang?, context?, shot?}. Null when it is not good. */
export function incoming(body: unknown): Incoming | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const game = typeof b.joc === "string" ? gameById(b.joc) : undefined;
  const text = typeof b.text === "string" ? b.text.replace(/\r\n?/g, "\n").trim() : "";
  if (!game || text.length < 3 || text.length > MOST_TEXT) return null;
  const rawEmail = typeof b.email === "string" ? b.email.trim() : "";
  if (rawEmail && (rawEmail.length > 200 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(rawEmail))) return null;
  const shot = shotOf(b.shot);
  if (shot === false) return null;
  let context = JSON.stringify(b.context && typeof b.context === "object" ? b.context : {});
  if (context.length > MOST_CONTEXT) context = JSON.stringify({ cut: context.slice(0, MOST_CONTEXT) });
  const lang = typeof b.lang === "string" && LANGS.includes(b.lang) ? b.lang : "en";
  return { game: game.id, text, email: rawEmail || null, lang, context, shot };
}

/** Keeps a report, and has it sorted (later, not waited for). Its id. */
export function keep(r: Incoming): number {
  const { lastInsertRowid } = db
    .prepare("INSERT INTO reports (game, at, text, email, lang, context, shots) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(r.game, new Date().toISOString(), r.text, r.email, r.lang, r.context, r.shot ? 1 : 0);
  const id = Number(lastInsertRowid);
  if (r.shot) {
    mkdirSync(DIR, { recursive: true });
    writeFileSync(shotFile(id, 1, r.shot.mime), r.shot.data);
  }
  void sort(id);
  return id;
}

/** In memory, a minute: a few reports from an address. (And a day, by network, in limits.ts.) */
const A_MINUTE = 3;
let calls = new Map<string, number>();
setInterval(() => (calls = new Map()), 60_000).unref();

/** POST /api/report, from any page (the site, itch.io, the desktop): text with JSON, so that there is no preflight. */
export const fromBrowser: express.RequestHandler[] = [
  (_req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "no-store");
    next();
  },
  express.text({ type: () => true, limit: "2mb" }),
  (req, res) => {
    const ip = req.get("x-real-ip") ?? req.ip ?? "";
    const n = (calls.get(ip) ?? 0) + 1;
    calls.set(ip, n);
    if (n > A_MINUTE) return void res.status(429).json({ error: "wait" });
    let body: unknown;
    try {
      body = JSON.parse(String(req.body ?? ""));
    } catch {
      return void res.status(400).json({ error: "bad report" });
    }
    const r = incoming(body);
    if (!r) return void res.status(400).json({ error: "bad report" });
    if (!ipAllows(ip, "reports")) return void res.status(429).json({ error: "wait" });
    res.status(201).json({ ok: true, id: keep(r) });
  },
];

// --- Sorting, by an AI ------------------------------------------------------------------------------

const sorting = new Set<number>();
/** Has an AI sort a report: what it made of it, or nothing when no model could (it stays as it came). */
export async function sort(id: number) {
  const r = rowOf(id);
  if (!r || sorting.has(id) || !triagers().length) return;
  sorting.add(id);
  try {
    const shotPath = r.shots ? SHOT_KINDS.map((mime) => shotFile(id, 1, mime)).find(existsSync) : undefined;
    const others = (db.prepare(`SELECT id, ai FROM reports WHERE game = ? AND id != ? AND ai IS NOT NULL AND status IN ('new','task','joined') ORDER BY id DESC LIMIT 60`).all(r.game, id) as { id: number; ai: string }[])
      .map((o) => ({ id: o.id, title: (JSON.parse(o.ai) as Triage).title }));
    const out = await triage({
      game: r.game,
      gameName: gameById(r.game)?.name ?? r.game,
      text: r.text,
      context: JSON.parse(r.context),
      shot: shotPath ? { mime: `image/${path.extname(shotPath).slice(1)}` as Shot["mime"], data: readFileSync(shotPath) } : null,
      others,
    });
    if (out) db.prepare("UPDATE reports SET ai = ?, ai_by = ? WHERE id = ?").run(JSON.stringify(out.triage), out.by, id);
  } finally {
    sorting.delete(id);
  }
}

/** Those that came while no model answered: once, when the panel starts. */
export async function sortPending() {
  for (const { id } of db.prepare("SELECT id FROM reports WHERE ai IS NULL AND status = 'new' ORDER BY id LIMIT 50").all() as { id: number }[]) await sort(id);
}

// --- The owner: in the panel, and with REPORTS_KEY (node tasques.mjs) -------------------------------

const brief = (r: Row) => {
  const ai = aiOf(r);
  return { id: r.id, game: r.game, at: r.at, status: r.status, title: ai?.title ?? r.text.slice(0, 80), summary: ai?.summary ?? null, kind: ai?.kind ?? null, priority: ai?.priority ?? null, spam: ai?.spam ?? false, duplicateOf: ai?.duplicateOf ?? null, hasEmail: !!r.email, shots: r.shots, task: r.task };
};
const whole = (r: Row) => ({ ...brief(r), text: r.text, email: r.email, lang: r.lang, context: JSON.parse(r.context), ai: aiOf(r), aiBy: r.ai_by, canSort: triagers().length > 0, note: r.note, doneAt: r.done_at });

export const counts = () => Object.fromEntries((db.prepare("SELECT status, COUNT(*) AS n FROM reports GROUP BY status").all() as { status: string; n: number }[]).map((x) => [x.status, x.n]));

export const reportRoutes = express.Router();

reportRoutes.get("/", (req, res) => {
  const status = String(req.query.status ?? "new");
  const game = String(req.query.game ?? "");
  const which = status === "all" ? [...STATUSES] : status === "open" ? OPEN : STATUSES.includes(status as Status) ? [status] : null;
  if (!which) return void res.status(400).json({ error: "bad status" });
  const rows = db.prepare(`SELECT * FROM reports WHERE status IN (${which.map(() => "?").join(",")}) AND (? = '' OR game = ?) ORDER BY id DESC LIMIT 300`).all(...which, game, game) as unknown as Row[];
  res.json({ counts: counts(), mail: mailEnabled(), ai: triagers().map(([n]) => n), reports: rows.map(brief) });
});

const one = (f: (r: Row, req: express.Request, res: express.Response) => unknown): express.RequestHandler => async (req, res) => {
  const r = rowOf(Number(req.params.id));
  if (!r) return void res.status(404).json({ error: "no such report" });
  await f(r, req, res);
};

reportRoutes.get("/:id", one((r, _req, res) => res.json(whole(r))));

reportRoutes.get("/:id/shots/:n", one((r, req, res) => {
  const n = Number(req.params.n);
  if (!Number.isInteger(n) || n < 1 || n > r.shots) return void res.status(404).json({ error: "no such shot" });
  const mime = SHOT_KINDS.find((m) => existsSync(shotFile(r.id, n, m)));
  if (!mime) return void res.status(404).json({ error: "no such shot" });
  res.setHeader("Content-Type", mime);
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.send(readFileSync(shotFile(r.id, n, mime)));
}));

const CLOSED = {
  ca: ["{game}: ja hem arreglat el que ens vas dir", "Hola,\n\nGràcies per escriure'ns des de {game} el {date}. El que ens vas explicar ja està resolt.{note}\n\nEl que vas escriure:\n«{text}»\n\nAquest és l'únic correu que rebràs: ja hem esborrat la teva adreça."],
  es: ["{game}: ya hemos arreglado lo que nos dijiste", "Hola:\n\nGracias por escribirnos desde {game} el {date}. Lo que nos contaste ya está resuelto.{note}\n\nLo que escribiste:\n«{text}»\n\nEste es el único correo que recibirás: ya hemos borrado tu dirección."],
  en: ["{game}: we have fixed what you told us", "Hello,\n\nThank you for writing to us from {game} on {date}. What you told us about is now sorted.{note}\n\nWhat you wrote:\n“{text}”\n\nThis is the only email you will get: we have already deleted your address."],
} as const;

async function tellClosed(r: Row, note: string) {
  if (!r.email) return;
  const lang = (r.lang as keyof typeof CLOSED) in CLOSED ? (r.lang as keyof typeof CLOSED) : "en";
  const [subject, body] = CLOSED[lang];
  const from = gameById(r.game) ?? { name: r.game, color: "#9cc46a" };
  const game = from.name;
  const date = new Date(r.at).toLocaleDateString(r.lang === "en" ? "en-GB" : r.lang);
  const text = r.text.length > 600 ? `${r.text.slice(0, 600)}…` : r.text;
  await sendMail(r.email, from, subject.replace("{game}", game), body.replace("{game}", game).replace("{date}", date).replace("{note}", note ? `\n\n${note}` : "").replace("{text}", text), lang);
}

/**
 * {action: discard | task | join | close | reopen | sort | delete, task?: "1084", note?}: what the owner does with a report.
 * `delete` forgets it for good, with its screenshots: for what should never have been kept.
 */
reportRoutes.post("/:id", one(async (r, req, res) => {
  const { action, task, note } = (req.body ?? {}) as { action?: string; task?: unknown; note?: unknown };
  const taskId = typeof task === "string" || typeof task === "number" ? String(task).trim() : "";
  const words = typeof note === "string" ? note.trim().slice(0, 1000) : "";
  const set = (status: Status, extra = "", ...args: (string | null)[]) => db.prepare(`UPDATE reports SET status = ?${extra} WHERE id = ?`).run(status, ...args, r.id);
  switch (action) {
    case "discard":
      if (r.status === "closed") return void res.status(409).json({ error: "closed" });
      set("discarded", ", email = NULL, note = ?, done_at = ?", words || null, new Date().toISOString());
      break;
    case "reopen":
      if (r.status !== "discarded") return void res.status(409).json({ error: "not discarded" });
      set("new", ", done_at = NULL");
      break;
    case "task":
    case "join":
      if (!/^\d{1,6}$/.test(taskId)) return void res.status(400).json({ error: "bad task" });
      if (r.status === "closed" || r.status === "discarded") return void res.status(409).json({ error: r.status });
      set(action === "task" ? "task" : "joined", ", task = ?", taskId);
      break;
    case "close":
      if (r.status === "closed" || r.status === "discarded") return void res.status(409).json({ error: r.status });
      try {
        await tellClosed(r, words);
      } catch (err) {
        console.error(`[reports] ${r.id}: the email was not sent:`, err instanceof Error ? err.message : err);
        return void res.status(502).json({ error: "mail" });
      }
      set("closed", ", email = NULL, note = COALESCE(?, note), done_at = ?", words || null, new Date().toISOString());
      break;
    case "sort":
      if (!triagers().length) return void res.status(409).json({ error: "no AI" });
      await sort(r.id);
      break;
    case "delete":
      for (let n = 1; n <= r.shots; n++) for (const mime of SHOT_KINDS) rmSync(shotFile(r.id, n, mime), { force: true });
      db.prepare("DELETE FROM reports WHERE id = ?").run(r.id);
      console.log(`[reports] ${r.id}: deleted`);
      return void res.json({ ok: true, deleted: r.id });
    default:
      return void res.status(400).json({ error: "bad action" });
  }
  console.log(`[reports] ${r.id}: ${action}${taskId ? ` ${taskId}` : ""}`);
  res.json(whole(rowOf(r.id)!));
}));

