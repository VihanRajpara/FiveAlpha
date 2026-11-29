// Fills public.metrics.monthly_rsi14 for the whole universe.
//
// The RSI(M) column used to be a by-product of a screen run: `useScreen` fetched
// monthly bars for the rows a run reached, and every other row rendered an em
// dash forever. The figure is not expensive, it is just too slow to do in a
// browser on every page load — 5,229 symbols at 20 per spark request is ~260
// requests. Once a night on a server it is a rounding error, and the column is
// then populated for every row before anyone clicks anything.
//
// Monthly closes change meaningfully once a month, so a nightly pass is already
// far more often than the data moves.
//
// `?gaps=1` is a second pass for the rows Yahoo cannot cover: fewer than 16
// monthly bars, or none at all. Mostly old BSE companies newly listed on NSE
// (Yahoo's .NS series starts at the NSE listing; Upstox's BSE book goes back
// decades), NSE Emerge shares Yahoo does not carry, and thin scrips whose
// monthly bars Yahoo drops. For those it reads Upstox's daily history and stores
// RSI, the UT Bot signal and MAPO — the reading the browser would otherwise
// compute from Yahoo and cannot. Scheduled after the Yahoo pass (0020).
//
// `?indices=1` does the same for every NSE and BSE index (0022): Yahoo carries
// only a handful, so their signal and MAPO are read from Upstox once a night.
import {
  adminClient,
  assertAuthorized,
  chunk,
  CORS_HEADERS,
  json,
  mapPool,
  toNseTicker,
} from '../_shared/upstream.ts';
import { fetchMonthlyCloses, MIN_RSI_BARS, rsi, SPARK_BATCH_SIZE } from '../_shared/yahoo.ts';
import { cleanBars, latestSignal, monthlyCloses, UT_BOT, type Candle } from '../_shared/utbot.ts';
import { mapo } from '../_shared/mapo.ts';
import { fetchUpstoxDailyBars, hasUpstox, loadUpstoxToken } from '../_shared/upstox.ts';

/**
 * Spark tolerates this comfortably — measured at 24 in flight from a browser in
 * src/hooks/useScreen.ts with no non-200s. Eight here because an Edge Function
 * has a wall-clock budget and no user watching a progress bar: finishing inside
 * the invocation matters more than finishing fast.
 */
const CONCURRENCY = 8;

/**
 * Symbols per invocation, oldest reading first.
 *
 * The whole universe fits in one pass today (~260 requests at 20 symbols), but
 * the cap is here so the function has a bounded cost as the list grows and so a
 * partial run still makes progress rather than timing out having written
 * nothing. `rsi_at nulls first` means a never-computed symbol always outranks a
 * stale one.
 */
const BATCH_LIMIT = 6000;

/**
 * Gap rows per invocation, and how many Upstox reads in flight.
 *
 * Upstox allows 50 history requests a second, 500 a minute and 2,000 per 30
 * minutes per account. A run is one request per row (two for a young dual
 * listing), so 150 rows is at most 300 — under the minute limit even if it
 * finished inside one — and the 10-minute schedule is at most 900 per 30
 * minutes. Three in flight keeps well under 50 a second.
 */
const GAP_LIMIT = 150;
const GAP_CONCURRENCY = 3;

const istDate = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);

type MetricsCell = { bars: number | null; reading_at: string | null };
/** One-to-one, so PostgREST embeds an object; an array is tolerated too. */
const one = (m: MetricsCell | MetricsCell[] | null) => (Array.isArray(m) ? m[0] : m) ?? null;

