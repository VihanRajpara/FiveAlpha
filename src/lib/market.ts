import type { Candle, Exchange, Quote, Security } from '../types';
import { supabase } from './supabaseClient';
import { instrumentKey } from './upstoxFeed';
import type { Reading } from './signals';

/**
 * The market as the page reads it. Upstox is the only source:
 *
 *   · the list and its slow-moving figures from `securities_with_metrics`,
 *     written daily from the Upstox instrument master by sync-securities;
 *   · prices straight from Upstox, through the upstox-quotes function on load
 *     and on the minute read, and through the live socket (lib/upstoxFeed.ts)
 *     while that is open. Nothing stores a price.
 */

/** PostgREST caps a response at 1000 rows by default, so paginate explicitly. */
const PAGE_SIZE = 1000;

/** Pages requested at once after the first: two round trips for the whole list rather than six. */
const PAGE_CONCURRENCY = 6;

function client() {
  if (!supabase) throw new Error('Supabase is not configured: set VITE_SUPABASE_URL in .env');
  return supabase;
}

/** One row of `securities_with_metrics` (migration 0018). */
interface Row {
  symbol: string;
  name: string;
  series: string;
  isin: string;
  market_lot: number | null;
  exchanges: Exchange[];
  yahoo_ticker: string;
  bse_code: string | null;
  fno: boolean;
  market_cap_cr: number | null;
  monthly_rsi14: number | null;
  roce_pct: number | null;
  /** Upstox's reading for a row Yahoo cannot cover (0020), and the book it came from. */
  reading: (Reading & { key: string }) | null;
}

/**
 * Every row of the view, first page and count together, the rest in parallel.
 * `estimated`, not `exact`: the count only says how many more pages to ask
 * for, and the trailing check covers an estimate that was low.
 */
async function fetchRows(): Promise<Row[]> {
  const page = (from: number) =>
    client()
      .from('securities_with_metrics')
      .select('*', from === 0 ? { count: 'estimated' } : undefined)
      .order('symbol')
      .range(from, from + PAGE_SIZE - 1);

  const first = await page(0);
  if (first.error) throw new Error(`securities_with_metrics: ${first.error.message}`);

  const out = (first.data ?? []) as unknown as Row[];
  if (out.length < PAGE_SIZE) return out;
  const total = first.count ?? 0;

  for (let from = PAGE_SIZE; ; ) {
    const wanted = Math.max(Math.ceil(Math.max(total - from, 0) / PAGE_SIZE), 1);
    const burst = Math.min(wanted, PAGE_CONCURRENCY);
    const pages = await Promise.all(Array.from({ length: burst }, (_, i) => page(from + i * PAGE_SIZE)));

    let full = 0;
    for (const result of pages) {
      if (result.error) throw new Error(`securities_with_metrics: ${result.error.message}`);
      const batch = (result.data ?? []) as unknown as Row[];
      out.push(...batch);
      if (batch.length === PAGE_SIZE) full++;
    }
    from += burst * PAGE_SIZE;
    // A short page anywhere in the burst means the table ended inside it.
    if (full < burst) return out;
  }
}

/**
 * The list, plus a priceless quote per symbol carrying its metrics, so the
 * table can sort and filter on market cap, RSI and ROCE before the first
 * price lands. Prices are merged onto these by `fetchPrices`' caller.
 */
export async function loadMarket(): Promise<{ securities: Security[]; metrics: Quote[] }> {
  const rows = await fetchRows();
  for (const r of rows) {
    const key = r.reading?.key || instrumentKey(r.isin, r.exchanges);
    if (key) instrumentByTicker.set(r.yahoo_ticker, key);
    if (r.reading) storedReadings.set(r.yahoo_ticker, { signal: r.reading.signal, mapo: r.reading.mapo });
  }
  return {
    securities: rows.map((r) => ({
      symbol: r.symbol,
      name: r.name,
      series: r.series,
      isin: r.isin,
      marketLot: r.market_lot,
      exchanges: r.exchanges,
      ticker: r.yahoo_ticker,
      bseCode: r.bse_code,
      fno: r.fno,
    })),
    metrics: rows.map((r) => ({
      symbol: r.symbol,
      price: null,
      previousClose: null,
      change: null,
      changePercent: null,
      updatedAt: null,
      marketCapCr: r.market_cap_cr,
      monthlyRsi14: r.monthly_rsi14,
      rocePct: r.roce_pct,
      fundamentalsUrl: null,
    })),
  };
}

