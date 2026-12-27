// The owner's panel. In Catalan: only its owner reads it. It is drawn from the description of each game.
const main = document.querySelector("#main");
const PLANS = { demo: "Demo sense correu", email: "Afegit en donar el correu", subscriber: "Subscriptor" };
const STATUS = { active: "Activa", trialing: "De prova", past_due: "Pagament fallit", canceled: "Cancel·lada", unpaid: "Sense pagar", incomplete: "Sense acabar", incomplete_expired: "Caducada", paused: "Aturada" };
const STATES = { demo: "Sense correu", email: "Amb correu", subscriber: "Subscriptor" };
/** The games: the pages of each are at #<game>/<page>. */
let games = [];
let game = null;
/** Which days the figures of how much is played are of: an id of PERIODS. */
let period = "30";
/** Each choice: how many days, how many days back they end (0 is today), and how the panel says it. */
const PERIODS = [
  ["avui", 1, 0, "Avui", "avui"],
  ["ahir", 1, 1, "Ahir", "ahir"],
  ["7", 7, 0, "Últims 7 dies", "els últims 7 dies"],
  ["30", 30, 0, "Últims 30 dies", "els últims 30 dies"],
  ["90", 90, 0, "Últims 90 dies", "els últims 90 dies"],
  ["365", 365, 0, "Últim any", "l'últim any"],
].map(([id, days, ago, label, said]) => ({ id, days, ago, label, said }));
const chosen = () => PERIODS.find((p) => p.id === period);
const periodQuery = () => `days=${chosen().days}&ago=${chosen().ago}`;
const el = (tag, props = {}, ...kids) => {
  const { class: cls, ...rest } = props;
  const e = Object.assign(document.createElement(tag), rest);
  if (cls) e.className = cls;
  e.append(...kids.flat(2).filter((k) => k != null && k !== false && k !== 0));
  return e;
};
const num = (n, d = 0) => new Intl.NumberFormat("ca", { maximumFractionDigits: d }).format(n);
const money = (cents, currency) => new Intl.NumberFormat("ca", { style: "currency", currency }).format(cents / 100);
const usd = (n) => `${new Intl.NumberFormat("ca", { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(n)} $`;
/** Days as 08/12/2026, always with two figures. */
const DAY = { day: "2-digit", month: "2-digit", year: "numeric" };
const date = (s) => (s ? new Date(s).toLocaleDateString("ca", DAY) : "—");
const when = (s) => new Date(s).toLocaleString("ca", { ...DAY, hour: "2-digit", minute: "2-digit" });
let toastTimer;
function toast(text) {
  const t = document.querySelector("#toast");
  t.textContent = text;
  t.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("on"), 2500);
}

async function call(route, body) {
  const r = await fetch(`/api${route}`, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (r.status === 401) {
    login();
    throw new Error("login");
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error ?? `error ${r.status}`);
  return data;
}
const api = (route, body) => call(`/admin${route}`, body);

/** Does something and shows why when it cannot be done. */
const doing = (f) => async (e) => {
  const b = e?.currentTarget;
  if (b) b.disabled = true;
  try {
    await f(e);
  } catch (err) {
    if (err.message !== "login") toast(`No s'ha pogut fer: ${err.message}`);
  } finally {
    if (b) b.disabled = false;
  }
};

function login(error = "") {
  document.querySelector("#nav").hidden = true;
  document.documentElement.style.removeProperty("--accent");
  games = [];
  const input = el("input", { type: "password", id: "password", autocomplete: "current-password", size: 40 });
  const form = el("form", { class: "row" }, el("label", {}, "Contrasenya ", input), el("button", {}, "Entra"));
  const say = el("p", { class: "hint", role: "status" }, error);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const r = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: input.value }) }).catch(() => null);
    if (r?.ok) return void route();
    say.textContent = !r ? "El panell no respon." : r.status === 429 ? "Massa intents. Torna-ho a provar d'aquí a un quart d'hora." : "La contrasenya no és correcta.";
  });
  main.replaceChildren(el("h2", {}, "Entra"), form, say);
  input.focus();
}

const card = (value, label) => el("div", { class: "card" }, el("b", {}, value), el("span", {}, label));
const table = (heads, rows) => el("div", { class: "wide" }, el("table", {}, el("thead", {}, el("tr", {}, heads.map((h) => el("th", { class: h.num ? "num" : "", scope: "col" }, h.num ?? h)))), el("tbody", {}, rows)));

const link = (g, page, label) => el("a", { href: `#${g.id}/${page}` }, label);
const dash = (x) => x ?? "—";

/** Bars, one an item: `value` of each, and what its title says. With `parts` (each item's [class, value]), a bar is stacked. */
function bars(items, value, title, parts = null) {
  const max = Math.max(...items.map(value), 0.01);
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  for (const [k, v] of Object.entries({ viewBox: `0 0 ${Math.max(items.length, 10) * 20} 100`, preserveAspectRatio: "none", role: "img" })) svg.setAttribute(k, v);
  items.forEach((d, i) => {
    const g = document.createElementNS(NS, "g");
    const t = document.createElementNS(NS, "title");
    t.textContent = title(d);
    g.append(t);
    let y = 100;
    for (const [cls, n] of parts ? parts(d) : [["", value(d)]]) {
      if (!n) continue;
      const h = Math.max(1, (n / max) * 100);
      const r = document.createElementNS(NS, "rect");
      for (const [k, v] of Object.entries({ x: i * 20 + 2, y: y - h, width: 16, height: h })) r.setAttribute(k, v);
      if (cls) r.setAttribute("class", cls);
      g.append(r);
      y -= h;
    }
    svg.append(g);
  });
  return el("div", { class: "bars" }, svg);
}

