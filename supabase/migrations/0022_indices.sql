-- Every NSE and BSE index, for the Indices section.
--
-- The list comes from the same Upstox instrument masters as the shares
-- (sync-securities, daily). Prices are live from upstox-quotes and the feed,
-- never stored. The signal and MAPO are read from Upstox's daily history once a
-- night by sync-technicals?indices=1: Yahoo carries only a handful of indices,
-- and ~220 history reads is too many for a browser to make on every visit.

create table if not exists public.indices (
  key text primary key,          -- the Upstox instrument key, e.g. NSE_INDEX|Nifty 50
  name text not null,
  exchange text not null check (exchange in ('NSE', 'BSE')),
  reading jsonb,                 -- { signal, mapo } off two years of daily bars
  reading_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.indices enable row level security;

drop policy if exists "public read indices" on public.indices;
create policy "public read indices" on public.indices
  for select to anon, authenticated using (true);

grant select on public.indices to anon, authenticated;

-- 01:45 UTC (07:15 IST): after the list refresh at 01:00, before the gap pass
-- at 02:00, so the two never share Upstox's per-minute history budget.
select cron.unschedule(jobname) from cron.job where jobname = 'nse-sync-index-readings';

select cron.schedule(
  'nse-sync-index-readings', '45 1 * * *',
  $$ select private.invoke_sync('sync-technicals', '?indices=1'); $$
);