async function fillGaps(supabase: ReturnType<typeof adminClient>): Promise<Response> {
  await loadUpstoxToken(supabase);
  if (!hasUpstox()) {
    return json({ error: "No Upstox token — select public.upstox_token_set('...')" }, 503);
  }

  const candidates: { symbol: string; isin: string | null; exchanges: string[] | null; metrics: MetricsCell | MetricsCell[] | null }[] = [];
  for (let page = 0; ; page++) {
    const from = page * 1000;
    const { data, error } = await supabase
      .from('securities')
      .select('symbol, isin, exchanges, metrics(bars, reading_at)')
      .order('symbol')
      .range(from, from + 999);
    if (error) return json({ error: error.message, stage: 'read-symbols' }, 500);
    candidates.push(...((data ?? []) as typeof candidates));
    if ((data ?? []).length < 1000) break;
  }

  // A gap: Yahoo gave too little, or this pass already owns the row (a stored
  // reading, which the Yahoo pass clears once Yahoo has enough). Once a day.
  const today = istDate(new Date());
  const gaps = candidates.filter((c) => {
    if (!/^IN[A-Z0-9]{10}$/.test(c.isin ?? '')) return false;
    const m = one(c.metrics);
    const gap = !m || m.bars === null || m.bars < MIN_RSI_BARS || m.reading_at !== null;
    return gap && !(m?.reading_at && istDate(new Date(m.reading_at)) === today);
  });
  const queue = gaps
    .sort((a, b) => (one(a.metrics)?.reading_at ?? '').localeCompare(one(b.metrics)?.reading_at ?? ''))
    .slice(0, GAP_LIMIT);

  const now = new Date();
  const twoYearsAgo = istDate(new Date(now.getTime() - 730 * 86_400_000));
  let refused = 0;

  const rows = (
    await mapPool(queue, GAP_CONCURRENCY, async (c) => {
      // BSE first where listed: an old company newly on NSE has decades there.
      const keys = [
        ...(c.exchanges?.includes('BSE') ? [`BSE_EQ|${c.isin}`] : []),
        ...(c.exchanges?.includes('NSE') ? [`NSE_EQ|${c.isin}`] : []),
      ];
      let best: Candle[] = [];
      let key = '';
      let answered = false;
      for (const k of keys) {
        const bars = await fetchUpstoxDailyBars(k);
        if (bars) answered = true;
        if (bars && bars.length > best.length) {
          best = bars;
          key = k;
        }
        if (monthlyCloses(best).length >= MIN_RSI_BARS) break;
      }
      // A refusal is not "no history": leave the row for the next run.
      if (!answered) {
        refused++;
        return null;
      }
      const monthly = monthlyCloses(best);
      const recent = best.filter((b) => b.date >= twoYearsAgo);
      return {
        symbol: c.symbol,
        monthly_rsi14: monthly.length >= MIN_RSI_BARS ? rsi(monthly) : null,
        bars: monthly.length,
        rsi_at: now.toISOString(),
        // The browser's reading, computed the way src/lib/signals.ts does it,
        // plus the book it came from so the chart can draw the same series.
        reading: recent.length
          ? {
            signal: latestSignal(recent, UT_BOT, false),
            mapo: mapo(cleanBars(recent).map((b) => b.close as number)),
            key,
          }
          : null,
        reading_at: now.toISOString(),
      };
    })
  ).filter((r) => r !== null);

  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await supabase.from('metrics').upsert(rows.slice(i, i + 500), { onConflict: 'symbol' });
    if (error) return json({ error: error.message, stage: 'upsert-gaps' }, 500);
  }

  return json({
    ok: true,
    mode: 'gaps',
    gaps: gaps.length,
    queued: queue.length,
    filled: rows.length,
    withRsi: rows.filter((r) => r.monthly_rsi14 !== null).length,
    withSignal: rows.filter((r) => r.reading?.signal).length,
    refused,
  });
}

async function readIndices(supabase: ReturnType<typeof adminClient>): Promise<Response> {
  await loadUpstoxToken(supabase);
  if (!hasUpstox()) {
    return json({ error: "No Upstox token — select public.upstox_token_set('...')" }, 503);
  }
  const { data, error } = await supabase.from('indices').select('key, name, exchange');
  if (error) return json({ error: error.message, stage: 'read-indices' }, 500);

  // ~220 requests, one per index: under Upstox's 500 a minute even if they all
  // landed inside one, and an hour clear of the gap pass's own budget.
  const now = new Date().toISOString();
  let refused = 0;
  const rows = (
    await mapPool(data ?? [], GAP_CONCURRENCY, async (i: { key: string; name: string; exchange: string }) => {
      const bars = await fetchUpstoxDailyBars(i.key, 2);
      if (!bars) {
        refused++;
        return null;
      }
      // Whole rows: an upsert checks NOT NULL on the row it would insert.
      return {
        ...i,
        reading: bars.length
          ? { signal: latestSignal(bars, UT_BOT, false), mapo: mapo(cleanBars(bars).map((b) => b.close as number)) }
          : null,
        reading_at: now,
      };
    })
  ).filter((r) => r !== null);

  const { error: upsertError } = await supabase.from('indices').upsert(rows, { onConflict: 'key' });
  if (upsertError) return json({ error: upsertError.message, stage: 'upsert-indices' }, 500);

  return json({
    ok: true,
    mode: 'indices',
    indices: (data ?? []).length,
    read: rows.length,
    withSignal: rows.filter((r) => r.reading?.signal).length,
    refused,
  });
}