/** Which days: today, yesterday, the last 7... */
function daysPicker() {
  const select = el("select", { id: "days", ariaLabel: "Dies" }, PERIODS.map((p) => el("option", { value: p.id, selected: p.id === period }, p.label)));
  select.addEventListener("change", () => ((period = select.value), void route()));
  return el("div", { class: "row" }, select);
}

/** Where a game is played from, as the panel says it: in this order. '' is what was counted before 2026-12-09. */
const ORIGINS = { web: "Web", itch: "itch.io", escriptori: "Escriptori", local: "Localhost", altres: "Altres", "": "Sense origen" };
const originClass = (o) => `o-${o || "cap"}`;
const originTag = (o) => el("span", { class: "legend" }, el("span", {}, el("i", { class: originClass(o) }), ORIGINS[o] ?? o));

const minutes = (n) => (n >= 120 ? `${num(n / 60, 1)} h` : `${num(n)} min`);

/** Where players give up in each mission (Vesper): how many start it, reach each of its phases, and finish it. */
function funnel(p) {
  const list = Object.entries(p.phases ?? {}).sort(([, a], [, b]) => (b[0] ?? 0) - (a[0] ?? 0));
  if (!list.length) return [];
  return [
    el("h3", {}, "On plega la gent: les fases de cada missió"),
    table(["", { num: "La comencen" }, "Arriben a cada fase", { num: "L'acaben" }], list.map(([m, ph]) => {
      const start = ph[0] ?? 0;
      const steps = Object.keys(ph).map(Number).filter((k) => k > 0).sort((a, b) => a - b)
        .map((k) => `${k + 1}: ${num(ph[k])}${start ? ` (${num((ph[k] / start) * 100)} %)` : ""}`).join(" · ");
      return el("tr", {}, el("td", {}, m), el("td", { class: "num" }, num(start)), el("td", {}, steps || "—"), el("td", { class: "num" }, num(p.missions[m] ?? 0)));
    })),
    el("p", { class: "hint" }, "La fase 1 és començar la missió. Cada fase compta una vegada per pàgina: tornar-la a provar no suma. «L'acaben» és la primera vegada que es fa."),
  ];
}

/** How far players get in a story in parts (Lluna Grisa), in its order: how many start each part, reach each of its stretches, and finish it. */
function partsOf(parts, p) {
  if (!Object.keys(p.phases ?? {}).length && !Object.keys(p.missions).length) return [];
  const of = (n, all) => `${num(n)}${all ? ` (${num((n / all) * 100)} %)` : ""}`;
  return [
    el("h3", {}, "Fins on arriben: part per part"),
    table(["", { num: "La comencen" }, "Hi arriben", { num: "L'acaben" }], parts.map(({ id, name, phases }) => {
      const ph = p.phases?.[id] ?? {}, start = ph[0] ?? 0;
      return el("tr", {}, el("td", {}, name), el("td", { class: "num" }, num(start)), el("td", {}, phases.map((said, i) => `${said}: ${of(ph[i + 1] ?? 0, start)}`).join(" · ") || "—"), el("td", { class: "num" }, of(p.missions[id] ?? 0, start)));
    })),
    el("p", { class: "hint" }, "Els percentatges són dels qui comencen cada part. Cada tram compta una vegada per partida; qui torna a una partida guardada i el refà, hi torna a comptar. La presa es juga entremig de la vall."),
  ];
}

/** Where players get stuck (Cota 90, Orbital Aqua), room by room: how many go in, ask for a hint, spend a joker to be shown the solution, and get out by themselves. */
function roomsOf(p) {
  const ids = [...new Set([...Object.keys(p.phases ?? {}), ...Object.keys(p.missions)])].sort((a, b) => a.localeCompare(b, "ca", { numeric: true }));
  if (!ids.length) return [];
  const of = (n, all) => `${num(n)}${all ? ` (${num((n / all) * 100)} %)` : ""}`;
  return [
    el("h3", {}, "On s'encalla la gent: sala per sala"),
    table(["", { num: "Hi entren" }, { num: "Demanen una pista" }, { num: "Gasten un comodí" }, { num: "Se'n surten" }], ids.map((id) => {
      const into = p.phases?.[id]?.[0] ?? 0;
      return el("tr", {}, el("td", {}, id), el("td", { class: "num" }, num(into)), el("td", { class: "num" }, of(p.phases?.[id]?.[1] ?? 0, into)), el("td", { class: "num" }, of(p.phases?.[id]?.[2] ?? 0, into)), el("td", { class: "num" }, of(p.missions[id] ?? 0, into)));
    })),
    el("p", { class: "hint" }, "Només compten les sales que encara no s'han fet. Entrar-hi i demanar una pista compten una vegada per pàgina: qui hi torna un altre dia, hi torna a entrar. Amb un comodí, el joc ensenya la solució: la sala només compta a «Se'n surten» si després la fan des del principi."),
  ];
}

/** What players think of each mission (Vesper): how many rated it, the average and how many gave each number of stars. */
function ratings(p) {
  const list = Object.entries(p.ratings ?? {})
    .map(([m, st]) => {
      const n = Object.values(st).reduce((a, b) => a + b, 0);
      const sum = Object.entries(st).reduce((a, [k, v]) => a + Number(k) * v, 0);
      return { m, st, n, avg: n ? sum / n : 0 };
    })
    .filter((x) => x.n)
    .sort((a, b) => b.avg - a.avg || b.n - a.n);
  if (!list.length) return [];
  return [
    el("h3", {}, "Què en pensen: les estrelles de cada missió"),
    table(["", { num: "Valoracions" }, { num: "Mitjana" }, "De 1 a 5 ★"], list.map(({ m, st, n, avg }) =>
      el("tr", {}, el("td", {}, m), el("td", { class: "num" }, num(n)), el("td", { class: "num" }, `${num(avg, 1)} ★`), el("td", {}, [1, 2, 3, 4, 5].map((k) => `${k}★ ${num(st[k] ?? 0)}`).join(" · "))))),
    el("p", { class: "hint" }, "Les dona qui ha fet la missió, al Diari. Si algú la canvia, compta la nova; cada jugador, una vegada. Del període triat: les que es van donar aquests dies."),
  ];
}

