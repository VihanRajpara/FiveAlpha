import type { Candle } from '../types';
import { dayCache } from './dayCache';
import { createGate, isMarketOpen } from './format';
import { instrumentByTicker, fetchUpstoxBars, storedReadings, type UpstoxStep } from './market';
import { fetchYahooBars, isUnknownTicker } from './yahooCandles';
import {
  cleanBars,
  latestSignal,
  runUtBot,
  UT_BOT,
  type Flip,
  type Signal,
} from '../../supabase/functions/_shared/utbot.ts';
import {
  mapo,
  mapoSeries,
  MAPO_HIGH,
  MAPO_LOW,
  MAPO_MID,
  type Mapo,
} from '../../supabase/functions/_shared/mapo.ts';

/**
 * The signal arithmetic itself lives under `supabase/functions/`, so that the
 * Edge Function that sends the alerts and the column that draws them are the
 * same code rather than two transcriptions of it. Re-exported here so that no
 * consumer's import had to change: everything still comes from `lib/signals`.
 *
 * `allowImportingTsExtensions` is already on in tsconfig.json, and the
 * `"exclude": ["supabase"]` line does not block this — exclude limits globbing,
 * not files pulled in by an import.
 */
export * from '../../supabase/functions/_shared/utbot.ts';
export * from '../../supabase/functions/_shared/mapo.ts';

/**
 * Two years of daily bars, set by measurement rather than by taste.
 *
 * A 6×ATR(1) stop is roughly a tenth of the price wide, so this rule flips
 * about **5 times a year** per name — and `history` needs `MIN_TRADES` closed
 * round trips, which is four flips. Over nineteen NSE large- and mid-caps a one
 * year window left **6 of 19** with no track record at all (one name flipped
 * once); two years leaves none.
 *
 * It is the same single Yahoo request either way — the window is a query
 * parameter — so the cost is response size, not round trips. The measurement
 * that first said a year was enough was taken before `cleanBars` learned to
 * drop Yahoo's holiday bars, and was counting phantom flips.
 */
const RANGE = '2y';

/** How far back `history` looks, for the places that have to say so. */
export const SIGNAL_RANGE_LABEL = '2y';
const INTERVAL = '1d';

/**
 * How far the current price has travelled since the flip, in percent.
 *
 * Signed the same way for both sides: positive means the price is above where
 * the signal fired. On a BUY that is the move you missed; on a SELL it is the
 * move that went against it. Not folded into the side, because "which way did
 * it go" is the question being asked and the badge next to it already says
 * which side it is.
 */
export function signalGapPct(
  signal: Signal,
  price: number | null | undefined,
): number | null {
  if (price === null || price === undefined || !signal.price) return null;
  return ((price - signal.price) / signal.price) * 100;
}

/**
 * Room left before the study flips back, in percent of the current price.
 *
 * Signed by side rather than by direction: positive is always cushion, negative
 * always means price has already crossed back and the flip is about to be
 * replaced. Unlike `signalGapPct` this is a statement about risk now, not about
 * what happened since, which is why the two are separate numbers.
 */
export function stopDistancePct(
  signal: Signal,
  price: number | null | undefined,
): number | null {
  if (price === null || price === undefined || !price || !signal.stop) return null;
  const away = signal.side === 'BUY' ? price - signal.stop : signal.stop - price;
  return (away / price) * 100;
}

/**
 * A gap, as it is printed everywhere it appears.
 *
 * One decimal, not two: a day's change is ±3% and wants the precision, while a
 * gap since the signal routinely runs past ±80%, where the second decimal is
 * noise in a column meant to be skimmed.
 */
export const formatGap = (pct: number) => `${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(1)}%`;

/** The score as a word, for the places a bare number would need a legend. */
export const scoreLabel = (score: number) =>
  score >= 75 ? 'Strong' : score >= 60 ? 'Good' : score >= 40 ? 'Mixed' : 'Weak';

/** Filter presets: bars since the flip, at most. */
export const SIGNAL_AGE_MAX: Record<string, number> = { '5': 5, '10': 10, '20': 20, '60': 60 };

/** Filter presets: where the price now sits relative to the signal, `[min, max)`. */
export const SIGNAL_GAP_BANDS: Record<string, [number, number]> = {
  BELOW: [-Infinity, 0],
  '0_5': [0, 5],
  '5_15': [5, 15],
  '15': [15, Infinity],
};

