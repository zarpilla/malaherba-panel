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

VERBA's client of all this is `../verba/game/server/src/panel.ts`.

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

A subscription lasts until the end of what is paid when it is cancelled; when a payment fails, 3 days of the unpaid month; when
the money of the month goes back (a whole refund, a dispute) it is over, and cancelled in Stripe.
