// The games. A player is one for all of them; what they have of each game's AI, their subscriptions and the settings are of
// each game. A game is described here, and both its API and its pages in the panel come from the description: a new game is
// one more entry, and its GAME_KEY_<ID> in .env. The words are in Catalan: only the owner reads them.

/** Something a player has so much of, and the game spends. */
export interface Kind {
  id: string;
  label: string;
  /** A subscriber is given it each month, or each day. */
  subscriberPer: "month" | "day";
  /**
   * It is spent as what the AI cost, with decimals (task 991): the game says dollars, and each is so many of it (the setting
   * named here). Kept in thousandths.
   */
  perUsd?: string;
}

/** What a kind is kept in: thousandths, of one that has decimals. */
export const unitOf = (k: Kind | undefined) => (k?.perUsd ? 1000 : 1);

/** Where an amount comes from: the demo without an email, what an email adds, and a subscription. */
export const PLANS = ["demo", "email", "subscriber"] as const;
export type Plan = (typeof PLANS)[number];

/** Something a player can have so much of at once, and nothing spends: how many cities, how big... */
export interface Limit {
  id: string;
  label: string;
  unit?: string;
  hint?: string;
  options?: string[];
  max: number;
}

/** A number the owner can change (a switch is 0 or 1): for everyone, and, if it makes sense, for one player. */
export interface Setting {
  key: string;
  label: string;
  hint?: string;
  unit?: string;
  type?: "switch";
  /** What the numbers mean, from 0: it is chosen from a list. */
  options?: string[];
  /** When it is not set (null: none, no limit; or whatever the game has of its own). */
  builtIn: number | null;
  max: number;
  integer: boolean;
  perPlayer: boolean;
}

/** Something one can buy once (task 991): so much of a kind, that never ends. Its price is Stripe's: STRIPE_PACK_<GAME>_<ID>. */
export interface Pack {
  id: string;
  kind: string;
  /** How much it gives when not set (the setting "pack.<id>"). */
  builtIn: number;
}

export interface Game {
  /** The folder it is published in (malaherbasoft.cat/<id>/), and what its events say they are of. */
  id: string;
  name: string;
  /** Its colour on the studio's site: the panel takes it on the game's pages. */
  color: string;
  /** It has players with an account (a server of its own that asks the panel); without, only what is counted of everyone. */
  accounts: boolean;
  /** With no server of its own, its saved games can be kept here, with an email (saves.ts). */
  saves?: boolean;
  /** How far the players get: the acts of an adventure (`acte2`...), or the missions done. */
  progress: "acts" | "missions" | null;
  /** Its missions are rooms, one after the other: the panel says so, in their order, phase 1 is asking for a hint and phase 2 spending a joker (the game shows the solution). */
  rooms?: boolean;
  /** Its missions are parts of one story, in order: each one's name and what it is to have reached each of its phases, from 1. */
  parts?: { id: string; name: string; phases: string[] }[];
  kinds: Kind[];
  /** What can be bought once, besides the subscription. */
  packs?: Pack[];
  /** What each plan lets a player have ("limit.demo.cities"...): the game's server sees to it. */
  limits: Limit[];
  settings: Setting[];
}

const PLAN_LABEL: Record<Plan, string> = { demo: "Demo sense correu", email: "Afegit en donar el correu", subscriber: "Subscriptor" };

/** The setting every game has: whether what players have is counted, or everything is free. */
export const COUNTED: Setting = { key: "counted", label: "Es compta el saldo", hint: "Si no es compta, tothom hi té la IA lliure.", type: "switch", builtIn: 1, max: 1, integer: true, perPlayer: false };

/** How many demos with an email a domain of one's own is given. */
export const DEMOS_A_DOMAIN: Setting = { key: "demosPerDomain", label: "Demos amb correu per domini, cada 30 dies", hint: "Els grans serveis de correu (Gmail, Outlook...) no es compten.", builtIn: 10, max: 1_000_000, integer: true, perPlayer: false };

/** How much of the demo without an email a whole network may spend a day ("network.orders"): clearing the browser gives no more. */
export function networkSetting(kind: Kind, builtIn: number): Setting {
  return { key: `network.${kind.id}`, label: `${kind.label} sense correu, per xarxa i dia`, hint: "La demo de tothom qui juga des de la mateixa connexió. Amb correu no es compta.", builtIn, max: 1_000_000, integer: !kind.perUsd, perPlayer: false };
}