/** One NSE or BSE index (0022). Its price is live, keyed by `key`; its reading is a night old. */
export interface MarketIndex {
  key: string;
  name: string;
  exchange: Exchange;
  /** The F&O symbol where it trades (BANKNIFTY), else the exchange's own (0023). */
  symbol: string | null;
  /** Has index futures and options: the main indices. */
  fno: boolean;
  reading: Reading | null;
}

/**
 * Every index, by name. Each is also registered under its Upstox key the way a
 * share is under its ticker, so the chart, the signal cells, a watchlist and an
 * alert take an index without knowing it is one: the key is its symbol and its
 * ticker, its bars come from Upstox, and its reading is the stored one.
 */
export async function loadIndices(): Promise<MarketIndex[]> {
  const { data, error } = await client().from('indices').select('key, name, exchange, symbol, fno, reading').order('name');
  if (error) throw error;
  const list = (data ?? []) as MarketIndex[];
  for (const i of list) {
    indexSymbols.set(i.key, i.symbol ?? i.name);
    instrumentByTicker.set(i.key, i.key);
    storedReadings.set(i.key, { signal: i.reading?.signal ?? null, mapo: i.reading?.mapo ?? null });
  }
  return list;
}

/** Upstox index keys (`NSE_INDEX|Nifty Bank`) are what a watchlist holds for an index. */
export const isIndexKey = (symbol: string): boolean => symbol.includes('_INDEX|');

const indexSymbols = new Map<string, string>();

/**
 * How a symbol reads on screen: BANKNIFTY for `NSE_INDEX|Nifty Bank`, a share's
 * symbol unchanged. Index symbols are not the identity because four (ENERGY,
 * INFRA, METAL, MID150) are also share symbols.
 */
export const displaySymbol = (symbol: string): string =>
  indexSymbols.get(symbol) ?? (isIndexKey(symbol) ? symbol.slice(symbol.indexOf('|') + 1) : symbol);

/** Yahoo ticker → Upstox instrument key, for the bars Yahoo does not carry. Filled by `loadMarket`. */
export const instrumentByTicker = new Map<string, string>();

/**
 * Readings `sync-technicals?gaps=1` stored for the rows Yahoo has too little
 * for (an old BSE company newly on NSE, an Emerge share). Filled by `loadMarket`;
 * `signals.ts` answers from here before asking Yahoo.
 */
export const storedReadings = new Map<string, Reading>();

const UPSTOX_HISTORY = 'https://api.upstox.com/v3/historical-candle';

/** IST calendar date, which is what Upstox's history paths take. */
const istDate = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);

type UpstoxCandle = [time: string, open: number, high: number, low: number, close: number, volume: number];

