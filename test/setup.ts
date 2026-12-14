import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

// Temporary data, and the keys of the tests. Import it first.
process.env.DB_FILE = path.join(mkdtempSync(path.join(tmpdir(), "panel-")), "panel.db");
process.env.GAME_KEY_VERBA = "verba-key-of-the-tests";
process.env.GAME_URL_VERBA = "";
for (const k of ["SMTP_URL", "MAIL_FROM", "NODE_ENV", "SECRET", "IP_EMAILS_DAY", "IP_TRIES_DAY", "IP_REPORTS_DAY", "CODE_WAIT", "ANTHROPIC_API_KEY", "ZAI_API_KEY", "ZAI_BASE_URL", "REPORTS_KEY", "REPORTS_DIR"]) delete process.env[k];
export const REPORTS_KEY = "reports-key-of-the-tests";

export const PASSWORD = "a long password";
export const mails: string[] = [];
const { log } = console;
console.log = (...a: unknown[]) => void (String(a[0]).startsWith("[mail]") ? mails.push(String(a[0])) : String(a[0]).startsWith("[") || log(...a));

export async function start() {
  const { app } = await import("../src/app.ts");
  const server = app({ password: PASSWORD, reportsKey: REPORTS_KEY }).listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, route: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(url + route, { method, headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, headers: r.headers, body: (await r.json().catch(() => null)) as any };
  };
  const KEY = { "X-Game-Key": process.env.GAME_KEY_VERBA! };
  return {
    url,
    call,
    /** As the game's server, for a player. */
    post: (route: string, body: unknown = {}, token?: string) => call("POST", `/api${route}`, body, { ...KEY, ...(token ? { Authorization: `Bearer ${token}` } : {}) }),
    get: (route: string, token?: string) => call("GET", `/api${route}`, undefined, { ...KEY, ...(token ? { Authorization: `Bearer ${token}` } : {}) }),
    stop: () => server.close(),
  };
}
export const codeTo = (email: string) => [...mails.join("\n").matchAll(new RegExp(`to ${email}: .*?(\\d{6})`, "g"))].at(-1)![1];