/** The amounts of each kind in each plan ("demo.orders"...), as settings. */
export function amountSettings(kinds: Kind[], builtIn: Record<Plan, Record<string, number>>): Setting[] {
  return PLANS.flatMap((plan) => kinds.map((k) => ({ key: `${plan}.${k.id}`, label: `${PLAN_LABEL[plan]}: ${k.label}`, builtIn: builtIn[plan][k.id] ?? 0, max: 1_000_000, integer: !k.perUsd, perPlayer: true })));
}

const STATE_LABEL: Record<Plan, string> = { demo: "Sense correu", email: "Amb correu", subscriber: "Subscriptor" };

/** What each pack gives, as settings. */
export const packSettings = (packs: Pack[], kinds: Kind[]): Setting[] =>
  packs.map((p) => ({ key: `pack.${p.id}`, label: `Paquet ${p.id}: ${kinds.find((k) => k.id === p.kind)?.label.toLowerCase() ?? p.kind}`, hint: `El preu és el de Stripe (STRIPE_PACK_…_${p.id.toUpperCase()}).`, builtIn: p.builtIn, max: 1_000_000, integer: false, perPlayer: false }));

/** The limits of each plan, as settings; null: none. */
export function limitSettings(limits: Limit[], builtIn: Record<Plan, Record<string, number | null>>): Setting[] {
  return PLANS.flatMap((plan) => limits.map((l) => ({ key: `limit.${plan}.${l.id}`, label: `${STATE_LABEL[plan]}: ${l.label}`, ...(l.hint ? { hint: l.hint } : {}), ...(l.unit ? { unit: l.unit } : {}), ...(l.options ? { options: l.options } : {}), builtIn: builtIn[plan][l.id] ?? null, max: l.max, integer: true, perPlayer: true })));
}

const VERBA_LIMITS: Limit[] = [
  { id: "cities", label: "Ciutats", max: 10_000 },
  { id: "side", label: "Costat del terreny", unit: "cel·les", max: 1000 },
  { id: "era", label: "Última era", options: ["Assentament", "Poble", "Vila", "Ciutat", "Metròpoli", "Ecòpoli", "Biòpoli", "Simbiòpoli", "Arcòpoli"], max: 8 },
];

// One kind for everything the AI does (task 991): orders, drawings, dictation, readings, each as much as it cost.
const VERBA_KINDS: Kind[] = [{ id: "inspirations", label: "Inspiracions", subscriberPer: "month", perUsd: "inspirationsPerUsd" }];
// 5 € and 10 €: with a third of what is left of them, once Stripe and VAT have had theirs, for the studio.
const VERBA_PACKS: Pack[] = [
  { id: "5", kind: "inspirations", builtIn: 260 },
  { id: "10", kind: "inspirations", builtIn: 540 },
];

/** A game with no accounts, of which only how much it is played is counted. */
const counted = (id: string, name: string, color: string, progress: Game["progress"]): Game => ({ id, name, color, accounts: false, progress, kinds: [], limits: [], settings: [] });