/** How much a game is played: sessions, time, each day, and how far they get. */
function playedOf(g, p) {
  if (!p || !p.sessions && !p.minutes) return [el("p", { class: "hint" }, `No s'hi ha jugat ${chosen().said} (o el joc encara no ho envia).`)];
  // Every day of the range, also those with nothing.
  const all = [];
  const by = new Map(p.daily.map((d) => [d.day, d]));
  const { days, ago } = chosen();
  for (let i = ago + days - 1; i >= ago; i--) {
    const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    all.push(by.get(day) ?? { day, sessions: 0, minutes: 0, origins: {} });
  }
  // The origins it has, in their order.
  const origins = Object.keys(ORIGINS).filter((o) => p.origins?.[o]);
  const ofDay = (d) => origins.filter((o) => d.origins?.[o]).map((o) => `${ORIGINS[o]} ${num(d.origins[o])}`).join(", ");
  const reached = (label, counts, sort) => {
    const list = Object.entries(counts).sort(sort);
    return list.length ? [el("h3", {}, label), table(["", { num: "Hi arriben" }, { num: "De les noves" }], list.map(([k, n]) => el("tr", {}, el("td", {}, k), el("td", { class: "num" }, num(n)), el("td", { class: "num" }, p.news ? `${num((n / p.news) * 100)} %` : "—"))))] : [];
  };
  return [
    el("div", { class: "cards" },
      card(num(p.sessions), "sessions"), card(num(p.news), "partides noves"), card(num(p.carriedOn), "continuades"),
      card(minutes(p.minutes), "jugat en total"), card(p.perSession == null ? "—" : minutes(p.perSession), "per sessió"),
      g.accounts && card(num(p.players), "jugadors amb compte")),
    bars(all, (d) => d.sessions, (d) => `${date(d.day)}: ${num(d.sessions)} sessions, ${minutes(d.minutes)}${d.sessions ? ` (${ofDay(d)})` : ""}`, (d) => origins.map((o) => [originClass(o), d.origins?.[o] ?? 0])),
    origins.length && el("p", { class: "legend" }, origins.map((o) => el("span", {}, el("i", { class: originClass(o) }), ORIGINS[o]))),
    el("p", { class: "hint" }, "Sessions de cada dia. Una sessió és una partida nova o una de desada que es continua; el temps només compta amb la pestanya a la vista i algú que hi juga. No compten els navegadors que demanen no ser seguits."),
    origins.length && el("h3", {}, "D'on es juga"),
    origins.length && table(["", { num: "Sessions" }, { num: "Per sessió" }, { num: "En total" }], origins.map((o) => {
      const x = p.origins[o];
      return el("tr", {}, el("td", {}, el("span", { class: "legend" }, el("span", {}, el("i", { class: originClass(o) }), ORIGINS[o]))), el("td", { class: "num" }, num(x.sessions)), el("td", { class: "num" }, x.sessions ? minutes(Math.round((x.minutes / x.sessions) * 10) / 10) : "—"), el("td", { class: "num" }, minutes(x.minutes)));
    })),
    p.origins?.[""] && el("p", { class: "hint" }, "Sense origen: el que es va comptar abans del 9 de desembre de 2026. Des de llavors, el que arriba sense dir d'on ve són els jocs pujats a itch.io abans d'aquell dia."),
    ...reached("Fins on arriben: actes", Object.fromEntries(Object.entries(p.acts).map(([k, n]) => [`Acte ${k}`, n])), ([a], [b]) => a.localeCompare(b, "ca", { numeric: true })),
    ...(g.rooms ? roomsOf(p) : g.parts ? partsOf(g.parts, p) : [...reached("Missions fetes", p.missions, ([, a], [, b]) => b - a), ...funnel(p)]),
    ...ratings(p),
    ...reached("Finals", p.endings, ([, a], [, b]) => b - a),
  ];
}

/** The studio's site: '' is a browser that asks not to be tracked. */
const FROM = { directe: "Directe (o no ho diu)", cercador: "Cercadors", xarxes: "Xarxes socials", itch: "itch.io", altres: "Altres webs", "": "Demanen no ser seguits" };
function visitsOf(w) {
  if (!w?.pages) return [el("p", { class: "hint" }, `No hi ha visites ${chosen().said}.`)];
  const by = new Map(w.daily.map((d) => [d.day, d]));
  const { days, ago } = chosen();
  const all = Array.from({ length: days }, (_, i) => {
    const day = new Date(Date.now() - (ago + days - 1 - i) * 86_400_000).toISOString().slice(0, 10);
    return by.get(day) ?? { day, sessions: 0, pages: 0 };
  });
  return [
    el("div", { class: "cards" }, card(num(w.sessions), `sessions, ${chosen().said}`), card(num(w.pages), "pàgines vistes"), card(num(w.clicks.cafe ?? 0), "clics al cafè")),
    bars(all, (d) => d.sessions, (d) => `${date(d.day)}: ${num(d.sessions)} sessions, ${num(d.pages)} pàgines`),
    table(["Pàgina", { num: "Vistes" }, { num: "Hi entren" }], Object.entries(w.byPage).filter(([p]) => p).sort(([, a], [, b]) => b.views - a.views).map(([p, x]) => el("tr", {}, el("td", {}, p), el("td", { class: "num" }, num(x.views)), el("td", { class: "num" }, num(x.entries))))),
    table(["D'on venen", { num: "Sessions" }], Object.entries(w.from).sort(([, a], [, b]) => b - a).map(([o, n]) => el("tr", {}, el("td", {}, FROM[o] ?? o), el("td", { class: "num" }, num(n))))),
    el("p", { class: "hint" }, "Una sessió és una entrada a la web des de fora; no són persones: qui torna compta una altra vegada. Dels navegadors que demanen no ser seguits només se'n compta l'entrada. Jugar no hi compta: és a «Jocs»."),
  ];
}