/**
 * How many rows may be judged on their signals at once.
 *
 * A signal is one chart request per symbol, so filtering or sorting on one has
 * to fetch the whole list rather than the page on screen — see `useSignals`.
 * This used to be 400, which disabled the signal columns on every view wider
 * than a screen's shortlist — including "All", where sorting by Gap is the
 * obvious thing to want and the control was simply grey.
 *
 * Three things make the whole list affordable, and none of them were true when
 * the number was set:
 *   · Nothing runs until the user sorts or filters on a signal column. The
 *     default order is by symbol and costs no request at all.
 *   · Answers are kept for the trading day (`store` below) and the proxy caches
 *     upstream on top of that, so a full pass is paid once a day, not per sort.
 *   · `createGate(8)` holds it to eight in flight however long the list is, and
 *     the table re-sorts as answers land rather than waiting for the last one.
 *
 * So the cap is now the whole universe rather than a shortlist: it exists to
 * stop an unbounded list, not to stop a large one. It is still a real fetch —
 * a full pass over both exchanges is thousands of requests and some of them
 * will fail — which is why `useSignals` counts what it could not read and the
 * bar says so.
 */
export const SIGNAL_FILTER_MAX = 6000;

/** Filter presets: minimum `score`. */
export const SIGNAL_SCORE_MIN: Record<string, number> = { '60': 60, '75': 75 };

/** The signal filters. `'ALL'` in any slot means "don't filter on this". */
export interface SignalFilter {
  /** `'BUY'`, `'SELL'` or `'ALL'`. */
  side: string;
  /** A key of `SIGNAL_AGE_MAX`, or `'ALL'`. */
  age: string;
  /** A key of `SIGNAL_GAP_BANDS`, or `'ALL'`. */
  gap: string;
  /** A key of `SIGNAL_SCORE_MIN`, or `'ALL'`. Absent counts as `'ALL'`. */
  score?: string;
  /** A key of `MAPO_BANDS`, or `'ALL'`. Absent counts as `'ALL'`. */
  mapo?: string;
}

/** True when nothing in the filter would reject anything. */
export const signalFilterIsEmpty = (f: SignalFilter) =>
  f.side === 'ALL' &&
  f.age === 'ALL' &&
  f.gap === 'ALL' &&
  (f.score ?? 'ALL') === 'ALL' &&
  (f.mapo ?? 'ALL') === 'ALL';

/**
 * Does one row pass the side, age, gap, score and MAPO filters?
 *
 * A row with no reading — never fetched, or a history too short for one — fails
 * any active filter rather than passing it. Filtering is asking for rows that
 * say something, and a row with nothing to say is not an answer.
 *
 * The MAPO band is tested **before** the flip is required, because the two are
 * independent: a name that has not crossed its trailing stop in two years still
 * has an oscillator reading, and filtering on breadth alone must not silently
 * drop it for lacking a signal it was never asked about.
 */
export function matchesSignalFilter(
  signal: Signal | null | undefined,
  price: number | null | undefined,
  filter: SignalFilter,
  mapoReading?: Mapo | null,
): boolean {
  if (signalFilterIsEmpty(filter)) return true;

  const mapoBand = filter.mapo ? MAPO_BANDS[filter.mapo] : undefined;
  if (mapoBand && (!mapoReading || mapoReading.above < mapoBand[0] || mapoReading.above >= mapoBand[1])) {
    return false;
  }

  // Everything below is a property of the flip, so past here one is required.
  const wantsSignal =
    filter.side !== 'ALL' ||
    filter.age !== 'ALL' ||
    filter.gap !== 'ALL' ||
    (filter.score ?? 'ALL') !== 'ALL';
  if (!wantsSignal) return true;
  if (!signal) return false;

  if (filter.side !== 'ALL' && signal.side !== filter.side) return false;

  const maxAge = SIGNAL_AGE_MAX[filter.age];
  if (maxAge !== undefined && signal.age > maxAge) return false;

  const minScore = filter.score ? SIGNAL_SCORE_MIN[filter.score] : undefined;
  if (minScore !== undefined && signal.score < minScore) return false;

  const band = SIGNAL_GAP_BANDS[filter.gap];
  if (band) {
    const pct = signalGapPct(signal, price);
    if (pct === null || pct < band[0] || pct >= band[1]) return false;
  }

  return true;
}