export const GAMES: Game[] = [
  {
    id: "verba",
    name: "VERBA",
    color: "#b79be8",
    accounts: true,
    progress: null,
    kinds: VERBA_KINDS,
    packs: VERBA_PACKS,
    limits: VERBA_LIMITS,
    settings: [
      ...amountSettings(VERBA_KINDS, { demo: { inspirations: 10 }, email: { inspirations: 30 }, subscriber: { inspirations: 430 } }),
      ...packSettings(VERBA_PACKS, VERBA_KINDS),
      { key: "inspirationsPerUsd", label: "Inspiracions per dòlar de IA", hint: "Quantes inspiracions gasta cada dòlar que ens costa la IA. 100: una inspiració són 0,01 $. El marge el donen les quantitats de cada pla.", builtIn: 100, max: 100_000, integer: false, perPlayer: false },
      ...limitSettings(VERBA_LIMITS, { demo: { cities: 1, side: 80, era: 3 }, email: { cities: 3, side: 150, era: 8 }, subscriber: { cities: 100, side: 240, era: 8 } }),
      { key: "forgetDays", label: "Dies que es guarda una ciutat sense correu", hint: "Des de l'últim dia que s'hi va jugar. Després s'esborra. Només en producció.", unit: "dies", builtIn: 60, max: 3650, integer: true, perPlayer: false },
      COUNTED,
      networkSetting(VERBA_KINDS[0], 25),
      DEMOS_A_DOMAIN,
      { key: "dailyUsd", label: "Sostre de despesa del dia", hint: "Quan s'hi arriba, l'Artífex descansa per als qui no són subscriptors. Buit: el del servidor del joc (10 $ en producció).", unit: "$", builtIn: null, max: 10_000, integer: false, perPlayer: false },
      { key: "dailyUsdTotal", label: "Sostre del dia, amb subscriptors", hint: "El màxim de tots. Buit: el mateix que l'altre (30 $ en producció, si cap dels dos no hi és).", unit: "$", builtIn: null, max: 10_000, integer: false, perPlayer: false },
      { key: "dictationPlayer", label: "Dictat per jugador i dia", hint: "Només als navegadors que no transcriuen ells mateixos (Firefox).", unit: "segons", builtIn: 900, max: 86_400, integer: true, perPlayer: true },
      { key: "dictationServer", label: "Dictat de tothom i dia", unit: "segons", builtIn: 7200, max: 10_000_000, integer: true, perPlayer: false },
    ],
  },
  // Vesper has no server: whoever wants it keeps their saved game here, straight from the browser (saves.ts).
  { ...counted("vesper", "Vesper", "#7ef0d0", "missions"), saves: true },
  // A puzzle a room. What is done and the phases are of a room ("1-02-el-moll"): 0, they go in; 1, they ask for a hint; 2, they spend a joker.
  { ...counted("cota-90", "Cota 90", "#e4cf9f", "missions"), rooms: true },
  // The one after it, in the same repo: the rooms are the files of its sections ("310-la-resclosa"), a puzzle each.
  { ...counted("orbital-aqua", "Orbital Aqua", "#f0a45c", "missions"), rooms: true },
  // A story in parts. The parts and their phases are the ones of lluna-grisa/src/gris/estadistiques.ts, in the same order.
  {
    ...counted("lluna-grisa", "Lluna Grisa", "#b7c0c6", "missions"),
    parts: [
      { id: "vall", name: "La vall", phases: ["ràdio tallada", "dins la casa", "té la vàlvula", "torna a la nau", "vàlvula muntada", "antena", "té la goma", "dipòsit tapat", "porta de la presa"] },
      { id: "presa", name: "Dins de la presa", phases: ["bombes", "gàbia", "comptadors", "menjador", "oficines", "caseta"] },
      { id: "cisterna", name: "La cisterna", phases: ["surt de la Cantimplora", "mànega feta", "revisió de Nimbus"] },
      { id: "negada", name: "La vall negada", phases: ["alba", "a la barca", "a la guarda"] },
      { id: "terminal", name: "La terminal", phases: ["taller", "ha escoltat", "revisió"] },
      { id: "hangar", name: "L'hangar", phases: ["buidat", "cursa feta"] },
      { id: "vol", name: "El vol", phases: [] },
      { id: "epileg", name: "La Cantimplora", phases: [] },
    ],
  },
  // The point-and-click adventures: anonymous, with no accounts.
  counted("suma-zero", "Suma Zero", "#5fd4c4", "acts"),
  counted("aigua-verne", "Aigua Verne", "#e8a94e", "acts"),
  counted("ultima-arrel", "L'Última Arrel", "#6fd39a", "acts"),
  counted("ni-un-ou", "Ni un ou", "#7aaee0", "acts"),
  counted("ferro-9", "Ferro-9", "#e0894a", "acts"),
  counted("conjura-avet", "La Conjura de l'Avet", "#e5645c", "acts"),
];
export const gameById = (id: string) => GAMES.find((g) => g.id === id);

const envOf = (what: string, g: Game) => process.env[`${what}_${g.id.toUpperCase().replaceAll("-", "_")}`]?.trim() ?? "";
/** The key its server has, and where it is; empty when not set. A game with no accounts has no server to have one. */
export const keyOf = (g: Game) => (g.accounts ? envOf("GAME_KEY", g) : "");
export const urlOf = (g: Game) => envOf("GAME_URL", g).replace(/\/+$/, "");