/** All the games, and the accounts. */
async function home() {
  const o = await api(`/overview?${periodQuery()}`);
  games = o.games;
  reportsNew = o.reports?.new ?? 0;
  nav();
  const all = games.reduce((t, g) => ({ sessions: t.sessions + (g.played?.sessions ?? 0), minutes: t.minutes + (g.played?.minutes ?? 0) }), { sessions: 0, minutes: 0 });
  main.replaceChildren(
    reportsNew > 0 && el("div", { class: "note" }, el("a", { href: "#safata" }, reportsNew === 1 ? "Hi ha 1 informe nou a la safata." : `Hi ha ${reportsNew} informes nous a la safata.`)),
    el("h2", {}, "Jocs"),
    daysPicker(),
    el("div", { class: "cards" }, card(num(all.sessions), `sessions, ${chosen().said}`), card(minutes(all.minutes), "jugat en total"), card(all.sessions ? minutes(Math.round((all.minutes / all.sessions) * 10) / 10) : "—", "per sessió")),
    table(["Joc", { num: "Sessions" }, { num: "Per sessió" }, { num: "En total" }, { num: "Jugadors" }, { num: "Subscriptors" }, { num: "Despesa" }, ""], games.map((g) => el("tr", {},
      el("td", {}, link(g, "resum", g.name), " ", g.accounts && !g.key && el("span", { class: "tag" }, "sense clau"), g.accounts && !g.counted && el("span", { class: "tag" }, "saldo no comptat")),
      el("td", { class: "num" }, num(g.played?.sessions ?? 0)), el("td", { class: "num" }, g.played?.perSession == null ? "—" : minutes(g.played.perSession)), el("td", { class: "num" }, minutes(g.played?.minutes ?? 0)),
      el("td", { class: "num" }, g.inRange ? num(g.inRange.players) : "—"), el("td", { class: "num" }, g.inRange ? num(g.inRange.subscribers) : "—"), el("td", { class: "num" }, g.inRange ? usd(g.inRange.spent) : "—"),
      el("td", {}, g.accounts ? [link(g, "jugadors", "Jugadors"), " · ", link(g, "settings", "Settings")] : el("span", { class: "hint" }, "sense comptes"))))),
    el("p", { class: "hint" }, `Jugadors: els comptes que hi han entrat o jugat ${chosen().said}. Subscriptors: els que ho han estat algun d'aquests dies. Les aventures i Vesper no tenen comptes: només se'n compta com s'hi juga, de tothom alhora, sense saber qui.`),
    el("h2", {}, "La web"),
    ...visitsOf(o.web),
    el("h2", {}, "Comptes"),
    !o.smtp && el("div", { class: "note" }, o.mail ? "Sense SMTP_URL: els codis de correu surten a la consola del panell." : "No s'envien correus: falten SMTP_URL i MAIL_FROM al .env del panell."),
    el("div", { class: "cards" }, card(num(o.players), "jugadors"), card(num(o.anonymous), "sense nom propi"), card(num(o.emails), "amb correu"), card(num(o.activeToday), "han jugat avui")),
  );
}

async function overview() {
  const o = await api(`/games/${game.id}?${periodQuery()}`);
  const played = [el("h2", {}, "Com s'hi juga"), daysPicker(), ...playedOf(o, o.played)];
  if (!o.accounts) return main.replaceChildren(el("h2", {}, game.name), el("p", { class: "hint" }, "Sense comptes: només es compta, de tothom alhora, quant s'hi juga i fins on arriben."), ...played.slice(1));
  const spend = [...o.spend].reverse();
  main.replaceChildren(
    el("h2", {}, game.name),
    !o.key && el("div", { class: "note" }, `Falta la clau del joc (GAME_KEY_${game.id.toUpperCase().replaceAll("-", "_")} al .env del panell): el seu servidor no es pot connectar.`),
    !o.counted && el("div", { class: "note" }, "El saldo no es compta: tothom hi té la IA lliure. Es canvia a Settings."),
    el("div", { class: "cards" }, card(num(o.players), "jugadors"), card(num(o.subscribers), "subscriptors"), (o.stats ?? []).map((s) => card(num(s.value), s.label))),
    !o.stats && el("p", { class: "hint" }, "El servidor del joc no respon: no se'n veuen les xifres pròpies."),
    ...played,
    el("h2", {}, "Ingressos"),
    o.income.sells && !o.income.webhook && el("div", { class: "note" }, "Falta STRIPE_WEBHOOK_SECRET al .env del panell: els avisos de Stripe no s'accepten."),
    o.income.sells && o.income.test && el("div", { class: "note" }, "Stripe és en mode de prova: ningú no paga de debò."),
    o.income.sells
      ? el("div", { class: "cards" }, card(o.income.charged ? money(o.income.charged.amount, o.income.charged.currency) : "?", "preu al mes"), card(num(o.income.paying.reduce((s, x) => s + x.n, 0)), "paguen"), o.income.paying.map((x) => card(money(x.amount, x.currency), "al mes, IVA i comissions inclosos")), card(num(o.income.paying.reduce((s, x) => s + x.leaving, 0)), "han cancel·lat"), card(num(o.income.paying.reduce((s, x) => s + x.late, 0)), "amb un pagament fallit"))
      : el("p", { class: "hint" }, "No es ven: falten STRIPE_KEY i el preu del joc al .env del panell."),
    el("h2", {}, "Despesa"),
    el("div", { class: "cards" }, card(usd(o.spentToday), "avui"), card(o.ceiling == null ? "cap" : usd(o.ceiling), "sostre del dia"), card(usd(spend.reduce((s, d) => s + d.usd, 0)), `últims ${spend.length} dies amb despesa`)),
    spend.length && bars(spend, (d) => d.usd, (d) => `${date(d.day)}: ${usd(d.usd)}`),
    el("h2", {}, "Últims canvis"),
    o.log.length ? table(["Quan", "Què"], o.log.map((l) => el("tr", {}, el("td", {}, when(l.at)), el("td", {}, l.what)))) : el("p", { class: "hint" }, "Encara no s'ha canviat res des del panell."),
  );
}

