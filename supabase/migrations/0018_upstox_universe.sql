-- Upstox becomes the only market source: the list comes from its instrument
-- master (sync-securities) and prices straight from Upstox to the page
-- (upstox-quotes, upstox-feed), so nothing stores a price any more.
--
-- Additive only, so it is safe to run while the old app is still live. The
-- drops are 0019, to run once the new app is deployed.

-- F&O eligibility, read off the same master: a stock future names its share.
-- Replaces the NSE fo_mktlots.csv the browser used to fetch.
alter table public.securities
  add column if not exists fno boolean not null default false;

comment on column public.securities.fno is
  'Stock futures are listed on it (NSE F&O), from the Upstox NSE master. Set daily by sync-securities.';

-- The page's one read: the list and its slow-moving figures, no prices.
-- Named columns rather than s.*, so 0019 can drop listing_date, face_value
-- and paid_up_value (Upstox publishes none of them) without touching this.
create or replace view public.securities_with_metrics
-- security_invoker so the view evaluates RLS as the caller rather than as its
-- owner; the default would silently bypass the table policies.
with (security_invoker = true) as
  select s.symbol, s.name, s.series, s.isin, s.exchanges, s.yahoo_ticker, s.bse_code,
         s.market_lot, s.fno,
         m.market_cap_cr, m.monthly_rsi14, m.roce_pct
  from public.securities s
  left join public.metrics m using (symbol);

grant select on public.securities_with_metrics to anon, authenticated;

comment on table public.securities is
  'One row per company across NSE and BSE, merged on ISIN by sync-securities from the Upstox instrument master. Daily.';
