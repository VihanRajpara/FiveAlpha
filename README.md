# NSE + BSE Listed Shares

Every company and ETF listed on India's two cash exchanges — **~6,000 rows** — in a sortable, searchable table with live prices and history charts.

The two exchange lists are merged on ISIN, so a dual-listed name like RELIANCE is **one row**, not two: 3,230 NSE shares, of which ~2,500 also trade on BSE, plus ~2,450 companies that are on BSE only, and ~450 ETFs and fund units.

React + Vite + TypeScript on the front, Supabase (Postgres + Edge Functions + pg_cron) behind it, and **Upstox** as the market source.

> 📚 [`docs/`](docs/README.md) goes deeper, but predates the move to Upstox: where it describes the NSE/BSE lists, Direct mode or the `quotes` table, this README is current.

## Quick start

```bash
npm install
npm run dev
```

Open http://localhost:5173. It needs a Supabase project with the functions deployed and an Upstox token stored (see [Supabase setup](#supabase-setup)): the Upstox token is what everything is read with, and it only lives in the database.

## Where the data comes from

| What | Source | Notes |
|---|---|---|
| The list | Upstox instrument master (`assets.upstox.com/…/NSE.json.gz`, `BSE.json.gz`) | Public, no token. `sync-securities` reads it daily: NSE series EQ/BE/BZ and Emerge SM/ST/SZ, BSE's non-debt groups; company shares (`INE…`) and ETFs (`INF…`), merged on ISIN. ETFs get no cap band. A row Upstox has no trade on record for (suspended BSE scrips, wound-up fund plans) is left out. F&O comes from the same file: a stock future names its share. |
| Prices | Upstox market quotes (`upstox-quotes` function) | On load and once a minute in the session, 500 instruments a request, with the exchange's own print time. Nothing stores them. |
| Live prices | Upstox Market Data Feed V3 (`upstox-feed` function + a WebSocket) | While the market is open and the tab visible. Up to 5,000 instruments (everything on NSE first), ticks applied every 2 s; the ~1,100 BSE-only rows past that ride the minute read. |
| Market cap, ROCE | Upstox fundamentals (`sync-fundamentals`) | Hourly, per ISIN, into `metrics`. Market cap also sets the cap band by SEBI's rank rule (1–100 large, 101–250 mid, 251–500 small). |
| History, RSI, signals | Yahoo Finance `v8/finance/chart`, `spark`; Upstox's public history where Yahoo has no symbol | Fetched live, never stored. Upstox's daily bars need no token and are split-adjusted like Yahoo's, so NSE Emerge and BSE-only rows get charts too. The chart only: Upstox allows 2,000 history requests per 30 minutes per caller, too few for the table's whole-list signal sweep. Rows where Yahoo has fewer than 16 months (old BSE companies newly on NSE, Emerge shares) are read from Upstox once a night by `sync-technicals?gaps=1` instead, with the BSE book first, and their RSI, signal and MAPO are stored in `metrics.reading` (0020). |
| Indices | The Upstox instrument masters' `NSE_INDEX` / `BSE_INDEX` rows, daily via `sync-securities`, with the F&O symbol (BANKNIFTY, MIDCPNIFTY…) where futures trade (0023); Bharat Bond's debt indices left out | Prices live like the shares'. Signal and MAPO read nightly from Upstox history by `sync-technicals?indices=1` into `indices.reading` (0022). |
| Company fundamentals | screener.in company pages | The stock sheet's detail, scraped live. |

Where a company trades on both exchanges the NSE book is quoted — it is the more liquid of the two.

The status bar's **Live | Every minute** switch picks how prices update. *Live* opens the socket and the minute read covers only what it does not stream; *Every minute* closes it. If the socket is refused or drops, the minute read takes over by itself.

Limits worth knowing:

- **Two live connections per Upstox account.** A third device is refused and stays on the minute read.
- **~2,000 Upstox requests per 30 minutes.** A full price read is ~13 requests, so about five tabs on *Every minute* at once is the ceiling. Live tabs cost ~2 a minute.
- **Not in the Upstox master:** listing date, face value, paid-up value. The app no longer shows them.

Prices are for information only and this is not investment advice.

### About the dev proxy

`vite.config.ts` proxies `/api/yahoo` and `/api/screener`, and **replaces** the outgoing request headers rather than adding to them: Vite's `proxy.headers` only merges, which leaves Chromium's own `referer` / `sec-ch-ua` headers on the request, and some WAFs silently blackhole that combination. In a deployed build [`worker/index.ts`](worker/index.ts) serves the same paths with the same rewriting.

