// Mirrors Upstox's NSE and BSE instrument masters into public.securities,
// merged on ISIN into one row per company. Cheap and slow-moving — once a day
// is plenty, since the masters only change on listings, delistings, renames
// and group reclassifications.
//
// Requires migration 0018_upstox_universe.sql for the `fno` column.
import {
  adminClient,
  assertAuthorized,
  CORS_HEADERS,
  fetchBseListings,
  fetchNseListings,
  json,
  mergeListings,
  type BseScrip,
  type IndexRow,
  type SecurityRow,
} from '../_shared/upstream.ts';
import { fetchUpstoxQuotes, loadUpstoxToken, toInstrumentKey } from '../_shared/upstox.ts';

/**
 * Which stored symbols the exchanges have stopped listing — and whether to
 * believe the answer.
 *
 * A pure function with its own check (`scripts/check-metrics.mjs`) because it
 * is the only thing in this project that deletes rows, and the failure it
 * guards against is silent: both upstreams answering 200 with a *truncated*
 * body. The merge would look perfectly successful and propose deleting
 * thousands of live companies.
 *
 * Real delistings arrive a handful at a time, so anything above a few percent
 * of the table is a bad response rather than a bad day on the exchange. The
 * floor of 50 keeps the ceiling workable on a small or freshly seeded table,
 * where 5% would be a couple of rows.
 */