/** Settings to be changed: the amounts in a grid, the rest in a list; those of its own marked; empty goes back to the grey number. */
function settingsForm(g, send, hint) {
  const inputs = [];
  const set = (t) => (t.classList.add("settings"), t);
  const field = (s) => {
    const own = s.key in g.own;
    if (s.type === "switch") {
      const input = el("select", { id: `set-${s.key}`, class: own ? "own" : "", ariaLabel: s.label }, [["", `${s.fallback ? "sí" : "no"} (defecte)`], ["1", "sí"], ["0", "no"]].map(([value, label]) => el("option", { value, selected: value === (own ? String(g.own[s.key]) : "") }, label)));
      inputs.push({ key: s.key, input, was: input.value });
      return input;
    }
    if (s.options) {
      const input = el("select", { id: `set-${s.key}`, class: own ? "own" : "", ariaLabel: s.label }, [["", `${s.fallback == null ? "cap" : s.options[s.fallback]} (def.)`], ...s.options.map((o, i) => [String(i), o])].map(([value, label]) => el("option", { value, selected: value === (own ? String(g.own[s.key]) : "") }, label)));
      inputs.push({ key: s.key, input, was: input.value });
      return input;
    }
    const input = el("input", { type: "number", id: `set-${s.key}`, min: 0, max: s.max, step: s.integer ? 1 : "any", value: own ? g.own[s.key] : "", placeholder: s.fallback == null ? "cap" : String(s.fallback), class: own ? "own" : "", ariaLabel: s.label });
    inputs.push({ key: s.key, input, was: input.value });
    return input;
  };
  // Always with the place of its unit, so that they all line up.
  const withUnit = (input, unit = "") => el("span", { class: "field" }, input, el("small", { class: "hint" }, unit));
  const by = new Map(g.settings.map((s) => [s.key, s]));
  const amounts = g.plans.filter((p) => g.kinds.some((k) => by.has(`${p}.${k.id}`)));
  const grid = amounts.length && set(table(["Quantitats", ...g.kinds.map((k) => ({ num: k.label }))], amounts.map((p) => el("tr", {}, el("th", { scope: "row" }, PLANS[p]), g.kinds.map((k) => {
    const s = by.get(`${p}.${k.id}`);
    return el("td", { class: "num" }, s && withUnit(field(s), p !== "subscriber" ? "" : k.subscriberPer === "day" ? "/dia" : "/mes"));
  })))));
  const inGrid = new Set(amounts.flatMap((p) => g.kinds.map((k) => `${p}.${k.id}`)));
  // What each plan lets a player have.
  const limits = (g.limits ?? []).filter((l) => by.has(`limit.demo.${l.id}`));
  const caps = limits.length && set(table(["Límits", ...limits.map((l) => ({ num: l.label }))], g.plans.map((p) => el("tr", {}, el("th", { scope: "row" }, STATES[p]), limits.map((l) => {
    inGrid.add(`limit.${p}.${l.id}`);
    return el("td", { class: "num" }, withUnit(field(by.get(`limit.${p}.${l.id}`)), l.unit));
  })))));
  const rest = g.settings.filter((s) => !inGrid.has(s.key));
  const list = rest.length && set(table(["Setting", { num: "Valor" }], rest.map((s) => el("tr", {}, el("td", {}, el("label", { htmlFor: `set-${s.key}` }, s.label), s.hint && el("div", { class: "hint" }, s.hint)), el("td", { class: "num" }, withUnit(field(s), s.unit))))));
  const save = el("button", {}, "Desa");
  save.addEventListener("click", doing(async () => {
    const body = {};
    for (const i of inputs) {
      if (!i.input.checkValidity()) throw new Error("hi ha un número que no val");
      if (i.input.value !== i.was) body[i.key] = i.input.value === "" ? null : Number(i.input.value);
    }
    if (!Object.keys(body).length) return toast("No hi ha cap canvi.");
    await send(body);
    toast("Desat.");
    await route();
  }));
  return el("div", {}, grid, caps, list, el("p", { class: "hint" }, `${hint} Un camp buit agafa el número gris.`), el("div", { class: "row" }, save));
}

async function settings() {
  const d = await api(`/games/${game.id}`);
  main.replaceChildren(
    el("h2", {}, `Settings de ${d.name}`),
    el("p", {}, "Valen per a tots els jugadors que no en tinguin de propis."),
    settingsForm(d, (b) => api(`/games/${game.id}/settings`, b), "El canvi es nota en menys de mig minut, també per als qui ja juguen: si abaixes una quantitat, perden el que no hagin gastat."),
  );
}

