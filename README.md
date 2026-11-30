# Panel

The accounts of the studio's games, and the owner's panel to look after them. One player is the same in every game; what
they have of each game's AI, their subscriptions, the money spent and the settings are of each game.

Node 24. `cp .env.example .env`, fill it in, `npm install`, `npm start`: the panel is at http://localhost:8790.
`npm test` and `npm run typecheck` before a commit. The data is in `data/panel.db` (not in git): back it up.

## How it fits together

```
browser ── game's page ── game's server ──(X-Game-Key)── panel ── data/panel.db
owner   ───────────────── panel page ────(password)───── panel
```

- The browser never calls the panel: the game's server passes on what is the account's (`/api/account/*`), with its key and
  the player's address (`X-Client-IP`), and asks for itself (`/api/service/*`).
- Nobody but the games' servers and the owner needs to reach it. It listens on 127.0.0.1 unless `HOST` says otherwise; on
  the internet, behind HTTPS and with `PANEL_HTTPS=1`.

## A new game

1. Describe it in `src/games.ts`: its kinds (what the AI spends), their amounts and its settings. The panel draws itself.
2. `GAME_KEY_<ID>` in `.env`, and the same key in the game's server.
3. In the game: `POST /api/account/new` when someone opens it, `POST /api/service/whois` to know who a token is,
   `POST /api/service/take` before each thing the AI spends and `/giveback` if it fails, `POST /api/service/spend` with what
   it cost, and `GET /api/service/events?after=<last>` for the accounts that were merged, renamed or deleted.
4. Optional: `GET /api/panel/stats` (`{stats: [{label, value}]}`) and `GET /api/panel/players/<id>`
   (`{tables: [{title, heads, rows}]}`) in the game's server, with the same key, and `GAME_URL_<ID>` here: the panel shows them.

VERBA's client of all this is `game/server/src/panel.ts`.

## On the server

`deploy/`: `compose.yaml` and `.env.example`. The image is made and uploaded by `.github/workflows/image.yml`. How it all goes together is in the game's `deploy/README.md`.
