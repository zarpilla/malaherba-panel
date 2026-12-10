import { forgetTakes } from "./allowances.ts";
import { app } from "./app.ts";
import { GAMES, keyOf, urlOf } from "./games.ts";
import { sortPending } from "./reports.ts";
import { triagers } from "./triage.ts";
import { managed, stripeOn, testMode } from "./stripe.ts";
import { round, sells } from "./subscriptions.ts";

setInterval(forgetTakes, 3_600_000).unref();
const rounds = () => void round().catch((err) => console.error("[stripe]", err));
rounds();
setInterval(rounds, 3_600_000).unref();

const port = Number(process.env.PORT || 8790);
const host = process.env.HOST || "127.0.0.1";
const keys = GAMES.map(keyOf).filter(Boolean);
if (keys.some((k) => k.length < 20) || new Set(keys).size < keys.length) throw new Error("each GAME_KEY_... must be its own, of at least 20 characters");
app({ password: process.env.PANEL_PASSWORD?.trim() ?? "", https: process.env.PANEL_HTTPS === "1", reportsKey: process.env.REPORTS_KEY?.trim() ?? "" }).listen(port, host, (err?: Error) => {
  if (err) throw err;
  console.log(`[panel] http://${host}:${port}`);
  for (const g of GAMES) console.log(`[panel] ${g.id}: ${keyOf(g) ? "key set" : "no key"}${urlOf(g) ? `, ${urlOf(g)}` : ""}${sells(g) ? ", sells" : ""}`);
  console.log(`[panel] reports: AI ${triagers().map(([n]) => n).join(", ") || "none"}${process.env.REPORTS_KEY?.trim() ? ", key set" : ", no key for tasques.mjs"}`);
  void sortPending().catch((err) => console.error("[reports]", err));
  if (stripeOn()) console.log(`[panel] Stripe${testMode() ? " (test mode)" : ""}, VAT: ${managed() ? "Stripe's" : "ours"}${process.env.STRIPE_WEBHOOK_SECRET ? "" : ", NO WEBHOOK SECRET"}`);
});
