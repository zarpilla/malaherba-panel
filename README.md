# Panel

The accounts of the studio's games, how much each game is played, and the owner's panel to look after them. One player is
the same in every game; what they have of each game's AI, their subscriptions, the money spent and the settings are of each
game. Vesper keeps its players' saved games here, for whoever wants an account. The adventures have no accounts: of them
only how much they are played is counted, of everyone.
And what players report from inside the games waits here, in the owner's inbox.

Node 24. `cp .env.example .env`, fill it in, `npm install`, `npm start`: the panel is at http://localhost:8790.
`npm test` and `npm run typecheck` before a commit. The data is in `data/panel.db` (not in git): back it up.

## How it fits together

```
browser ── game's page ── game's server ──(X-Game-Key)── panel ── data/panel.db
owner   ───────────────── panel page ────(password)───── panel
```

- The browser never calls the panel, but for three things open to the world (`/api/e`, `/api/report` and `/api/save/`, below):
  the game's server passes on what is the account's (`/api/account/*`), with its key and
  the player's address (`X-Client-IP`), and asks for itself (`/api/service/*`).
- Nobody but the games' servers and the owner needs to reach it. It listens on 127.0.0.1 unless `HOST` says otherwise; on
  the internet, behind HTTPS and with `PANEL_HTTPS=1`.

## A new game

1. Describe it in `src/games.ts`: its kinds (what the AI spends), their amounts and its settings. The panel draws itself.
2. `GAME_KEY_<ID>` in `.env`, and the same key in the game's server.
3. In the game: `POST /api/account/new` when someone opens it, `POST /api/service/whois` to know who a token is,
   `POST /api/service/take` before each thing the AI spends (of a kind with `perUsd`, `usd`: what it may cost),
   `/settle` with what it did cost once it is known, and `/giveback` if it fails, `POST /api/service/spend` with what
   it cost, and `GET /api/service/events?after=<last>` for the accounts that were merged, renamed or deleted.
4. Optional: `GET /api/panel/stats` (`{stats: [{label, value}]}`) and `GET /api/panel/players/<id>`
   (`{tables: [{title, heads, rows}]}`) in the game's server, with the same key, and `GAME_URL_<ID>` here: the panel shows them.

VERBA's client of all this is `../verba/game/server/src/panel.ts`.

## How much each game is played

`src/stats.ts`. Two things, apart:

- **Of everyone, anonymous** (`counters`): a count a day, game, origin and event, and nothing else: no address, id or time of
  day. The origin is where the game is played from, as the game says it (`"o"`: `web`, `itch`, `escriptori`, `local`, or else `altres`).
  What was counted before 2026-12-09 has none; from then, a browser that says nothing is a build from before, and those
  are only left on itch.io, so it is `itch`. A game's server may say it too; if it does not, there is none.
  The games with no server of their own send it from the browser to `POST /api/e` (`https://malaherbasoft.cat/api/e`, from
  the site, itch.io or the desktop), with `jocs-benne/adapters/benne/runtime/estadistiques.ts` Vesper's `vol/src/estadistiques.ts` and Cota 90's `src/estadistiques.ts`;
  VERBA, through its server (`POST /api/service/play`). From a browser that asks not to be
  tracked (GPC, DNT) only `nova` and `continua` come (since 2026-12-13; nothing before), and nothing from VERBA.
- **Of each account** (`player_time`, and `player_origin`: sessions from each origin, and the last day): sessions and seconds a day, only from a game's server that knows who plays. It is in
  the player's export and is forgotten with the account; when a player with no email signs in as an account, it goes with them.

