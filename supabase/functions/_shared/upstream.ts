// The Upstox instrument master, and the helpers the list sync merges it with.
// Deno runtime (Supabase Edge Functions).
//
// The request plumbing every function needs — `adminClient`, `assertAuthorized`,
// `json`, `fetchWithTimeout`, `BROWSER_UA`, `CORS_HEADERS` — lives in ./edge.ts
// and is re-exported here unchanged, so importing from either is the same thing.
import { fetchWithTimeout } from './edge.ts';

export {
  adminClient,
  assertAuthorized,
  BROWSER_UA,
  CORS_HEADERS,
  fetchWithTimeout,
  json,
} from './edge.ts';

/** Yahoo answers 400 if a spark request carries more than 20 tickers. */
export const SPARK_BATCH_SIZE = 20;

export function toNseTicker(symbol: string): string {
  return `${symbol}.NS`;
}

/**
 * Yahoo keys BSE listings on the alphabetic scrip id (`TANFACIND.BO`), not the
 * numeric scrip code — recent listings are unreachable by code.
 */
export function toBseTicker(scripId: string): string {
  return `${scripId}.BO`;
}

/** A row of public.securities, as written by the syncs. */
export interface SecurityRow {
  symbol: string;
  name: string;
  series: string;
  isin: string;
  market_lot: number | null;
  exchanges: string[];
  yahoo_ticker: string;
  bse_code: string | null;
  /** Stock futures are listed on it (NSE F&O). */
  fno: boolean;
  updated_at: string;
}

export interface BseScrip {
  code: string;
  id: string;
  name: string;
  isin: string;
  group: string;
  lot: number | null;
}

/**
 * BSE ships a couple of placeholder rows whose ISIN is the literal "NA". Joining
 * on that would merge two unrelated companies, so only a well-formed 12-character
 * identifier counts.
 */
function isUsableIsin(value: string): boolean {
  return /^[A-Za-z0-9]{12}$/.test(value);
}

// ---------------------------------------------------------------------------
// Upstox instrument master
//
// Each exchange's whole book as Upstox publishes it daily: ~42 MB of JSON for
// NSE (every segment) and ~12 MB for BSE, ~3 MB gzipped. Measured 2026-11-29:
// both parse in ~0.4 s and ~100 MB, inside an Edge Function's limits, and the
// shares they yield match the old NSE + BSE lists on 5,712 of 5,819 ISINs. ETFs
// and fund units (INF…) are listed too, as one row each across both books.
// ---------------------------------------------------------------------------

const MASTER_URL = (exchange: 'NSE' | 'BSE') =>
  `https://assets.upstox.com/market-quote/instruments/exchange/${exchange}.json.gz`;

/** NSE series that are company shares: main board EQ/BE/BZ, Emerge SM/ST/SZ. The rest of NSE_EQ is debt. */
const NSE_SERIES = new Set(['EQ', 'BE', 'BZ', 'SM', 'ST', 'SZ']);

/** BSE groups that are debt rather than shares: fixed income, G-secs, IF. */
const BSE_DEBT = new Set(['F', 'G', 'IF']);

interface Instrument {
  segment: string;
  instrument_key: string;
  instrument_type: string;
  isin?: string;
  trading_symbol: string;
  name: string;
  short_name?: string;
  exchange_token: string;
  lot_size?: number;
  underlying_key?: string;
  underlying_type?: string;
  underlying_symbol?: string;
}

/** A company share (INE…) or an ETF / fund unit (INF…). Drops BSE's "NA" placeholders, DVRs and partly paid (IN9…). */
const isListed = (isin: string | undefined): isin is string => /^IN[EF][A-Z0-9]{9}$/.test(isin ?? '');

/** Served as `application/gzip`, not `Content-Encoding`, so fetch leaves it compressed. */
async function fetchMaster(exchange: 'NSE' | 'BSE'): Promise<Instrument[]> {
  const res = await fetchWithTimeout(MASTER_URL(exchange), {}, 60_000);
  if (!res.ok || !res.body) throw new Error(`Upstox ${exchange} master responded ${res.status}`);
  return JSON.parse(await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).text());
}

/** One market index, from the same books: `NSE_INDEX|Nifty 50`, `BSE_INDEX|SENSEX`. */
export interface IndexRow {
  key: string;
  name: string;
  exchange: 'NSE' | 'BSE';
  /** The F&O symbol where it trades (BANKNIFTY, MIDCPNIFTY), else the exchange's own. */
  symbol: string;
  /** Has index futures and options: NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY, SENSEX… */
  fno: boolean;
}

/**
 * Bharat Bond's target-maturity indices are debt, like the series the share
 * lists drop — and Upstox refuses to quote them, failing every key batched with
 * them (2026-11-29), and serves no history for them.
 */
const DEBT_INDEX = /^BHARATBOND/;