/** Filter presets on `above`, `[min, max)`, cut at the script's own levels. */
export const MAPO_BANDS: Record<string, [number, number]> = {
  HIGH: [MAPO_HIGH, Infinity],
  UPPER: [MAPO_MID, MAPO_HIGH],
  LOWER: [MAPO_LOW, MAPO_MID],
  LOW: [-Infinity, MAPO_LOW],
};

/**
 * Everything computed from one symbol's bars, cached as a unit.
 *
 * MAPO does not depend on the UT Bot having flipped, so it cannot live inside
 * `Signal`: a name with no crossing in two years still has a breadth reading,
 * and burying it in a nullable signal would hide it. They share a record
 * because they share the request, and because caching them apart would let the
 * two halves of one answer expire at different moments.
 */
export interface Reading {
  signal: Signal | null;
  mapo: Mapo | null;
}

/**
 * One chart request per symbol, kept for the trading day.
 *
 * Requested per visible cell rather than per row in the table, so a page of 50
 * costs 50 requests and scrolling back costs none. The gate is what stops a
 * fast scroll opening a hundred sockets at Yahoo at once.
 *
 * Stored as a positional tuple: ~2,400 of these share a 5 MB localStorage quota
 * with the screen's own caches, and the field names cost more than the numbers.
 */
/**
 * The discontinued rule's store, deleted on load.
 *
 * `utbot-v2` is a new key because every entry the old one holds was produced by
 * the pre-source rule — HMA as the source, the parameters the wrong way round —
 * and a rename retires them at once, where bumping `VERSION` in dayCache.ts is
 * global and would also throw away the thirty-day fundamentals cache at 1.2s a
 * row to refill.
 *
 * But a renamed store is only unread, not gone: ~2,400 dead signals would sit in
 * a 5 MB quota shared with the screen's caches until the browser was cleared,
 * and nothing would ever collect them. The old rule is discontinued, so its
 * entries go with it.
 */
try {
  localStorage.removeItem('fivealpha:utbot:v4');
} catch {
  // Private mode, storage disabled, quota games — nothing to clean up then.
}

const store = dayCache<Reading>('utbot-v2', {
  // A pair, so the outer length is also the version check: every entry written
  // before MAPO existed is a bare tuple or a 0 and is rejected below rather
  // than read back as a reading with no oscillator in it.
  encode: ({ signal: s, mapo: m }) => [
    s === null
      ? 0
      : [
          s.side === 'BUY' ? 1 : -1,
          s.price,
          s.date,
          s.age,
          s.stop,
          s.trend,
          s.volumeRatio,
          s.turnover,
          s.history ? [s.history.trades, s.history.wins, s.history.avgPct] : 0,
          s.score,
        ],
    m === null ? 0 : [m.above, m.proximity],
  ],
  decode: (stored) => {
    if (!Array.isArray(stored) || stored.length !== 2) return undefined;
    const [raw, rawMapo] = stored;

    const mapoPart: Mapo | null =
      rawMapo === 0
        ? null
        : Array.isArray(rawMapo) && rawMapo.length === 2
          ? { above: rawMapo[0] as number, proximity: rawMapo[1] as number }
          : (undefined as unknown as Mapo);
    if (mapoPart === undefined) return undefined;

    if (raw === 0) return { signal: null, mapo: mapoPart };
    // Length is the version check: an entry written before the context existed
    // is rejected and refetched rather than read as a signal with no stop.
    if (!Array.isArray(raw) || raw.length !== 10) return undefined;
    const [side, price, date, age, stop, trend, volumeRatio, turnover, history, score] = raw as [
      number,
      number,
      string,
      number,
      number,
      1 | 0 | -1,
      number | null,
      number | null,
      [number, number, number] | 0,
      number,
    ];
    return {
      signal: {
        side: side === 1 ? 'BUY' : 'SELL',
        price,
        date,
        age,
        stop,
        trend,
        volumeRatio,
        turnover,
        history: Array.isArray(history)
          ? { trades: history[0], wins: history[1], avgPct: history[2] }
          : null,
        // Never stored — see `fetchReading`, which does not cache one.
        provisional: false,
        score,
      },
      mapo: mapoPart,
    };
  },
});