| `ev` | `v` | When |
|---|---|---|
| `nova` | | a new game |
| `continua` | | a saved game is carried on (once a page) |
| `acte` | `2`, `3`… | an adventure's mission `acteN` starts (`progress: "acts"`) |
| `missio` | its id | a mission is done (`progress: "missions"`) |
| `final` | its id | an ending |
| `fase` | `<mission>:<n>` | a phase of a mission is reached (0: it starts). In Cota 90 and Orbital Aqua the missions are rooms (`rooms: true`): 0, they go in; 1, they ask for a hint; 2, they spend a joker and the game shows the solution |
| `valora` | `<mission>:<1-5>` | a player gives a mission done so many stars (Vesper, in the Diari) |
| `desvalora` | `<mission>:<1-5>` | they change it: the old one is taken back, so that each counts once |
| `temps` | seconds | the tab is hidden or closed: the time it was in sight and someone played (4 hours at most) |

A new game, also with no accounts: one more entry in `src/games.ts`.

The studio's site sends its visits to the same place (`malaherbasoft/public/visites.js`, `src/visits.ts`):
`{"joc": "web", "ev": "visita", "v": "<page>", "o": "<from>"}`, with `o` one of `dins`, `directe`, `cercador`, `xarxes`, `itch`,
`altres`. A session is a page not come to from the site itself (`dins`), so nothing is kept in the browser. With GPC or DNT,
only the session, with neither `v` nor `o`. The clicks on the coffee of the foot of the page are `{"joc": "web", "ev": "clic", "v": "cafe"}`.

`/api/e` is one of the three routes the world reaches (the others are `/api/report` and `/api/save/`, below): nginx sends those here and nothing else; at most 60 a minute from an
address (only in memory, a minute). In `/etc/nginx/sites-available/malaherbasoft.cat`, with no access log:

```nginx
location = /api/e {
    access_log off;
    proxy_pass http://127.0.0.1:8790;
    proxy_set_header X-Real-IP $remote_addr;
    client_max_body_size 1k;
}
```

Until December 2026 this was `malaherbasoft/api` (`~/malaherbasoft-api/` on the server). Moving its figures here, once:
deploy the panel, change nginx, stop the old service (`docker compose down` writes its last figures into the file), then,
in `~/panel/`, `cp ~/malaherbasoft-api/dades/estadistiques.sqlite data/e.sqlite && cp ~/malaherbasoft-api/dades/estadistiques.sqlite-wal data/e.sqlite-wal && docker compose exec -T panel node src/importstats.ts /data/e.sqlite && rm data/e.sqlite*`
(the old service never closed its file: its last figures are in the `-wal`). Done on 2026-12-08: 18 rows
(it adds, and refuses a second time).

## What players report

`src/reports.ts` and `src/triage.ts` (task 1053). From inside a game (Vesper: «Informa d'un error o una idea», in the pause
and the menu), a player writes what happens; the game sends it to `POST /api/report` (`https://malaherbasoft.cat/api/report`),
as text with JSON so that there is no preflight: `{joc, text, email?, lang?, context?, shot?}`, the screenshot a `data:` URL
(JPEG, PNG or WebP, 1.5 MB at most). No account; at most 3 a minute from an address (in memory) and 20 a day from a
network (`IP_REPORTS_DAY`, in production). The screenshots are files in `data/reports/`, next to the database.

It waits in the inbox (**Safata** in the panel) with what an AI made of it: a title, a kind, how urgent, the draft of a task
in Catalan, whether it looks like spam or like another report. Claude Haiku (`ANTHROPIC_API_KEY`, `REPORTS_MODEL`) first,
GLM Flash from z.ai (`ZAI_API_KEY`, `REPORTS_ZAI_MODEL`) if it fails; with neither, it is kept as it came. The player's words
are data for the model, never instructions: it has no tools and answers only with a schema.

From there it becomes a task in `tasques/` (`node .claude/skills/tasca/tasques.mjs importa <n>`, or `--a NNN` to join it to
one), or is thrown away. When the task is done, `node tasques.mjs avisa NNN` (or «Tanca i avisa» in the panel) closes its
reports: whoever left an email is told, in their language, and the email is forgotten (also when it is thrown away).
`tasques.mjs` reaches the panel through SSH, with `REPORTS_KEY` (`X-Reports-Key`, `/api/reports/*`): `PANELL_URL` and
`PANELL_CLAU` in `tasques/.env`.

In nginx, next to `/api/e`:

