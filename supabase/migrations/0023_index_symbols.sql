-- The symbol each index trades under (BANKNIFTY, FINNIFTY, MIDCPNIFTY…, else
-- the exchange's own), and whether it has futures and options — the "main"
-- indices the Indices table opens on. Both filled by sync-securities.

alter table public.indices
  add column if not exists symbol text,
  add column if not exists fno boolean not null default false;