export function planDelistings(
  stored: string[],
  live: Set<string>,
): { gone: string[]; skipped: string | null } {
  const gone = stored.filter((symbol) => !live.has(symbol));
  const ceiling = Math.max(50, Math.floor(stored.length * 0.05));

  if (gone.length > ceiling) {
    return {
      gone: [],
      skipped:
        `${gone.length} rows looked delisted, over the ${ceiling} ceiling — ` +
        'treating that as a truncated upstream response rather than a mass delisting',
    };
  }

  return { gone, skipped: null };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });

  const denied = assertAuthorized(req);
  if (denied) return denied;

  try {
    const now = new Date().toISOString();

    // In turn, not together: each book is ~100 MB parsed, and the pair at once
    // is the one way this outgrows an Edge Function. BSE failing costs the
    // BSE-only rows, not the whole sync.
    const indices: IndexRow[] = [];
    let nse: SecurityRow[];
    try {
      nse = await fetchNseListings(now, indices);
    } catch (err) {
      return json({ error: String(err), stage: 'fetch-nse' }, 502);
    }
    let scrips: BseScrip[] = [];
    let bseError: string | null = null;
    try {
      scrips = await fetchBseListings(indices);
    } catch (err) {
      bseError = String(err);
    }

    const merged = mergeListings(nse, scrips, now);
    if (merged.length === 0) return json({ error: 'Upstox returned an empty NSE master' }, 502);

    const supabase = adminClient();

    // Upstox prices what trades. A row it answers with no price and no trade on
    // record has not traded in years — BSE's suspended XT scrips, wound-up fund
    // plans; 2026-11-29, each one checked had 0 daily bars in five years — so
    // there is no price, chart or signal to show, and it is not listed. A row
    // Upstox did not answer for (a failed batch, no token) stays: no answer is
    // not an answer. An IPO before its first trade joins on the next run.
    await loadUpstoxToken(supabase);
    const keyOf = (r: SecurityRow) => toInstrumentKey(r.isin, r.exchanges);
    const { quotes } = await fetchUpstoxQuotes(merged.map(keyOf).filter((k): k is string => k !== null));
    const rows = merged.filter((r) => {
      const q = quotes.get(keyOf(r) ?? '');
      return !q || q.price !== null || q.priceTime !== null;
    });

    // With BSE unreachable the merge sees no scrips, so every row it produces
    // claims `{NSE}` and a null scrip code. Writing that would demote yesterday's
    // correctly-merged dual listings on nothing more than a timeout — so those
    // two columns are dropped from the payload and whatever is already stored
    // survives. `yahoo_ticker` stays: for an NSE row it is `SYMBOL.NS` either
    // way, and it is NOT NULL with no default, so a newly listed symbol still
    // needs one to insert at all.
    const payload = bseError
      ? rows.map(({ exchanges: _e, bse_code: _b, ...rest }) => rest)
      : rows;

    // Chunked so a single statement never exceeds the request body limit.
    for (let i = 0; i < payload.length; i += 500) {
      const { error } = await supabase
        .from('securities')
        .upsert(payload.slice(i, i + 500), { onConflict: 'symbol' });

      if (error) {
        // PGRST204 on `fno` means the migration hasn't run.
        const missingColumn = /fno/.test(error.message) && /PGRST204|schema cache|column/i.test(error.message);
        return json({
          error: error.message,
          stage: 'upsert',
          hint: missingColumn ? 'Run supabase/migrations/0018_upstox_universe.sql first.' : undefined,
        }, 500);
      }
    }

    // ---------------------------------------------------------------------
    // Companies the exchanges have stopped listing.
    //
    // The upsert above only ever adds and updates, so a delisted company stayed
    // in the table for good — carrying whatever price it had on the day it was
    // last quoted, indistinguishable in the UI from a live one that simply
    // hadn't traded. Measured 2026-08-29: 157 such rows, all of them absent
    // from both exchanges' current lists, the oldest frozen since the first
    // seed on 2026-08-10.
    //
    // `metrics` references `securities(symbol) on delete cascade`, so it
    // cleans up with it. Watchlists deliberately do not — they
    // store a plain `text[]` with no foreign key, so a delisted holding stays
    // in the user's list and simply stops resolving to a row, which is the
    // honest outcome and not this function's business to erase.
    // ---------------------------------------------------------------------
    let delisted = 0;
    let deleteSkipped: string | null = null;

    if (bseError) {
      // Every row the merge produced claims `{NSE}` when BSE is unreachable, so
      // "not in the merged list" would describe all ~2,800 BSE-only companies.
      deleteSkipped = 'BSE list unavailable — cannot tell a delisting from a failed fetch';
    } else {
      const live = new Set(rows.map((r) => r.symbol));

      const stored: string[] = [];
      for (let page = 0; ; page++) {
        const from = page * 1000;
        const { data, error } = await supabase
          .from('securities')
          .select('symbol')
          .order('symbol')
          .range(from, from + 999);
        if (error) return json({ error: error.message, stage: 'read-existing' }, 500);
        const batch = (data ?? []) as { symbol: string }[];
        stored.push(...batch.map((r) => r.symbol));
        if (batch.length < 1000) break;
      }

      const { gone, skipped } = planDelistings(stored, live);
      deleteSkipped = skipped;

      for (let i = 0; i < gone.length; i += 200) {
        const { error } = await supabase
          .from('securities')
          .delete()
          .in('symbol', gone.slice(i, i + 200));
        if (error) return json({ error: error.message, stage: 'delete-delisted' }, 500);
      }
      delisted = gone.length;
    }

    const onBse = rows.filter((r) => r.exchanges.includes('BSE')).length;

    // The indices (0022), then whatever the books no longer list — BSE's only
    // when its book was read. Reported, not fatal: the shares above are written.
    let indexError: string | null = null;
    const { error: upsertIdx } = await supabase
      .from('indices')
      .upsert(indices.map((i) => ({ ...i, updated_at: now })), { onConflict: 'key' });
    if (upsertIdx) indexError = upsertIdx.message;
    else {
      let stale = supabase.from('indices').delete().lt('updated_at', now);
      if (bseError) stale = stale.eq('exchange', 'NSE');
      const { error } = await stale;
      if (error) indexError = error.message;
    }

    return json({
      ok: true,
      securities: rows.length,
      nse: rows.filter((r) => r.exchanges.includes('NSE')).length,
      bse: onBse,
      bseOnly: rows.filter((r) => !r.exchanges.includes('NSE')).length,
      neverTraded: merged.length - rows.length,
      delisted,
      deleteSkipped,
      indices: indices.length,
      indexError,
      // Surfaced rather than thrown: the sync still updated every NSE row.
      bseError,
    });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