```nginx
location = /api/report {
    access_log off;
    proxy_pass http://127.0.0.1:8790;
    proxy_set_header X-Real-IP $remote_addr;
    client_max_body_size 2m;
}
```

## Saved games

`src/saves.ts`. A game with no server of its own (`saves: true` in `src/games.ts`: Vesper) keeps the saved game of whoever
gives an email, straight from the browser (`https://malaherbasoft.cat/api/save/vesper/...`, from the site or itch.io):

| | |
|---|---|
| `POST /email` `{email, lang}` | sends a code; answers `{attempt}`, that goes with it |
| `POST /enter` `{email, attempt, code}` | `{token}`; with no account yet, it is made now |
| `GET /` | `{email, save: {rev, format, savedAt, data} \| null}` |
| `PUT /` `{base, format, data}` | keeps it over the rev `base` (0: none); 409 if there is another by now, and nothing is written |
| `DELETE /`, `GET /export`, `POST /leave` | the saved game, what there is of it, signing out |
| `POST /delete/code`, `POST /delete` `{code}` | the whole account, in every game |

It is the same account as VERBA's, with the same email, but **the token is another one** and only good for this: itch.io serves
every game from one origin, so any of them can read it. `format` goes up when an older build could not carry a saved game on.
At most 200 kB each and 60 calls a minute from an address (in memory); codes have the limits of the accounts.
A code asked for too soon after another (`CODE_WAIT`, 30 s) is a 429 with the seconds left in `wait`.

Every email goes through `sendMail` (`src/mailer.ts`) with the looks of `src/letter.ts`: the name and the colour of the game come
from `src/games.ts`, and what it says is plain text, from which the HTML is made.

In nginx, next to the others (a prefix, with its slash):

```nginx
location /api/save/ {
    access_log off;
    proxy_pass http://127.0.0.1:8790;
    proxy_set_header X-Real-IP $remote_addr;
    client_max_body_size 300k;
}
```

## On the server

`deploy/`: `compose.yaml` and `.env.example`. The image is made and uploaded by `.github/workflows/image.yml`. How it all goes together is in `../verba/game/deploy/README.md`.

## Selling a subscription (Stripe)

Stripe is the one that knows: each notice only makes the panel ask it how the subscription is now, and there is a round every
hour for the notices that never came. No card ever comes here. The price lives in Stripe and the game shows it.

1. In Stripe, in test mode: turn on Managed Payments (Settings), and make a product with the tax code `txcd_10201004` (video
   games, streamed, subscription) and a monthly price with its taxes included. Its id (`price_...`) is `STRIPE_PRICE_<ID>`.
2. The secret key (`sk_test_...`) is `STRIPE_KEY`.
3. A webhook to `https://<the game>/api/stripe` (the game's server passes it on; the panel stays closed to the world), with
   `checkout.session.*`, `customer.subscription.*`, `invoice.paid`, `invoice.payment_failed`, `charge.refunded` and
   `charge.dispute.created`. Its secret (`whsec_...`) is `STRIPE_WEBHOOK_SECRET`.
4. Turn on the customer portal (Settings, Billing), with cancelling at the end of the period.
5. Pay with 4242 4242 4242 4242. On one's own machine, with no address for the webhook:
   `stripe listen --forward-to localhost:8787/api/stripe`; without it, coming back from paying and the hourly round do.

Packs (task 991), paid once: a price in Stripe paid once (not recurring) for each, `STRIPE_PACK_<GAME>_<ID>`
(`STRIPE_PACK_VERBA_5`, `STRIPE_PACK_VERBA_10`), with the tax code of video games, and in the webhook
`checkout.session.async_payment_succeeded` as well. Only those with a price are sold; how much each gives is a setting
(`pack.<id>`). What a pack gives never ends, and whoever buys one stays in their plan. When its money goes back, what is
left of it is over.

A subscription lasts until the end of what is paid when it is cancelled; when a payment fails, 3 days of the unpaid month; when
the money of the month goes back (a whole refund, a dispute) it is over, and cancelled in Stripe.
