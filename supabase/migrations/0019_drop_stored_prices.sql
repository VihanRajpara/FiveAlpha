-- Removes the stored-price path. Run AFTER the new app (which reads
-- securities_with_metrics and prices from Upstox) is deployed: the old app
-- reads securities_with_quotes and breaks the moment this runs.
--
-- Not reversible: the quotes rows are gone. They were a five-minute copy of
-- Upstox, which upstox-quotes now answers live, so there is nothing to keep.

-- 1. The five-minute price sync.
select cron.unschedule(jobname) from cron.job where jobname = 'nse-sync-quotes';

-- 2. Its realtime announcement (0015): a trigger on quotes stamping sync_state.
drop trigger if exists quotes_synced on public.quotes;
drop function if exists public.mark_synced();
drop table if exists public.sync_state;

-- 3. The stored prices, and the old joined view over them.
drop view if exists public.securities_with_quotes;
drop table if exists public.quotes;

-- 4. Columns only the NSE/BSE lists carried. The Upstox master has none of them.
alter table public.securities
  drop column if exists listing_date,
  drop column if exists face_value,
  drop column if exists paid_up_value;
