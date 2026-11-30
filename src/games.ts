// The games. A player is one for all of them; what they have of each game's AI, their subscriptions and the settings are of
// each game. A game is described here, and both its API and its pages in the panel come from the description: a new game is
// one more entry, and its GAME_KEY_<ID> in .env. The words are in Catalan: only the owner reads them.

/** Something a player has so much of, and the game spends. */
export interface Kind {
  id: string;
  label: string;
  /** A subscriber is given it each month, or each day. */
  subscriberPer: "month" | "day";
}

/** Where an amount comes from: the demo without an email, what an email adds, and a subscription. */
export const PLANS = ["demo", "email", "subscriber"] as const;
export type Plan = (typeof PLANS)[number];

/** A number the owner can change (a switch is 0 or 1): for everyone, and, if it makes sense, for one player. */
export interface Setting {
  key: string;
  label: string;
  hint?: string;
  unit?: string;
  type?: "switch";
  /** When it is not set (null: none, no limit; or whatever the game has of its own). */
  builtIn: number | null;
  max: number;
  integer: boolean;
  perPlayer: boolean;
}

export interface Game {
  id: string;
  name: string;
  /** Its colour on the studio's site: the panel takes it on the game's pages. */
  color: string;
  kinds: Kind[];
  settings: Setting[];
}

const PLAN_LABEL: Record<Plan, string> = { demo: "Demo sense correu", email: "Afegit en donar el correu", subscriber: "Subscriptor" };

/** The setting every game has: whether what players have is counted, or everything is free. */
export const COUNTED: Setting = { key: "counted", label: "Es compta el saldo", hint: "Si no es compta, tothom hi té la IA lliure.", type: "switch", builtIn: 1, max: 1, integer: true, perPlayer: false };

/** How much of the demo without an email a whole network may spend a day ("network.orders"): clearing the browser gives no more. */
export function networkSetting(kind: Kind, builtIn: number): Setting {
  return { key: `network.${kind.id}`, label: `${kind.label} sense correu, per xarxa i dia`, hint: "La demo de tothom qui juga des de la mateixa connexió. Amb correu no es compta.", builtIn, max: 1_000_000, integer: true, perPlayer: false };
}

/** The amounts of each kind in each plan ("demo.orders"...), as settings. */
export function amountSettings(kinds: Kind[], builtIn: Record<Plan, Record<string, number>>): Setting[] {
  return PLANS.flatMap((plan) => kinds.map((k) => ({ key: `${plan}.${k.id}`, label: `${PLAN_LABEL[plan]}: ${k.label}`, builtIn: builtIn[plan][k.id] ?? 0, max: 1_000_000, integer: true, perPlayer: true })));
}

const VERBA_KINDS: Kind[] = [
  { id: "orders", label: "Ordres", subscriberPer: "month" },
  { id: "voice", label: "Lectures de veu", subscriberPer: "month" },
  { id: "drawings", label: "Dibuixos nous", subscriberPer: "day" },
];

export const GAMES: Game[] = [
  {
    id: "verba",
    name: "VERBA",
    color: "#b79be8",
    kinds: VERBA_KINDS,
    settings: [
      ...amountSettings(VERBA_KINDS, { demo: { orders: 10, voice: 0, drawings: 0 }, email: { orders: 30, voice: 20, drawings: 3 }, subscriber: { orders: 1500, voice: 600, drawings: 3 } }),
      COUNTED,
      networkSetting(VERBA_KINDS[0], 25),
      { key: "dailyUsd", label: "Sostre de despesa del dia", hint: "Quan s'hi arriba, l'Artífex descansa per als qui no són subscriptors.", unit: "$", builtIn: null, max: 10_000, integer: false, perPlayer: false },
      { key: "dailyUsdTotal", label: "Sostre del dia, amb subscriptors", hint: "El màxim de tots. Buit: el mateix que l'altre.", unit: "$", builtIn: null, max: 10_000, integer: false, perPlayer: false },
      { key: "dictationPlayer", label: "Dictat per jugador i dia", hint: "Només als navegadors que no transcriuen ells mateixos (Firefox).", unit: "segons", builtIn: 900, max: 86_400, integer: true, perPlayer: true },
      { key: "dictationServer", label: "Dictat de tothom i dia", unit: "segons", builtIn: 7200, max: 10_000_000, integer: true, perPlayer: false },
    ],
  },
];
export const gameById = (id: string) => GAMES.find((g) => g.id === id);

const envOf = (what: string, g: Game) => process.env[`${what}_${g.id.toUpperCase().replaceAll("-", "_")}`]?.trim() ?? "";
/** The key its server has, and where it is; empty when not set. */
export const keyOf = (g: Game) => envOf("GAME_KEY", g);
export const urlOf = (g: Game) => envOf("GAME_URL", g).replace(/\/+$/, "");