let query = "";
async function players(page = 0) {
  const d = await api(`/games/${game.id}/players?q=${encodeURIComponent(query)}&page=${page}`);
  const q = el("input", { type: "search", id: "q", value: query, placeholder: "Nom o correu", ariaLabel: "Cerca" });
  const form = el("form", { class: "row" }, q, el("button", {}, "Cerca"), el("span", { class: "hint" }, `${num(d.total)} jugadors`));
  form.addEventListener("submit", doing(async (e) => {
    e.preventDefault();
    query = q.value.trim();
    await players();
  }));
  const rows = d.players.map((p) => {
    const tr = el("tr", { class: "go" },
      el("td", {}, link(game, `jugador/${p.id}`, p.name)),
      el("td", {}, p.email ?? "—"),
      el("td", {}, p.subscriber ? el("span", { class: "tag ok" }, "subscriptor") : el("span", { class: "tag" }, p.email ? "amb correu" : "sense correu")),
      el("td", {}, p.origins.length ? p.origins.map((o) => originTag(o.origin)) : "—"),
      el("td", { class: "num" }, usd(p.usd)), el("td", {}, date(p.createdAt)), el("td", {}, date(p.usedOn)));
    tr.addEventListener("click", () => (location.hash = `${game.id}/jugador/${p.id}`));
    return tr;
  });
  const go = (label, to, can) => {
    const b = el("button", { class: "soft", disabled: !can }, label);
    b.addEventListener("click", doing(() => players(to)));
    return b;
  };
  main.replaceChildren(
    el("h2", {}, "Jugadors"), el("p", { class: "hint" }, `Els comptes són de tots els jocs; el tipus, l'origen i el cost, de ${game.name}.`), form,
    rows.length ? table(["Nom", "Correu", "Tipus", "Origen", { num: "Cost" }, "Des de", "Últim dia"], rows) : el("p", { class: "hint" }, "Cap jugador."),
    d.total > d.pageSize && el("div", { class: "row" }, go("Anteriors", page - 1, page > 0), go("Següents", page + 1, (page + 1) * d.pageSize < d.total)),
  );
  q.focus();
}

const sourceName = (s) => (s === "demo" ? "demo" : s === "demo-email" ? "correu" : s.startsWith("extra:") ? "extra a mà" : s.startsWith("pack:") ? "paquet comprat" : s.includes(":month") ? "mes de subscripció" : "dia de subscripció");

