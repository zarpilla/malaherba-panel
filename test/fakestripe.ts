import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

// A Stripe of one's own: what the panel asks of it, kept in memory, with the buyer's part to be done by hand.

type Json = Record<string, any>;
/** a[b][0]=c, back to an object. */
function unform(text: string): Json {
  const out: Json = {};
  for (const [k, v] of new URLSearchParams(text)) {
    const path = k.replaceAll("]", "").split("[");
    let o = out;
    path.slice(0, -1).forEach((p) => (o = o[p] ??= {}));
    o[path.at(-1)!] = v;
  }
  return out;
}

export async function fakeStripe() {
  const s = { sessions: new Map<string, Json>(), subs: new Map<string, Json>(), charges: new Map<string, Json>(), asked: [] as { method: string; path: string; body: Json; version?: string; key?: string }[], down: false };
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const p of req) text += p;
    const path = req.url!.replace("/v1", "");
    const body = unform(text);
    s.asked.push({ method: req.method!, path, body, version: String(req.headers["stripe-version"]), key: String(req.headers.authorization) });
    const send = (o: Json | undefined, status = o ? 200 : 404) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(o ?? { error: { code: "resource_missing" } }));
    };
    if (s.down) return send({ error: { message: "down" } }, 500);
    const [, what, id, act] = path.split("/");
    if (what === "prices") return send(id!.startsWith("price_pack_") ? { id, unit_amount: Number(id!.slice(11)) * 100, currency: "eur", recurring: null } : { id, unit_amount: 800, currency: "eur", recurring: { interval: "month" } });
    if (what === "billing_portal") return send({ url: `https://billing.example/${body.customer}` });
    if (what === "checkout") {
      const [, , , sid, sact] = path.split("/");
      if (!sid) {
        const session = { ...body, id: `cs_test_${randomUUID().replaceAll("-", "")}`, status: "open", subscription: null, url: "https://pay.example/x" };
        s.sessions.set(session.id, session);
        return send(session);
      }
      const session = s.sessions.get(sid);
      if (sact === "expire" && session) session.status = "expired";
      return send(session);
    }
    if (what === "subscriptions") {
      const sub = s.subs.get(id!);
      if (req.method === "DELETE" && sub) Object.assign(sub, { status: "canceled", ended_at: Math.floor(Date.now() / 1000) });
      return send(sub);
    }
    if (what === "charges") return send(s.charges.get(id!));
    void act;
    send(undefined);
  }).listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  const now = () => Math.floor(Date.now() / 1000);
  return {
    ...s,
    s,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    stop: () => server.close(),
    /** The buyer pays on the page. */
    pay(sessionId: string, over: Json = {}) {
      const session = s.sessions.get(sessionId)!;
      const id = `sub_${randomUUID().replaceAll("-", "")}`;
      s.subs.set(id, { id, status: "active", customer: session.customer ?? `cus_${id.slice(4, 12)}`, currency: "eur", start_date: now(), cancel_at: null, cancel_at_period_end: false, ended_at: null, metadata: session.subscription_data.metadata, items: { data: [{ price: { unit_amount: 800 }, current_period_start: now(), current_period_end: now() + 30 * 86_400 }] }, ...over });
      Object.assign(session, { status: "complete", subscription: id });
      return s.subs.get(id)!;
    },
    /** The buyer pays for a pack on its page. */
    payOnce(sessionId: string) {
      const session = s.sessions.get(sessionId)!;
      return Object.assign(session, { status: "complete", payment_status: "paid", payment_intent: `pi_${randomUUID().replaceAll("-", "")}` });
    },
    /** A notice, signed. */
    sign(event: Json, secret: string, t = now()) {
      const raw = JSON.stringify(event);
      return { raw, signature: `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex")}` };
    },
  };
}