interface MetricRow {
  symbol: string;
  monthly_rsi14: number | null;
  bars: number;
  rsi_at: string;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });

  const denied = assertAuthorized(req);
  if (denied) return denied;

  try {
    const supabase = adminClient();
    const params = new URL(req.url).searchParams;
    if (params.has('gaps')) return await fillGaps(supabase);
    if (params.has('indices')) return await readIndices(supabase);

    const targets: { symbol: string; ticker: string }[] = [];
    for (let page = 0; targets.length < BATCH_LIMIT; page++) {
      const from = page * 1000;
      const { data, error } = await supabase
        .from('securities')
        .select('symbol, yahoo_ticker')
        .order('symbol')
        .range(from, from + 999);
      if (error) return json({ error: error.message, stage: 'read-symbols' }, 500);
      const batch = (data ?? []) as { symbol: string; yahoo_ticker?: string | null }[];
      targets.push(
        ...batch.map((r) => ({ symbol: r.symbol, ticker: r.yahoo_ticker || toNseTicker(r.symbol) })),
      );
      if (batch.length < 1000) break;
    }

    if (targets.length === 0) {
      return json({ error: 'securities is empty — run sync-securities first' }, 409);
    }

    const now = new Date().toISOString();
    let failedBatches = 0;
    let unreachable = 0;

    const batches = await mapPool(
      chunk(targets, SPARK_BATCH_SIZE),
      CONCURRENCY,
      async (batch): Promise<MetricRow[]> => {
        try {
          const closes = await fetchMonthlyCloses(batch.map((t) => t.ticker));

          const rows: MetricRow[] = [];
          for (const { symbol, ticker } of batch) {
            const series = closes.get(ticker);
            // Yahoo carries no history at all for a lot of thin BSE scrips.
            // Writing a null RSI for them would be honest but pointless — the
            // row already renders an em dash without one, and skipping keeps the
            // table to symbols something is actually known about.
            if (!series || series.length === 0) {
              unreachable++;
              continue;
            }
            rows.push({
              symbol,
              // Short histories get a null rather than a reading computed over
              // too few bars: an RSI off six months of data is a number, not an
              // answer, and the screens read null as "cannot judge".
              monthly_rsi14: series.length >= MIN_RSI_BARS ? rsi(series) : null,
              bars: series.length,
              rsi_at: now,
            });
          }
          return rows;
        } catch (err) {
          failedBatches++;
          console.warn(`Monthly batch of ${batch.length} failed`, err);
          return [];
        }
      },
    );

    const rows = batches.flat();

    // Only rows Yahoo covers in full, and any reading the gap pass stored for
    // them is cleared: the browser reads those from Yahoo itself. A short row is
    // the gap pass's to write — writing Yahoo's null RSI here would blank the
    // one it stored from Upstox's longer book.
    const full = rows
      .filter((r) => r.bars >= MIN_RSI_BARS)
      .map((r) => ({ ...r, reading: null, reading_at: null }));
    for (let i = 0; i < full.length; i += 500) {
      const { error } = await supabase
        .from('metrics')
        .upsert(full.slice(i, i + 500), { onConflict: 'symbol' });
      if (error) return json({ error: error.message, stage: 'upsert' }, 500);
    }

    return json({
      ok: true,
      requested: targets.length,
      computed: rows.length,
      short: rows.length - full.length,
      withReading: rows.filter((r) => r.monthly_rsi14 !== null).length,
      unreachable,
      failedBatches,
    });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