/**
 * The chart's bars: Yahoo's, or Upstox's for a symbol Yahoo does not carry
 * (NSE Emerge, many BSE-only scrips). Only on Yahoo's "no such symbol": a 429
 * or a 5xx is about the request, and sending Upstox the same burst helps nobody.
 *
 * The chart only, one drawer at a time — never the table's sweep. Upstox allows
 * 50 history requests a second and 2,000 per 30 minutes, per caller, and
 * suspends a caller who keeps going over (measured 2026-11-29: blocked after
 * ~256 requests at 148/s, still blocked minutes later). A sweep over a few
 * hundred Yahoo-missing rows would get the person's own address shut out.
 */
async function chartBars(ticker: string, range: string): Promise<Candle[]> {
  const from = monthsAgo(parseInt(range, 10) * 12);
  // A row the server read from Upstox: draw the same book its reading came from.
  const stored = instrumentByTicker.get(ticker);
  if (stored && storedReadings.has(ticker)) return fetchUpstoxBars(stored, from);
  try {
    return await fetchYahooBars(ticker, range, INTERVAL);
  } catch (err) {
    const key = instrumentByTicker.get(ticker);
    if (!key || !isUnknownTicker(ticker)) throw err;
    return fetchUpstoxBars(key, from);
  }
}

/** A day inside `n` months back, so the span stays within what one request may ask for. */
function monthsAgo(n: number): Date {
  const d = new Date();
  d.setMonth(d.getMonth() - n);
  d.setDate(d.getDate() + 1);
  return d;
}

/** The chart's candle size. The intraday two are for indices, from Upstox. */
export type ChartInterval = '1d' | '1h' | '15m';

/**
 * How far back each intraday size reads: all one Upstox request returns, a
 * quarter of hourly bars (~420) and a month of 15-minute ones (~480). Enough to
 * warm both studies before the window shown, as five years does for the daily.
 */
const INTRADAY: Record<Exclude<ChartInterval, '1d'>, { step: UpstoxStep; months: number }> = {
  '1h': { step: 'hours/1', months: 3 },
  '15m': { step: 'minutes/15', months: 1 },
};

const gate = createGate(8);
const inflight = new Map<string, Promise<Reading>>();

/** A cached answer if there is one, without starting a fetch. */
export const peekReading = (ticker: string): Reading | undefined =>
  storedReadings.get(ticker) ?? store.get(ticker);

/** The flip alone, for the callers that only want that. */
export const peekSignal = (ticker: string): Signal | null | undefined => peekReading(ticker)?.signal;

/** The oscillator alone. Present even where there is no flip to show. */
export const peekMapo = (ticker: string): Mapo | null | undefined => peekReading(ticker)?.mapo;

export function fetchReading(ticker: string): Promise<Reading> {
  const cached = peekReading(ticker);
  if (cached !== undefined) return Promise.resolve(cached);

  const hit = inflight.get(ticker);
  if (hit) return hit;

  const pending = gate(() => fetchYahooBars(ticker, RANGE, INTERVAL))
    .then((bars) => {
      const signal = latestSignal(bars, UT_BOT, isMarketOpen());
      const reading: Reading = { signal, mapo: mapo(cleanBars(bars).map((b) => b.close as number)) };
      // A flip on a bar that is still trading is the one answer here that is
      // not settled for the day: it can be gone by the close. Caching it would
      // freeze a maybe into a verdict until midnight — and MAPO reads the same
      // unfinished close, so the pair is withheld together or not at all.
      if (!signal?.provisional) store.set(ticker, reading);
      inflight.delete(ticker);
      return reading;
    })
    // A failed request is not an answer — drop it so the next look retries.
    .catch((err) => {
      inflight.delete(ticker);
      throw err;
    });

  inflight.set(ticker, pending);
  return pending;
}

/* ---------- the chart's series ---------------------------------------- */

