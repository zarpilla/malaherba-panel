import { createHmac, timingSafeEqual } from "node:crypto";

// What is asked of Stripe, and how its notices are known to be its own. Nothing of a card ever comes here: the player pays
// on Stripe's own page.

const VERSION = "2026-11-18.endive";
const key = () => process.env.STRIPE_KEY?.trim() ?? "";
const secret = () => process.env.STRIPE_WEBHOOK_SECRET?.trim() ?? "";
const base = () => process.env.STRIPE_API?.trim() || "https://api.stripe.com"; // (another one, for the tests)

export const stripeOn = () => !!key();
/** Is the key one of Stripe's test mode? */
export const testMode = () => /^[rs]k_test_/.test(key());
/** Stripe sells in our name and sees to VAT, unless it is said not to. */
export const managed = () => process.env.STRIPE_MANAGED !== "0";

type Json = Record<string, any>;
export class StripeError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** A form as Stripe takes it: a[b][0]=c. What is undefined is left out. */
export function form(o: Json, prefix = ""): [string, string][] {
  return Object.entries(o).flatMap(([k, v]) => {
    const name = prefix ? `${prefix}[${k}]` : k;
    if (v === undefined || v === null) return [];
    return typeof v === "object" ? form(v as Json, name) : [[name, String(v)] as [string, string]];
  });
}

export async function stripe(method: "GET" | "POST" | "DELETE", path: string, body?: Json, idempotency?: string): Promise<Json> {
  const r = await fetch(`${base()}/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${key()}`, "Stripe-Version": VERSION, ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}), ...(idempotency ? { "Idempotency-Key": idempotency } : {}) },
    body: body ? new URLSearchParams(form(body)).toString() : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await r.json().catch(() => ({}))) as Json;
  if (!r.ok) throw new StripeError(r.status, `${method} ${path}: ${r.status} ${data.error?.code ?? ""} ${data.error?.message ?? ""}`.trim());
  return data;
}

/** The notice in a request, if Stripe signed it, not long ago; null otherwise. */
export function notice(raw: Buffer, signature: string | undefined, at = Date.now()): Json | null {
  if (!secret() || !signature) return null;
  const parts = signature.split(",").map((p) => p.trim().split("="));
  const t = parts.find(([k]) => k === "t")?.[1] ?? "";
  if (!/^\d{1,12}$/.test(t) || Math.abs(at / 1000 - Number(t)) > 300) return null;
  const right = createHmac("sha256", secret()).update(`${t}.`).update(raw).digest();
  const signed = parts.some(([k, v]) => k === "v1" && /^[0-9a-f]{64}$/.test(v ?? "") && timingSafeEqual(Buffer.from(v!, "hex"), right));
  if (!signed) return null;
  try {
    return JSON.parse(raw.toString("utf8")) as Json;
  } catch {
    return null;
  }
}