## Why history is not in the database

The detail chart used to read a `candles` table: ~250 daily bars × ~2,400 symbols ≈ **500,000 rows, 164 MB** — a third of Supabase's free 500 MB — kept warm by an Edge Function doing 11,520 upstream requests a day.

What it bought: a table nobody queries in bulk. A chart is opened for one symbol at a time, only while the drawer is open. So the pre-computation was paying storage and request budget every day to serve a handful of rows per session.

Now nothing stores it. Opening a drawer costs one Yahoo request (~300 ms) through the same-origin proxy, cached in the browser for 10 minutes.

| | Before | After |
|---|---|---|
| Database | ~164 MB of candles | 0 |
| Ingest requests/day | ~23,000 | ~11,500 |
| Cron jobs | 3 | 2 |
| Chart open | one PostgREST query | one Yahoo request via `/api/yahoo` |

The list stays in Postgres, because it is read in full by every page load — the opposite access pattern. Prices no longer do: they come from Upstox each time (see [Where the data comes from](#where-the-data-comes-from)).

To apply it to an existing project, run [`supabase/migrations/0004_drop_candles.sql`](supabase/migrations/0004_drop_candles.sql) in the SQL Editor **after** deploying this build. It unschedules the cron job, drops the table and drops the `candles_synced_at` cursor column. Dropping a table releases its files immediately — no `VACUUM` needed — so Database Size falls within a few minutes.

## Screens

Pick a screen under the filter bar and run it over whatever the filters currently select. The one built in is [**Near all-time-high breakout**](https://chartink.com/screener/all-time-high-breakout-9032071), taken clause-for-clause from Chartink:

```
( {cash} (
    daily close  >  yearly max( 10 , yearly high ) * 0.75
and daily close <=  yearly max( 10 , yearly high ) * 1
and yearly return on capital employed percentage > 10
and market cap >= 500  and  market cap <= 50000
and monthly rsi( 14 ) >= 65
) )
```

It runs in three passes, each one there to shrink the input to the next. A **scan** reads ten years of monthly closes twenty symbols to a request, which answers the RSI leg exactly and bounds the 10-year high from below — enough to settle **91%** of the market without fetching a single symbol's bars. A **confirm** pass buys the true intra-month highs for the ~9% the bound can't decide. Only what survives both is scraped from screener.in for ROCE and market cap.

The bound is used in one direction only, deliberately: it can prove a price is far from its high, never that it is near one. Verified over all 2,401 NSE symbols against the exhaustive pass — **0 rows rejected that the exact pass would have kept**, with all 115 of its technical matches reaching the confirm pass.

That is what makes a whole-market screen affordable: the price work over all 5,229 companies went from ~15 minutes to under two, and a full run from ~15 min to ~7 — the remainder being screener.in's 1.2s rate limit, not Yahoo. Any universe above 1,000 rows says so up front with an estimate; it never refuses, reports progress throughout, and can be stopped at any point keeping what it has judged. Results cache per tab, so a second run only pays for rows it hasn't seen.

Rows the clause can't judge — too little history for a 10-year high, or no screener.in page — are reported as *unjudged* rather than quietly failed. Non-matches stay visible (dimmed) behind a toggle, so the screen's working is checkable.

Full detail, including where this differs from Chartink: [docs/08-screens.md](docs/08-screens.md).

## Deploy (Cloudflare Workers)

```bash
npm run deploy      # npm run build && wrangler deploy
```

[`wrangler.toml`](wrangler.toml) uploads `./dist` as static assets and `worker/index.ts` as the Worker in front of them:

- `run_worker_first = ["/api/*"]` — without it, `not_found_handling = "single-page-application"` would answer a chart request with `index.html` and every chart would fail on `JSON.parse` of an HTML document.
- Everything else is served straight from the asset store and **never invokes the Worker**, so static traffic doesn't consume the free plan's 100k daily Worker requests. Only `/api/*` does.
- `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY` are **build**-time values — Vite inlines them into the bundle. Set them as build variables in the Cloudflare dashboard, not as Worker runtime vars.

> Wrangler 4 requires **Node 22+**. This project otherwise runs on Node 18; if `wrangler deploy` refuses to start, that is why. Deploying through the Cloudflare dashboard's Git integration avoids it, since the build image supplies its own Node.

The Worker's `/api` proxy is an allow-list, not an open proxy: only Yahoo's `v8/finance/chart/<ticker>` and `v8/finance/spark` and screener.in company pages are forwarded, GET/HEAD only. Anything else gets a 403 before a request leaves Cloudflare.

## Supabase setup

Requires the [Supabase CLI](https://supabase.com/docs/guides/cli).

**1. Create the tables.** Run the migrations in [`supabase/migrations/`](supabase/migrations) in order, in the SQL Editor (or `npx supabase db push`). Edit [`0002_cron.sql`](supabase/migrations/0002_cron.sql) first, replacing `YOUR-PROJECT-REF` and `YOUR-SYNC-SECRET` at the bottom.

**2. Point the app at your project.** Copy `.env.example` to `.env` and fill in:

```bash
VITE_SUPABASE_URL=https://<your-ref>.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
```

Both are safe in the browser bundle. Older projects issue an `anon` JWT instead — set `VITE_SUPABASE_ANON_KEY` and the app reads either.

**3. Deploy the functions.**

```bash
npx supabase login
npx supabase link --project-ref <your-ref>

# Shared secret so nobody who finds the sync functions' URLs can drive traffic on your project
npx supabase secrets set SYNC_SECRET=$(openssl rand -hex 24)

npx supabase functions deploy sync-securities sync-fundamentals sync-technicals sync-screen notify-signals
# Called by the browser with the publishable key, which is not a JWT; they check the account themselves.
npx supabase functions deploy upstox-quotes upstox-feed --no-verify-jwt
```

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected into functions automatically — don't set them.

**4. Store the Upstox token.** It lives in `private.sync_config`, never in the browser or the function environment, so rotating it is one statement:

```sql
select public.upstox_token_set('<token>');
```

Get it from Upstox → Apps → My Apps → **Analytics** tab → Generate Token: free, read-only, valid for a year, no static IP needed. The browser never sees it — `upstox-quotes` reads prices with it, and `upstox-feed` trades it for Upstox's one-time WebSocket URL.

**5. Fill the list once**, rather than waiting for the nightly run:

```bash
curl -X POST "https://<your-ref>.supabase.co/functions/v1/sync-securities" \
     -H "x-sync-secret: <your-secret>"
# → {"ok":true,"securities":5995,"nse":3597,"bse":…,"neverTraded":136,"delisted":…}
```

Local scripts (`npm run check:upstox`) read the token from the database too; give them `SUPABASE_SECRET_KEY=sb_secret_...` in `.env`, without a `VITE_` prefix (Dashboard → Project Settings → API keys → **secret**). It bypasses RLS, which is why it must never reach the browser.

### Moving an existing project to Upstox

Run [`0018_upstox_universe.sql`](supabase/migrations/0018_upstox_universe.sql) (additive), deploy the functions above and this build, run `sync-securities` once, then [`0019_drop_stored_prices.sql`](supabase/migrations/0019_drop_stored_prices.sql). 0019 unschedules `nse-sync-quotes` and drops `quotes`, `securities_with_quotes`, `sync_state` and the three columns Upstox does not publish; the build before this one reads them, so it must come last. Then `npx supabase functions delete sync-quotes`.

### What runs on a schedule

pg_cron + pg_net. Times are UTC; NSE trades 03:45–10:00 UTC (09:15–15:30 IST).

| Job | Cron | Purpose |
|---|---|---|
| `nse-sync-securities` | `0 1 * * *` | The list from the Upstox master, daily before the open |
| `nse-sync-technicals` | `30 1 * * *` | Monthly RSI |
| `nse-sync-technicals-gaps` | `*/10 2-3 * * *` | RSI, signal and MAPO from Upstox for rows Yahoo is short on, 150 a run |
| `nse-sync-fundamentals` | `7 * * * *` | Market cap and ROCE from Upstox, a slice an hour |
| `nse-sync-screen` | `*/5 3-10 * * 1-5` | The Chartink screen's matches |
| `nse-notify-signals` | `*/5 3-10 * * 1-5` | Push alerts: BUY on the screen to everyone, SELL on a watched share and either side on a watched index to its owner |
| `cron-log-purge` | `15 0 * * *` | Keeps a week of the cron run log (0021) |
| `nse-sync-index-readings` | `45 1 * * *` | Signal and MAPO for every index, from Upstox history (0022) |

Nothing ingests prices or history.

## Sign-in

The app is behind a username and a four-digit PIN.

**Create an account.** Run [`supabase/migrations/0007_users.sql`](supabase/migrations/0007_users.sql) in the SQL Editor — it is two columns, `username` and `pin` — then add people from the same place:

```sql
insert into public.app_users (username, pin) values ('vihan', '4821');
update public.app_users set pin = '1234' where username = 'vihan';
```

PINs are stored as typed, not hashed, and there is no lockout: anyone who can read the table can read every PIN, and nothing slows down a script working through all 10,000 four-digit combinations. What stops the browser being that reader is RLS with **no policies at all**, which makes `app_users` invisible to PostgREST — otherwise the publishable key inside the bundle would be enough to select the PINs out of it. The `login` function is `security definer` and is the only door.

**What the gate is.** It keeps a visitor out of the *screen*. The list is public and readable by `anon`. The two price functions answer only a request naming a real username in `x-owner` — usernames are not secrets, so that stops strangers spending your Upstox quota, not someone who knows a name.

Watchlists *are* keyed on the account: `watchlists.owner` holds the signed-in username, which the client sends as the `x-owner` header on every request and the policies in [`0006_watchlists.sql`](supabase/migrations/0006_watchlists.sql) match rows against. Lists therefore follow the person, not the browser, and the local copy in `localStorage` is keyed per account too, so two people sharing a machine never see or push each other's lists. That header is self-asserted, though — anyone who edits it can name another owner — so this is separation between users, not security against them.

### Security model

- The market tables have RLS enabled with **read-only** policies for `anon`. The browser can never write them.
- The Upstox token is in `private.sync_config` and only Edge Functions read it.
- Writes happen only inside Edge Functions using the service-role key, which never reaches the client.
- Cron config (URL + secret) lives in a `private` schema with all grants revoked, so PostgREST cannot expose it.

## Project layout

```
src/
  App.tsx                    layout, search, filters, status bar
  types.ts                   Security / Quote / Candle
  hooks/useMarketData.ts     the list, Upstox prices (minute read + live socket), cap bands
  hooks/useScreen.ts         the screen runner: scan, confirm, fundamentals; progress, cancel
  components/
    StockTable.tsx           TanStack Table + virtualizer (only ~35 rows in the DOM)
    StockDetail.tsx          drawer: price, chart, range selector, fundamentals
    ScreenBar.tsx            screen picker, run/stop, verdict counts, the clause
    Login.tsx                the signed-out app: username + four-digit PIN
  lib/
    market.ts                the list read, Upstox prices, the price merge
    upstoxFeed.ts            Market Data Feed V3: instrument keys, protobuf decoder
    classification.ts        F&O + SEBI cap bands
    auth.ts                  the session; the PIN itself is checked in Postgres
    format.ts                INR formatting, chunk(), mapPool() concurrency limiter
    yahooCandles.ts          chart history via /api/yahoo — fetched, never stored
    screens.ts               Chartink clauses as legs + judge()
    technicals.ts            10Y high, monthly RSI(14) — one request each
    fundamentals.ts          market cap + ROCE scraped from screener.in
worker/
  index.ts                   Cloudflare Worker: serves ./dist + proxies /api/*
supabase/
  migrations/                tables, RLS, cron; 0018/0019 move to Upstox; 0020 stores gap readings; 0021 purges the cron log; 0022 adds indices; 0023 their F&O symbols
  functions/
    sync-securities          the list, from the Upstox instrument master
    upstox-quotes            prices for the keys the page sends
    upstox-feed              a one-time Upstox WebSocket URL for the live feed
    sync-fundamentals, sync-technicals, sync-screen, notify-signals
```

## Notes on the implementation

- **Virtualization is not optional.** 2,397 rows × 11 columns is ~26k cells; rendering them all janks badly. Only the visible window is in the DOM.
- **An older price never replaces a newer one.** The minute read and the live socket both write prices; `mergePrints` in `src/lib/market.ts` compares print times, so a read that lands after a tick cannot drag a row back. `npm run check:prices` pins it.
- **Unpriced symbols sort last.** Accessors return `undefined` rather than `0` so a handful of unpriced scrips don't masquerade as the day's biggest losers.
- **Numeric columns sort descending on first click** (TanStack's default for numbers), so one click on Chg % gives you the day's top gainers.

## Requirements

Node 18+. Built and verified on Node 18.20.3 with Vite 5. `npm install` prints `EBADENGINE` warnings for a couple of `@supabase/supabase-js` sub-dependencies that declare Node 22 — they are harmless here, since that package only ever runs in the browser bundle.