/**
 * How much history the chart computes over, regardless of what it displays.
 *
 * Both studies need a run-up before they produce anything — the ATR needs its
 * period, and the fan needs `maxLength + smooth - 1` bars, about five months of
 * dailies. Computing over the visible window instead would leave the 1M view
 * with no oscillator at all and a trailing stop seeded from nothing.
 *
 * Daily, and never weekly, because that is the interval the table's own signal
 * is calibrated on (see RANGE/INTERVAL above). A chart drawing weekly-derived
 * studies beside a column showing daily-derived ones would be two different
 * answers to the same question.
 */
const CHART_RANGE = '5y';

export interface ChartData {
  bars: Candle[];
  /** UT Bot trailing stop at every bar, aligned by index. */
  stop: (number | null)[];
  /** Both MAPO outputs at every bar, aligned by index. */
  mapo: (Mapo | null)[];
  /**
   * Every crossing in the full history.
   *
   * Carried rather than recomputed by the chart, because the trailing stop is
   * path-dependent: run the rule over a one-month slice and it starts from a
   * stop seeded at zero, so the flips it reports near the left edge are ones
   * that never happened. These are the flips of the whole series, filtered to
   * the window by date.
   */
  flips: Flip[];
}

/**
 * Trading sessions per display window. `null` means the whole history. Sessions
 * rather than bars, so one rule windows every candle size: a daily bar is a
 * session, and an intraday window starts at a session's open.
 */
export const CHART_WINDOW: Record<string, number | null> = {
  '1d': 1,
  '5d': 5,
  '1mo': 22,
  '3mo': 63,
  '6mo': 126,
  '1y': 252,
  '5y': null,
};

const chartStore = new Map<string, ChartData>();
const chartInflight = new Map<string, Promise<ChartData>>();

/**
 * Five years of dailies with both studies computed over all of it, once.
 *
 * Cached per ticker and keyed on nothing else, which is what lets the range
 * buttons re-window instantly instead of firing a request each: the old chart
 * refetched on every press, and three of the four presses were asking for a
 * subset of what it already had.
 *
 * Only drawers that have been opened land in here, so the map stays small — this
 * is deliberately not the `store` above, which holds a reading for every ticker
 * in the table and would grow by a thousand bars each if it held these.
 */
export function fetchChartSeries(ticker: string, interval: ChartInterval = '1d'): Promise<ChartData> {
  const id = interval === '1d' ? ticker : `${ticker}@${interval}`;
  const cached = chartStore.get(id);
  if (cached) return Promise.resolve(cached);

  const hit = chartInflight.get(id);
  if (hit) return hit;

  const intraday = interval === '1d' ? null : INTRADAY[interval];
  const pending = gate(() =>
    intraday
      ? fetchUpstoxBars(instrumentByTicker.get(ticker) ?? ticker, monthsAgo(intraday.months), intraday.step)
      : chartBars(ticker, CHART_RANGE),
  )
    .then((raw) => {
      const bars = cleanBars(raw);
      const run = runUtBot(bars);
      const data: ChartData = {
        bars,
        stop: run.stops,
        flips: run.flips,
        mapo: mapoSeries(bars.map((b) => b.close as number)),
      };
      chartStore.set(id, data);
      chartInflight.delete(id);
      return data;
    })
    .catch((err) => {
      chartInflight.delete(id);
      throw err;
    });

  chartInflight.set(id, pending);
  return pending;
}

/** The tail of a computed series — the display window, studies already warm. */
export function windowChart(data: ChartData, range: string): ChartData {
  const take = CHART_WINDOW[range] ?? null;
  if (take === null) return data;
  // Back from the end to the first bar of the `take`-th session.
  let from = data.bars.length;
  for (let seen = 0, day = ''; from > 0; from--) {
    const d = data.bars[from - 1].date.slice(0, 10);
    if (d === day) continue;
    if (seen === take) break;
    seen++;
    day = d;
  }
  if (from === 0) return data;
  // By index for the aligned series, by date for the flips — their `index`
  // points into the full history and would be meaningless after a slice.
  const firstDate = data.bars[from].date;
  return {
    bars: data.bars.slice(from),
    stop: data.stop.slice(from),
    mapo: data.mapo.slice(from),
    flips: data.flips.filter((f) => f.date >= firstDate),
  };
}

/** Back-compat for callers that only care about the flip. */
export const fetchSignal = (ticker: string): Promise<Signal | null> =>
  fetchReading(ticker).then((r) => r.signal);