async function player(id) {
  const at = `/games/${game.id}/players/${encodeURIComponent(id)}`;
  const p = await api(at);
  const kindName = Object.fromEntries(p.game.kinds.map((k) => [k.id, k.label]));
  const change = (route, body, done) => doing(async () => {
    await api(`${at}${route}`, typeof body === "function" ? body() : body);
    toast(done);
    await player(id);
  });
  const kind = el("select", { id: "kind", ariaLabel: "Què" }, p.game.kinds.map((k) => el("option", { value: k.id }, k.label)));
  const n = el("input", { type: "number", id: "n", min: 0.001, step: "any", max: 1000000, value: 10, ariaLabel: "Quant" });
  const give = el("button", {}, "Dona-li");
  give.addEventListener("click", change("/extra", () => ({ kind: kind.value, n: Number(n.value) }), "Donat."));
  const months = el("input", { type: "number", id: "months", min: 1, max: 120, value: 1, ariaLabel: "Mesos" });
  const entitle = el("button", {}, "Regala la subscripció");
  entitle.addEventListener("click", change("/entitle", () => ({ months: months.value === "" ? null : Number(months.value) }), "Regalada."));
  const now = new Date().toISOString();
  const live = (e) => e.starts <= now && (!e.ends || e.ends > now);
  main.replaceChildren(
    el("p", {}, link(game, "jugadors", "← Jugadors")),
    el("h2", {}, p.name),
    el("p", {}, el("span", { class: p.subscriber ? "tag ok" : "tag" }, p.subscriber ? "subscriptor" : p.email ? "amb correu" : "sense correu"), p.anonymous && el("span", { class: "tag" }, "sense nom propi"), p.news && el("span", { class: "tag" }, "vol novetats"), ` ${p.email ?? ""} · des del ${date(p.createdAt)}`),
    games.filter((g) => g.accounts).length > 1 && el("p", { class: "hint" }, "A altres jocs: ", games.filter((g) => g.accounts && g.id !== game.id).map((g) => [link(g, `jugador/${id}`, g.name), " "])),
    el("div", { class: "cards" }, p.game.kinds.map((k) => card(num(p.left[k.id], 2), `${k.label.toLowerCase()} que li queden`)), card(usd(p.usd), "ens ha costat"),
      card(num(p.played.sessions), "sessions"), card(minutes(p.played.minutes), `jugat${p.played.days ? `, ${num(p.played.days)} dies` : ""}`), card(date(p.played.last), "últim dia que hi ha jugat")),
    el("h3", {}, "D'on hi juga"),
    p.origins.length ? table(["", { num: "Sessions" }, "Últim dia"], p.origins.map((o) => el("tr", {}, el("td", {}, originTag(o.origin)), el("td", { class: "num" }, num(o.sessions)), el("td", {}, date(o.last)))))
      : el("p", { class: "hint" }, "No se sap: no hi ha jugat, el navegador demana que no se'l segueixi, o va ser abans que es guardés."),
    el("h3", {}, "Donar-li'n més"), el("div", { class: "row" }, n, kind, give),
    el("h3", {}, `Subscripció a ${game.name}`),
    p.entitlements.length ? table(["Origen", "Des de", "Fins a", ""], p.entitlements.map((e) => {
      const end = el("button", { class: "link" }, "Acaba-la ara");
      end.addEventListener("click", (ev) => confirm(`Vols acabar ara la subscripció de ${p.name}?`) && change(`/entitlements/${e.id}/end`, {}, "Acabada.")(ev));
      return el("tr", {}, el("td", {}, e.source === "gift" ? "regal" : e.source === "stripe" ? "pagada" : e.source), el("td", {}, date(e.starts)), el("td", {}, e.ends ? date(e.ends) : "sense final"), el("td", {}, live(e) && e.source === "gift" && end));
    })) : el("p", { class: "hint" }, "No n'ha tingut cap."),
    p.subscription && el("p", {}, `${STATUS[p.subscription.status] ?? p.subscription.status} · ${money(p.subscription.amount, p.subscription.currency)} · ${p.subscription.cancels ? `s'acaba el ${date(p.subscription.cancels)}` : `període fins al ${date(p.subscription.periodEnd)}`} · `, el("a", { href: `https://dashboard.stripe.com/${p.test ? "test/" : ""}subscriptions/${p.subscription.id}`, target: "_blank", rel: "noreferrer" }, "a Stripe")),
    ...(p.subscriber ? [] : [el("div", { class: "row" }, months, "mesos (buit: sense final)", entitle)]),
    el("h3", {}, "Settings d'aquest jugador"),
    settingsForm(p.game, (b) => api(`${at}/settings`, b), "Només els que vulguis diferents."),
    el("h3", {}, "Què se li ha donat"),
    table(["Què", "D'on", { num: "Donat" }, { num: "Gastat" }, "Fins a"], p.grants.filter((g) => g.amount || g.used).map((g) => el("tr", {}, el("td", {}, kindName[g.kind] ?? g.kind), el("td", {}, sourceName(g.source)), el("td", { class: "num" }, num(g.amount, 2)), el("td", { class: "num" }, num(g.used, 2)), el("td", {}, g.ends ? when(g.ends) : "—")))),
    ...(p.tables ?? []).flatMap((t) => [el("h3", {}, t.title), t.rows.length ? table(t.heads, t.rows.map((r) => el("tr", {}, r.map((c) => el("td", {}, c == null ? "—" : String(c)))))) : el("p", { class: "hint" }, "Cap.")]),
  );
}

// --- The inbox: what players report from inside the games (task 1053) ---------------------------------

const RSTATUS = { new: "Nou", task: "És una tasca", joined: "Ajuntat a una tasca", discarded: "Descartat", closed: "Tancat" };
const RFILTER = { new: "Nous", open: "Oberts", discarded: "Descartats", closed: "Tancats", all: "Tots" };
const KIND = { error: "error", millora: "millora", idea: "idea", contingut: "contingut" };
let reportFilter = "new";
let reportsNew = 0;
const gameName = (id) => games.find((g) => g.id === id)?.name ?? id;
const taskTag = (r) => r.task && el("span", { class: "tag ok" }, `tasca ${r.task}`);

async function inbox() {
  const o = await api(`/reports?status=${reportFilter}`);
  reportsNew = o.counts.new ?? 0;
  nav("safata");
  const select = el("select", { ariaLabel: "Quins" }, Object.entries(RFILTER).map(([k, label]) => el("option", { value: k, selected: k === reportFilter }, `${label}${k in o.counts ? ` (${o.counts[k]})` : ""}`)));
  select.addEventListener("change", () => ((reportFilter = select.value), void route()));
  main.replaceChildren(
    el("h2", {}, "Safata"),
    el("p", { class: "hint" }, "El que els jugadors envien des dels jocs (botó «Informa»). Una IA en fa el títol i l'esborrany; en fas una tasca, l'ajuntes a una que ja hi ha o el descartes. Qui deixa el correu rep un avís quan el tanques."),
    !o.ai.length && el("div", { class: "note" }, "Cap IA: falten ANTHROPIC_API_KEY i ZAI_API_KEY al .env del panell. Els informes es guarden tal com arriben."),
    !o.mail && el("div", { class: "note" }, "No s'envien correus (falten SMTP_URL i MAIL_FROM): tancar un informe amb correu fallarà."),
    el("div", { class: "row" }, select),
    o.reports.length
      ? table(["", "Quan", "Joc", "Què", "Tipus", "Estat"], o.reports.map((r) => {
          const tr = el("tr", { class: "go" },
            el("td", { class: "num" }, `#${r.id}`),
            el("td", {}, when(r.at)),
            el("td", {}, gameName(r.game)),
            el("td", {}, el("b", {}, r.title), r.summary && el("span", { class: "hint" }, r.summary)),
            el("td", {}, r.spam && el("span", { class: "tag" }, "brossa?"), r.kind && el("span", { class: "tag" }, KIND[r.kind] ?? r.kind), r.priority && el("span", { class: "tag" }, r.priority), r.duplicateOf && el("span", { class: "tag" }, `com #${r.duplicateOf}?`), r.shots > 0 && el("span", { class: "tag" }, "captura"), r.hasEmail && el("span", { class: "tag" }, "correu")),
            el("td", {}, RSTATUS[r.status], " ", taskTag(r)));
          tr.addEventListener("click", () => (location.hash = `safata/${r.id}`));
          return tr;
        }))
      : el("p", { class: "hint" }, "No n'hi ha cap."),
  );
}

async function report(id) {
  const r = await api(`/reports/${id}`);
  nav("safata");
  const act = (action, extra = {}) => doing(async () => {
    const out = await api(`/reports/${id}`, { action, ...extra });
    toast(out.deleted ? "Esborrat." : `Fet: ${RSTATUS[out.status] ?? out.status}.`);
    location.hash = out.deleted ? "safata" : location.hash;
    await route();
  });
  const taskInput = el("input", { type: "text", inputMode: "numeric", pattern: "\\d{1,6}", placeholder: "NNN", size: 6, ariaLabel: "Tasca", value: r.task ?? "" });
  const noteInput = el("input", { type: "text", size: 50, placeholder: "Què s'ha fet (va al correu, opcional)", ariaLabel: "Nota" });
  const open = ["new", "task", "joined"].includes(r.status);
  const ai = r.ai;
  const ctx = Object.entries(r.context ?? {});
  main.replaceChildren(
    el("p", {}, el("a", { href: "#safata" }, "‹ Safata")),
    el("h2", {}, `#${r.id} · `, r.title),
    el("p", {}, el("span", { class: "tag" }, gameName(r.game)), el("span", { class: "tag" }, RSTATUS[r.status]), taskTag(r), ai?.spam && el("span", { class: "tag" }, "sembla brossa"), ai && el("span", { class: "tag" }, KIND[ai.kind]), ai && el("span", { class: "tag" }, ai.priority), ai?.duplicateOf && el("a", { href: `#safata/${ai.duplicateOf}`, class: "tag" }, `sembla com #${ai.duplicateOf}`), " ", el("span", { class: "hint" }, `${when(r.at)} · idioma ${r.lang}${r.aiBy ? ` · classificat per ${r.aiBy}` : ""}`)),
    el("h3", {}, "El que va escriure"),
    el("blockquote", { class: "said" }, r.text),
    r.email ? el("p", { class: "hint" }, `Correu per avisar-lo: ${r.email} (s'esborra en tancar o descartar).`) : el("p", { class: "hint" }, "No va deixar correu."),
    r.shots > 0 && el("a", { href: `/api/admin/reports/${r.id}/shots/1`, target: "_blank", rel: "noopener" }, el("img", { class: "shot", src: `/api/admin/reports/${r.id}/shots/1`, alt: "Captura de la partida" })),
    ai && [
      el("h3", {}, "Esborrany de la IA"),
      el("p", {}, ai.description || ai.summary),
      ai.criteria.length && [el("p", { class: "hint" }, "Criteris d'acceptació"), el("ul", {}, ai.criteria.map((c) => el("li", {}, c)))],
      ai.questions.length && [el("p", { class: "hint" }, "Preguntes obertes"), el("ul", {}, ai.questions.map((c) => el("li", {}, c)))],
    ],
    el("h3", {}, "Context de la partida"),
    ctx.length ? table(["", "Valor"], ctx.map(([k, v]) => el("tr", {}, el("th", { scope: "row" }, k), el("td", {}, el("code", {}, typeof v === "string" ? v : JSON.stringify(v)))))) : el("p", { class: "hint" }, "Cap."),
    r.note && el("p", {}, el("span", { class: "hint" }, "Nota: "), r.note),
    el("h3", {}, "Què en fas"),
    open && el("p", { class: "hint" }, "Per fer-ne la tasca amb l'esborrany i la captura, des del repo: ", el("code", {}, `node .claude/skills/tasca/tasques.mjs importa ${r.id}`), " (o ", el("code", {}, `--a NNN`), " per ajuntar-lo a una tasca). També es pot marcar a mà:"),
    open && el("div", { class: "row" }, el("label", {}, "Tasca ", taskInput),
      Object.assign(el("button", {}, "És aquesta tasca"), { onclick: act("task", { get task() { return taskInput.value; } }) }),
      Object.assign(el("button", { class: "soft" }, "Ajunta-ho a aquesta tasca"), { onclick: act("join", { get task() { return taskInput.value; } }) })),
    open && el("div", { class: "row" }, noteInput,
      Object.assign(el("button", {}, r.email ? "Tanca i avisa" : "Tanca"), { onclick: act("close", { get note() { return noteInput.value; } }) }),
      Object.assign(el("button", { class: "soft" }, "Descarta"), { onclick: act("discard", { get note() { return noteInput.value; } }) })),
    el("div", { class: "row" },
      r.status === "discarded" && Object.assign(el("button", { class: "soft" }, "Torna'l a la safata"), { onclick: act("reopen") }),
      open && r.canSort && Object.assign(el("button", { class: "soft" }, ai ? "Torna'l a classificar" : "Classifica'l"), { onclick: act("sort") }),
      Object.assign(el("button", { class: "link" }, "Esborra'l del tot"), { onclick: (e) => confirm("S'esborra per sempre, amb la captura. Segur?") && act("delete")(e) })),
  );
}

const PAGES = { resum: "Resum", jugadors: "Jugadors", settings: "Settings" };
function nav(page = "") {
  const bar = document.querySelector("#nav");
  const select = el("select", { id: "game", ariaLabel: "Joc" }, el("option", { value: "" }, "Tots els jocs"), games.map((g) => el("option", { value: g.id, selected: g.id === game?.id }, g.name)));
  select.addEventListener("change", () => (location.hash = select.value ? `${select.value}/resum` : ""));
  const out = el("button", {}, "Surt");
  out.addEventListener("click", async () => {
    await call("/logout", {}).catch(() => {});
    login();
  });
  const tray = el("a", { href: "#safata", className: page === "safata" ? "on" : "" }, reportsNew ? `Safata (${reportsNew})` : "Safata");
  bar.replaceChildren(select, ...(game?.accounts ? Object.entries(PAGES).map(([id, label]) => Object.assign(link(game, id, label), { className: page === id || (page === "jugador" && id === "jugadors") ? "on" : "" })) : []), tray, out);
  bar.hidden = false;
}

async function route() {
  try {
    if (!games.length) games = (await api(`/overview?${periodQuery()}`)).games;
    const [key, page = "resum", id] = location.hash.slice(1).split("/");
    game = key === "safata" ? null : (games.find((x) => x.id === key) ?? null);
    document.documentElement.style.setProperty("--accent", game?.color ?? "var(--sap)");
    if (key === "safata") return await (page !== "resum" ? report(page) : inbox());
    if (!game) return await home();
    nav(page);
    if (!game.accounts) return await overview();
    await (page === "jugadors" ? players() : page === "jugador" && id ? player(id) : page === "settings" ? settings() : overview());
  } catch (err) {
    if (err.message !== "login") main.replaceChildren(el("p", {}, `No s'ha pogut carregar: ${err.message}.`));
  }
}
// (falsy children are left out of the page)
const replace = main.replaceChildren.bind(main);
main.replaceChildren = (...kids) => replace(...kids.flat().filter((k) => k != null && k !== false && k !== 0));
addEventListener("hashchange", () => void route());
void route();