function indicesIn(book: Instrument[], exchange: 'NSE' | 'BSE'): IndexRow[] {
  // An index future or option names its index as `underlying_key`, and carries
  // the symbol traders know it by.
  const traded = new Map<string, string>();
  for (const i of book) {
    if (i.segment === `${exchange}_FO` && i.underlying_type === 'INDEX' && i.underlying_key) {
      traded.set(i.underlying_key, i.underlying_symbol ?? i.name);
    }
  }
  return book
    .filter((i) => i.segment === `${exchange}_INDEX` && !DEBT_INDEX.test(i.trading_symbol))
    .map((i) => ({
      key: i.instrument_key,
      name: i.name,
      exchange,
      symbol: traded.get(i.instrument_key) ?? i.trading_symbol,
      fno: traded.has(i.instrument_key),
    }));
}

/**
 * NSE shares, with F&O read off the same file: a stock future names its share
 * as `underlying_key`. The book's indices go into `indices`, so it is read once.
 */
export async function fetchNseListings(now: string, indices: IndexRow[] = []): Promise<SecurityRow[]> {
  const book = await fetchMaster('NSE');
  indices.push(...indicesIn(book, 'NSE'));
  const fno = new Set(
    book
      .filter((i) => i.segment === 'NSE_FO' && i.instrument_type === 'FUT' && i.underlying_type === 'EQUITY')
      .map((i) => i.underlying_key),
  );
  return book
    .filter((i) => i.segment === 'NSE_EQ' && NSE_SERIES.has(i.instrument_type) && isListed(i.isin))
    .map((i) => ({
      symbol: i.trading_symbol,
      // Upstox's tidy name where it has one ("Technocraft Industries"), else the
      // exchange's abbreviated capitals ("TECHNOCRAFT IND LTD").
      name: i.short_name || i.name,
      series: i.instrument_type,
      isin: i.isin!,
      market_lot: i.lot_size ?? null,
      exchanges: ['NSE'],
      yahoo_ticker: toNseTicker(i.trading_symbol),
      bse_code: null,
      fno: fno.has(`NSE_EQ|${i.isin}`),
      updated_at: now,
    }));
}

/** BSE shares. Separate from NSE so the two books are never in memory together. */
export async function fetchBseListings(indices: IndexRow[] = []): Promise<BseScrip[]> {
  const book = await fetchMaster('BSE');
  indices.push(...indicesIn(book, 'BSE'));
  return book
    .filter((i) => i.segment === 'BSE_EQ' && !BSE_DEBT.has(i.instrument_type) && isListed(i.isin))
    .map((i) => ({
      code: i.exchange_token,
      id: i.trading_symbol,
      // As on NSE: the tidy name where there is one. BSE names a fund unit by its
      // AMC alone ("Tata Mutual Fund"), which says nothing about the scheme.
      name: i.short_name || i.name,
      isin: i.isin!,
      group: i.instrument_type,
      lot: i.lot_size ?? null,
    }));
}

/**
 * Folds BSE into NSE on ISIN, producing one row per company.
 *
 * Dual-listed names keep their NSE symbol, series and `.NS` ticker and simply
 * gain `BSE` in `exchanges` — the NSE book is the more liquid one, so its last
 * trade is the better price to carry. BSE-only names become new rows.
 */
export function mergeListings(nse: SecurityRow[], bse: BseScrip[], now: string): SecurityRow[] {
  const byIsin = new Map<string, BseScrip>();
  for (const scrip of bse) {
    // First scrip wins; a second line against one ISIN (partly paid, another
    // class of share) adds nothing beyond "this company trades on BSE".
    if (isUsableIsin(scrip.isin) && !byIsin.has(scrip.isin)) byIsin.set(scrip.isin, scrip);
  }

  const merged: SecurityRow[] = [];
  const matched = new Set<string>();
  const taken = new Set<string>();

  for (const row of nse) {
    const scrip = isUsableIsin(row.isin) ? byIsin.get(row.isin) : undefined;
    taken.add(row.symbol);
    if (scrip) matched.add(scrip.code);
    merged.push(scrip ? { ...row, exchanges: ['NSE', 'BSE'], bse_code: scrip.code } : row);
  }

  for (const scrip of bse) {
    if (matched.has(scrip.code)) continue;

    // A BSE ticker can collide with an unrelated NSE one (BSE's FOCUS is Focus
    // Business Solution; NSE's is Focus Lighting and Fixtures). `symbol` is the
    // primary key, so the loser falls back to its numeric scrip code, which can
    // never collide with an NSE symbol. Yahoo is still queried by scrip id.
    const symbol = taken.has(scrip.id) ? scrip.code : scrip.id;
    taken.add(symbol);

    merged.push({
      symbol,
      name: scrip.name,
      series: scrip.group,
      isin: isUsableIsin(scrip.isin) ? scrip.isin : '',
      market_lot: scrip.lot,
      exchanges: ['BSE'],
      yahoo_ticker: toBseTicker(scrip.id),
      bse_code: scrip.code,
      // Stock futures are NSE's; a share NSE does not list has none.
      fno: false,
      updated_at: now,
    });
  }

  return merged;
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Bounded-concurrency map; Yahoo starts refusing connections past ~8 in parallel. */
export async function mapPool<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const i = cursor++;
        results[i] = await worker(items[i]);
      }
    }),
  );
  return results;
}
