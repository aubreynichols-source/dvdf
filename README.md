# MoneyFront

A browser territory-conquest strategy game (inspired by OpenFront.io) with SOL buy-ins, a cosmetics shop (the Hideout), and a real-world map maker.

> **Prototype.** Devnet only, not accepting real funds. Purchases in the Hideout use a test balance stored in the browser. Real payments, accounts and multiplayer need the backend.

## Run it locally

Needs [Node.js](https://nodejs.org) 18 or newer.

```bash
npm install
npm start
```

Open http://localhost:3000. On Windows you can double-click `start-moneyfront.bat`.

## Deploy to Vercel

Import this repo in Vercel. `vercel.json` serves `public/` as a static site with clean URLs (`/game`, `/hideout`, …). No build step.

## Pages

| URL | File | What it is |
|---|---|---|
| `/` | `public/index.html` | Home page |
| `/game` | `public/game.html` | The game (single file: map, AI, economy, military) |
| `/hideout` | `public/hideout.html` | Cosmetics shop, bundles, weekly shelf, season pass |
| `/create` | `public/create.html` | Map maker (real-world places, PNG upload, painting) |
| `/lobby`, `/leaderboard`, `/results`, `/profile`, `/withdraw`, `/deposit`, `/login`, `/settings`, `/creator`, `/admin`, `/terms`, `/math` | `public/*.html` | Site pages (some show labelled sample data) |

Handy game links: `/game?watch` runs a 3-minute AI-only war. `/game?test` gives unlimited gold for testing (**remove before launch**).

## Source for the site pages

The site pages (everything except `game.html`, `index.html`, `login.html` and `math.html`) are generated from `tools/pages/`:

```bash
cd tools/pages
python3 p_hideout.py      # writes build/moneyfront-hideout.html
```

Copy the result to `public/<name>.html`. `skins.js` (cosmetics catalogue, prices, ownership, season pass) is shared by the Hideout page and the game; if you change it, paste the same code into `public/game.html` too.

## Before launch

- Remove the `?test` unlimited-gold shortcut.
- Move balances, purchases and pass XP to the server (they live in `localStorage` today).
- Never commit secrets (Privy app secret, API keys). Only the public Privy app ID belongs in front-end code.