async function upstoxCandles(url: string): Promise<UpstoxCandle[]> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Upstox returned ${res.status} for history`);
  return ((await res.json()) as { data?: { candles?: UpstoxCandle[] } }).data?.candles ?? [];
}

/** A candle size on Upstox's history paths. */
export type UpstoxStep = 'days/1' | 'hours/1' | 'minutes/15';

/**
 * Bars from Upstox since `from`, oldest first, up to and including today's
 * forming bar in the session — the same shape Yahoo's chart gives, and like
 * Yahoo's, adjusted for splits and bonuses (RELIANCE's Oct 2024 bonus matches
 * to the paisa). Public, no token, CORS open: the browser asks Upstox directly.
 *
 * A daily bar is dated `2026-11-27`; an intraday one keeps its IST wall-clock
 * start, `2026-11-27T09:15`. One request returns at most a decade of days, a
 * quarter of hours or a month of 15-minute bars, back to 2022 for the last two.
 */
export async function fetchUpstoxBars(key: string, from: Date, step: UpstoxStep = 'days/1'): Promise<Candle[]> {
  const k = encodeURIComponent(key);
  const [past, today] = await Promise.all([
    upstoxCandles(`${UPSTOX_HISTORY}/${k}/${step}/${istDate(new Date())}/${istDate(from)}`),
    upstoxCandles(`${UPSTOX_HISTORY}/intraday/${k}/${step}`).catch(() => []),
  ]);
  const stamp = step === 'days/1' ? 10 : 16;
  const bars = [...past, ...today]
    .map(([time, open, high, low, close, volume]) => ({ date: time.slice(0, stamp), open, high, low, close, volume }))
    .sort((a, b) => a.date.localeCompare(b.date));
  // Intraday's bar can repeat history's last one; the later (fuller) copy wins.
  return bars.filter((b, i) => bars[i + 1]?.date !== b.date);
}

/** One price from upstox-quotes: [instrument key, price, previous close, print time]. */
export type PriceRow = [key: string, price: number | null, previousClose: number | null, at: string | null];

/** Upstox prices for these instrument keys, through the upstox-quotes function. */
export async function fetchPrices(keys: string[]): Promise<PriceRow[]> {
  if (keys.length === 0) return [];
  const { data, error } = await client().functions.invoke<{ quotes?: PriceRow[] }>('upstox-quotes', {
    body: { keys },
  });
  if (error || !data?.quotes) throw error ?? new Error('upstox-quotes returned no prices');
  return data.quotes;
}

/** One price print for a symbol, from either the minute read or the socket. */
export interface Print {
  symbol: string;
  price: number;
  previousClose: number | null;
  at: string | null;
}

/**
 * Prints onto the quotes they belong to. Spread, so the metrics from the list
 * read survive; and never an older print over a newer one, so a minute read
 * that lands after a live tick cannot drag the row back.
 */
export function mergePrints(prev: Map<string, Quote>, prints: Print[]): Map<string, Quote> {
  const next = new Map(prev);
  for (const p of prints) {
    const held = next.get(p.symbol);
    if (held?.updatedAt && p.at && Date.parse(p.at) < Date.parse(held.updatedAt)) continue;
    const previousClose = p.previousClose ?? held?.previousClose ?? null;
    const change = previousClose ? p.price - previousClose : null;
    next.set(p.symbol, {
      ...held,
      symbol: p.symbol,
      price: p.price,
      previousClose,
      change,
      changePercent: change !== null && previousClose ? (change / previousClose) * 100 : null,
      updatedAt: p.at,
    });
  }
  return next;
}

export const EXCHANGE_LABEL: Record<Exchange, string> = {
  NSE: 'National Stock Exchange',
  BSE: 'Bombay Stock Exchange',
};
/**
 * What the `series` column means, for both exchanges.
 *
 * NSE publishes a settlement *series* (EQ/BE/BZ); BSE publishes a settlement
 * *group* (A/B/X/…). They occupy the same column because they answer the same
 * question, but the vocabularies are disjoint — which is why the series filter
 * is built from the data rather than from a fixed list.
 *
 * Only the groups whose meaning is well established are described. The rest get
 * a generic label rather than an invented one: a wrong explanation of a
 * settlement group is worse than none, because it reads as authoritative.
 */
const SERIES_MEANING: Record<string, string> = {
  // NSE settlement series.
  EQ: 'NSE rolling settlement',
  BE: 'NSE trade-to-trade — delivery compulsory',
  BZ: 'NSE trade-to-trade, under surveillance',
  // NSE Emerge, the SME board.
  SM: 'NSE Emerge — SME platform',
  ST: 'NSE Emerge — SME, trade-to-trade',
  SZ: 'NSE Emerge — SME, under surveillance',
  // BSE settlement groups.
  A: 'BSE Group A — rolling settlement, the most actively traded',
  B: 'BSE Group B — rolling settlement',
  T: 'BSE Group T — trade-to-trade, delivery compulsory',
  X: 'BSE Group X — rolling settlement, thinly traded',
  XT: 'BSE Group XT — trade-to-trade',
  Z: 'BSE Group Z — not compliant with the listing agreement',
  M: 'BSE SME platform',
  MT: 'BSE SME platform, trade-to-trade',
  MS: 'BSE SME platform',
  IP: 'BSE startup / innovators platform',
};

export function describeSeries(code: string): string {
  return SERIES_MEANING[code] ?? `BSE settlement group ${code}`;
}

/** NSE's main board first, then Emerge; BSE's groups follow alphabetically. */
const NSE_SERIES_ORDER = ['EQ', 'BE', 'BZ', 'SM', 'ST', 'SZ'];

export function compareSeries(a: string, b: string): number {
  const ia = NSE_SERIES_ORDER.indexOf(a);
  const ib = NSE_SERIES_ORDER.indexOf(b);
  if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  return a.localeCompare(b);
}
