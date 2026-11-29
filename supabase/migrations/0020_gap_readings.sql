-- Readings for the rows Yahoo cannot cover, from Upstox.
--
-- The table's signal columns are computed in the browser from Yahoo's daily
-- bars, and RSI(M) nightly from Yahoo's monthly ones. Neither works where Yahoo
-- has too little: old BSE companies newly listed on NSE (Yahoo's .NS series
-- starts at the NSE listing), NSE Emerge shares it does not carry, and thin
-- scrips whose months it drops. `sync-technicals?gaps=1` reads Upstox's history
-- for those rows (BSE book first, where it is longest) and stores the reading
-- here; the page uses it in place of one it cannot compute.
--
-- Additive, and safe to run before the build that reads `reading`.

alter table public.metrics
  add column if not exists reading jsonb,
  add column if not exists reading_at timestamptz;

comment on column public.metrics.reading is
  'For rows Yahoo cannot cover: { signal, mapo, key } from Upstox daily history (sync-technicals?gaps=1). Null where the browser computes its own from Yahoo.';
comment on column public.metrics.reading_at is
  'When the gap pass last wrote this row. Cleared with reading once Yahoo has enough history.';

-- The page's one read gains the stored reading. Appended last, which is the
-- only change `create or replace view` allows.
create or replace view public.securities_with_metrics
with (security_invoker = true) as
  select s.symbol, s.name, s.series, s.isin, s.exchanges, s.yahoo_ticker, s.bse_code,
         s.market_lot, s.fno,
         m.market_cap_cr, m.monthly_rsi14, m.roce_pct, m.reading
  from public.securities s
  left join public.metrics m using (symbol);

grant select on public.securities_with_metrics to anon, authenticated;

-- After the Yahoo pass at 01:30 UTC, every 10 minutes to 03:50: up to 150 rows
-- a run, one Upstox request each, so at most ~900 per 30 minutes against the
-- account's 2,000. Twelve runs cover ~1,800 rows; a run with nothing left to do
-- reads the list and stops.
select cron.unschedule(jobname) from cron.job where jobname = 'nse-sync-technicals-gaps';

select cron.schedule(
  'nse-sync-technicals-gaps', '*/10 2-3 * * *',
  $$ select private.invoke_sync('sync-technicals', '?gaps=1'); $$
);
