export type Exchange = 'NSE' | 'BSE';

/**
 * One *company*, not one listing.
 *
 * Upstox's NSE and BSE instrument masters are merged on ISIN, so a dual-listed
 * name like RELIANCE is a single row carrying `exchanges: ['NSE', 'BSE']` rather
 * than two near-identical rows quoting the same company within a rupee of each
 * other. About 2,500 merge away this way; the ~2,450 BSE-only companies appear
 * as their own rows.
 */
export interface Security {
  /**
   * Identity and display key: the NSE symbol when the company is listed there,
   * otherwise the BSE scrip id. Unique across the merged list — see
   * `mergeListings`, which breaks the handful of BSE-vs-NSE ticker collisions.
   */
  symbol: string;
  name: string;
  /**
   * NSE settlement series (EQ = rolling, BE = trade-to-trade, BZ = surveillance)
   * for anything listed on NSE, and the BSE group (A, B, X, T, Z, …) for
   * BSE-only rows. Both describe how the share settles, so they share a column.
   */
  series: string;
  isin: string;
  marketLot: number | null;
  /** Where the company is listed. Never empty; ordered NSE first. */
  exchanges: Exchange[];
  /**
   * The Yahoo ticker prices and charts are read from — `SYMBOL.NS` whenever the
   * company is on NSE, else `SCRIPID.BO`. Resolved once at merge time rather
   * than derived from `symbol` at each call site, because the two differ for
   * every BSE-only row.
   */
  ticker: string;
  /** BSE scrip code (e.g. `500325`), when the company is listed on BSE. */
  bseCode: string | null;
  /** Stock futures are listed on it (NSE F&O, from the Upstox master). */
  fno: boolean;
}

/**
 * What is known about a symbol without running a screen.
 *
 * The price fields are the original purpose. The four below them are figures the
 * server precomputes — market cap arrives in the same Yahoo response as the
 * price, while RSI and ROCE are written by their own scheduled functions (see
 * supabase/functions/sync-technicals and sync-fundamentals).
 *
 * They live here rather than in a parallel map because they are per-symbol data
 * keyed exactly like a quote, arriving in the same read, consumed by the same
 * components. A second map threaded through the same call sites would be the
 * same data with more plumbing. `null` means "the server has no figure", which
 * is distinct from a screen's `undefined` — "nobody has asked yet".
 */
export interface Quote {
  symbol: string;
  price: number | null;
  previousClose: number | null;
  change: number | null;
  changePercent: number | null;
  updatedAt: string | null;
  /** Rs crore, from Upstox's company profile (sync-fundamentals). */
  marketCapCr?: number | null;
  /** Wilder RSI(14) on monthly closes, precomputed nightly. */
  monthlyRsi14?: number | null;
  /** Latest annual return on capital employed, percent. */
  rocePct?: number | null;
  /** The screener.in page `rocePct` came from, so the figure stays checkable. */
  fundamentalsUrl?: string | null;
}

/** One historical bar. Yahoo's chart endpoint can return nulls inside the arrays. */
export interface Candle {
  date: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
}

export type ChartRange = '1mo' | '6mo' | '1y' | '5y';

/**
 * Market-cap band by SEBI's rank rule, the one Indian mutual funds classify by:
 * the 100 largest companies by market cap are large, 101–250 mid, 251–500
 * small, everything after (and anything without a market cap) micro. Ranked
 * over the whole list, NSE and BSE alike, on the Upstox market cap.
 */
export type CapBand = 'large' | 'mid' | 'small' | 'micro';

/** What kind of instrument a symbol is, beyond its settlement series. */
export interface Classification {
  /** Stock futures are listed on it (`Security.fno`). */
  fno: boolean;
  /** SEBI's rank by market cap. Null for ETFs and fund units: a cap band ranks companies. */
  capBand: CapBand | null;
}

export type SecurityWithQuote = Security & { quote?: Quote; cls?: Classification };
