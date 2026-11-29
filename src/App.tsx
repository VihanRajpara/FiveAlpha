import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Bone, ListSkeleton } from './components/Skeleton';
import { flushSync } from 'react-dom';
import type { SortingState } from '@tanstack/react-table';
import { StockTable } from './components/StockTable';
import { Alerts } from './components/Alerts';
import { ThemePicker } from './components/ThemePicker';
import { Filters, type FilterGroupSpec } from './components/Filters';
import { ScreenBar } from './components/ScreenBar';
import { WatchlistBar } from './components/WatchlistBar';
import { WatchlistsReport } from './components/WatchlistsReport';
import { useMarketData } from './hooks/useMarketData';
import { useScreenMatches } from './hooks/useScreenMatches';
import { useSignals } from './hooks/useSignals';
import { ALL_TIME_HIGH_BREAKOUT } from './lib/screens';
import {
  SIGNAL_FILTER_MAX,
  MAPO_HIGH,
  MAPO_LOW,
  MAPO_MID,
  matchesSignalFilter,
  peekMapo,
  peekReading,
  peekSignal,
  signalFilterIsEmpty,
  type SignalFilter,
} from './lib/signals';
import { ANY, NUMERIC_FILTERS, matchesBands } from './lib/filters';
import { matchesRules, rulesNeedSignals, type Rule } from './lib/rules';
import type { User } from './lib/auth';
import { lastPushResult, registerDevice, type PushResult } from './lib/push';
import { useActiveList, useWatchlists } from './hooks/useWatchlist';
import { groupLists } from './lib/watchlistReport';
import { useMediaQuery } from './hooks/useMediaQuery';
import { useOnline } from './hooks/useOnline';
import { onTabListKeys } from './hooks/useFocusTrap';
import { setActiveList, toggleWatch } from './lib/watchlist';
import { DUR, reducedMotion } from './lib/motion';
import { formatAge, formatIstDateTime, isMarketOpen } from './lib/format';
import { UNCLASSIFIED } from './lib/classification';
import { compareSeries, describeSeries, type MarketIndex } from './lib/market';
import type { CapBand, Quote, SecurityWithQuote } from './types';
import { Icon } from './components/Icon';
import { IndexList, type IndexScope } from './components/IndexList';

/**
 * The detail panel, on demand.
 *
 * It carries the whole charting library, which is most of the weight of the
 * app and none of what the first paint needs — the table is. Fetched at idle
 * after the shell mounts (see `prefetchDetail` below), so the first row opened
 * still finds it in hand rather than waiting on the network.
 */
const loadDetail = () => import('./components/StockDetail');
const StockDetail = lazy(() => loadDetail().then((m) => ({ default: m.StockDetail })));

/** Prices older than this during a live session are worth flagging. */
const STALE_AFTER_MS = 15 * 60 * 1000;

const EXCHANGE_FILTERS = ['ALL', 'NSE', 'BSE', 'BSE_ONLY'] as const;
type ExchangeFilter = (typeof EXCHANGE_FILTERS)[number];

const EXCHANGE_LABEL: Record<ExchangeFilter, string> = {
  ALL: 'All',
  NSE: 'NSE',
  BSE: 'BSE',
  BSE_ONLY: 'BSE only',
};

const EXCHANGE_HINT: Record<ExchangeFilter, string> = {
  ALL: 'Both exchanges',
  NSE: 'Listed on NSE (may also be on BSE)',
  BSE: 'Listed on BSE (may also be on NSE)',
  BSE_ONLY: 'On BSE and not on NSE',
};

const SEGMENT_FILTERS = ['ALL', 'FNO', 'CASH'] as const;
type SegmentFilter = (typeof SEGMENT_FILTERS)[number];

const SEGMENT_LABEL: Record<SegmentFilter, string> = {
  ALL: 'All',
  FNO: 'F&O',
  CASH: 'Cash only',
};

const SEGMENT_HINT: Record<SegmentFilter, string> = {
  ALL: 'Both segments',
  FNO: 'Futures & options available on this underlying',
  CASH: 'No listed derivatives — cash market only',
};

// `satisfies` ties these to CapBand, so a typo here fails the build rather than
// silently matching no rows.
const CAP_FILTERS = ['ALL', 'large', 'mid', 'small', 'micro'] as const satisfies readonly (
  | 'ALL'
  | CapBand
)[];
type CapFilter = (typeof CAP_FILTERS)[number];

const CAP_FILTER_LABEL: Record<CapFilter, string> = {
  ALL: 'All',
  large: 'Large',
  mid: 'Mid',
  small: 'Small',
  micro: 'Micro',
};

const CAP_FILTER_HINT: Record<CapFilter, string> = {
  ALL: 'Every cap band',
  large: 'Top 100 by market cap',
  mid: 'Market cap rank 101–250',
  small: 'Market cap rank 251–500',
  micro: 'Outside the top 500',
};

/**
 * The signal filters. Their values are the keys `matchesSignalFilter` reads —
 * `SIGNAL_AGE_MAX`, `SIGNAL_GAP_BANDS`, `SIGNAL_SCORE_MIN`, `MAPO_BANDS` — so
 * the thresholds live next to the arithmetic and only the labels live here.
 */
const SIGNAL_SIDE_OPTIONS = [
  { value: 'ALL', label: 'Any', hint: 'Both sides of the trailing stop' },
  { value: 'BUY', label: 'Buy', hint: 'Last flip was a buy' },
  { value: 'SELL', label: 'Sell', hint: 'Last flip was a sell' },
];

const SIGNAL_AGE_OPTIONS = [
  { value: 'ALL', label: 'Any', hint: 'However long ago the signal fired' },
  { value: '5', label: '≤5d', hint: 'Flipped within the last 5 trading sessions' },
  { value: '10', label: '≤10d', hint: 'Flipped within the last 10 trading sessions' },
  { value: '20', label: '≤20d', hint: 'Flipped within the last 20 trading sessions' },
  { value: '60', label: '≤60d', hint: 'Flipped within the last 60 trading sessions' },
];

const SIGNAL_GAP_OPTIONS = [
  { value: 'ALL', label: 'Any', hint: 'Wherever the price sits now' },
  { value: 'BELOW', label: 'Below', hint: 'Price is under the signal price' },
  { value: '0_5', label: '0–5%', hint: 'Up to 5% above the signal price — the entry is still close' },
  { value: '5_15', label: '5–15%', hint: '5–15% above the signal price' },
  { value: '15', label: '>15%', hint: 'More than 15% above — most of the move has happened' },
];

/**
 * The crossing is the same arithmetic on every symbol; this is what the bars
 * say about it — trend, volume on the flip, tradeable turnover, and how this
 * rule has done on this name before. See `SCORE` in src/lib/signals.ts.
 */
const SIGNAL_SCORE_OPTIONS = [
  { value: 'ALL', label: 'Any', hint: 'However well the flip is backed up' },
  { value: '60', label: '60+', hint: 'Discards flips against the trend, on no volume, or in untradeable names' },
  { value: '75', label: '75+', hint: 'With the trend and confirmed — few rows pass this' },
];

/**
 * MAPO's breadth reading, banded at the oscillator's own `hline`s and its
 * `histbase`. Independent of the flip: a name that has not crossed its trailing
 * stop in two years still has a reading, and this filter still admits it.
 */
const SIGNAL_MAPO_OPTIONS = [
  { value: 'ALL', label: 'Any', hint: 'Wherever price sits against its moving averages' },
  { value: 'HIGH', label: `>${MAPO_HIGH}`, hint: `Above more than ${MAPO_HIGH}% of its 5–100 day averages` },
  { value: 'UPPER', label: `${MAPO_MID}–${MAPO_HIGH}`, hint: 'Above most of the fan, short of the band' },
  { value: 'LOWER', label: `${MAPO_LOW}–${MAPO_MID}`, hint: 'Below most of the fan' },
  { value: 'LOW', label: `<${MAPO_LOW}`, hint: `Below more than ${100 - MAPO_LOW}% of its averages` },
];

/** The signal columns, which sort off the same fetched cache the filters use. */
const SIGNAL_SORT_IDS = new Set(['sigSide', 'sigAt', 'sigGap', 'mapo']);

type BreadthKey = 'up' | 'down' | 'flat' | 'priced' | 'buy' | 'sell';

/**
 * The summary strip, as data.
 *
 * Four of these read the day's change and two read the UT Bot's latest flip,
 * which is the whole difference between them: the price is on every row the
 * moment it loads, and the flip costs that symbol's chart. So the signal tiles
 * count what has been read rather than what exists, say so underneath, and
 * start the read when one of them is used — the same bargain the signal columns
 * and the conditions make.
 */
interface BreadthTile {
  key: BreadthKey;
  label: string;
  tone: '' | 'up' | 'down';
  /** True when the figure needs the symbol's chart. */
  signal?: boolean;
  title: string;
}

const BREADTH_TILES: BreadthTile[] = [
  { key: 'up', label: 'Advancing', tone: 'up', title: 'Shares up on the day' },
  { key: 'down', label: 'Declining', tone: 'down', title: 'Shares down on the day' },
  { key: 'flat', label: 'Unchanged', tone: '', title: 'Shares that closed flat' },
  { key: 'priced', label: 'Priced', tone: '', title: 'Rows carrying a price at all' },
  {
    key: 'buy',
    label: 'Buy',
    tone: 'up',
    signal: true,
    title:
      "Symbols whose latest UT Bot flip is a BUY. Counted over the charts read so far — clicking this reads the rest of the list, once a day.",
  },
  {
    key: 'sell',
    label: 'Sell',
    tone: 'down',
    signal: true,
    title:
      "Symbols whose latest UT Bot flip is a SELL. Counted over the charts read so far — clicking this reads the rest of the list, once a day.",
  },
];

/** The sections, in the order the tab strip shows them. */
const VIEWS = [
  { id: 'screener', label: 'Screener', hint: 'Every listed company, filtered' },
  { id: 'watchlist', label: 'Watchlists', hint: 'Your starred symbols, analysed and listed' },
  { id: 'indices', label: 'Indices', hint: 'Every NSE and BSE index, with price, change and signal' },
] as const;

const change = (row: SecurityWithQuote): number | null => row.quote?.change ?? null;

/**
 * What each tile counts, and what clicking it shows. One definition for both.
 *
 * Takes the row rather than the change, because two of the six are properties
 * of the signal rather than of the price. And it is the *only* definition: the
 * strip used to count with a hand-rolled branch chain and filter with these,
 * which is two statements of one rule and a tile whose figure can disagree with
 * the list it opens.
 */
const BREADTH_MATCH: Record<BreadthKey, (row: SecurityWithQuote) => boolean> = {
  up: (r) => {
    const c = change(r);
    return c !== null && c > 0;
  },
  down: (r) => {
    const c = change(r);
    return c !== null && c < 0;
  },
  flat: (r) => change(r) === 0,
  priced: (r) => change(r) !== null,
  buy: (r) => peekSignal(r.ticker)?.side === 'BUY',
  sell: (r) => peekSignal(r.ticker)?.side === 'SELL',
};

/**
 * The same six buckets for an index. Its signal is stored with it (read
 * overnight), so the Buy and Sell tiles count every index, not a read so far.
 */
const INDEX_MATCH: Record<BreadthKey, (index: MarketIndex, quote: Quote | undefined) => boolean> = {
  up: (_, q) => (q?.change ?? 0) > 0,
  down: (_, q) => (q?.change ?? 0) < 0,
  flat: (_, q) => q?.change === 0,
  priced: (_, q) => q?.change != null,
  buy: (i) => i.reading?.signal?.side === 'BUY',
  sell: (i) => i.reading?.signal?.side === 'SELL',
};

const INDEX_TITLE: Record<BreadthKey, string> = {
  up: 'Indices up on the day',
  down: 'Indices down on the day',
  flat: 'Indices that closed flat',
  priced: 'Indices carrying a price at all',
  buy: "Indices whose latest UT Bot flip is a BUY, read overnight from Upstox's daily bars",
  sell: "Indices whose latest UT Bot flip is a SELL, read overnight from Upstox's daily bars",
};

/**
 * A breadth figure that glides to its new value instead of jumping.
 *
 * The counts move in steps of hundreds as quote batches land, and a figure
 * that teleports reads as a glitch; one that runs up says "still filling".
 * The text is written straight to the node each frame — re-rendering App
 * sixty times a second to animate six numbers would be the wrong trade. So
 * React renders the span empty and never owns its text, which is what makes
 * writing to it safe.
 */
function Count({ value }: { value: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const from = shown.current;
    const write = (n: number) => {
      shown.current = n;
      el.textContent = n.toLocaleString('en-IN');
    };
    // First paint and reduced motion land immediately.
    if (from === null || from === value || reducedMotion()) {
      write(value);
      return;
    }
    const start = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / (DUR.slow * 2));
      write(Math.round(from + (value - from) * (1 - (1 - t) ** 3)));
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    // A new value mid-run starts from wherever the last one had got to.
    return () => cancelAnimationFrame(frame);
  }, [value]);

  return <span ref={ref} />;
}

/**
 * `user` is null when sign-in is switched off (no Supabase project) — the app
 * runs exactly as before in that case, minus the header's account controls.
 * See src/main.tsx, which is where the gate itself lives.
 */
export default function App({
  user = null,
  onSignOut,
}: {
  user?: User | null;
  onSignOut?: () => void;
}) {
  // The detail panel's chunk, fetched once the browser is idle — see
  // `loadDetail`. Safari has no requestIdleCallback; a short timer stands in.
  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 1500));
    idle(() => void loadDetail());
  }, []);
  const online = useOnline();

  const {
    securities,
    indices,
    quotes,
    classification,
    loading,
    quotesLoaded,
    error,
    indexError,
    retry,
    dataAsOf,
    livePrices,
    setLivePrices,
    liveConnected,
  } = useMarketData();

  // Re-render every 30s so the "12 min ago" label ages by itself rather than
  // freezing at whatever it read when the quotes landed.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);

  /**
   * Whether the detail panel docks beside the table instead of covering it.
   *
   * Overlaying a 1240px table with a scrim to show a 680px panel wastes the
   * larger half of the screen: everything under the scrim is dimmed, and none
   * of it can be clicked. Past this width there is room for both, so the panel
   * becomes a second column and the table stays live — arrow down the rows and
   * the panel follows.
   *
   * 1400 is where that stops being a trade: the panel takes 560px there and
   * leaves the table 840, which is enough for the frozen symbol column plus
   * several figures before it scrolls. Below it, the overlay is still right.
   */
  const docked = useMediaQuery('(min-width: 1400px)');

  /**
   * Whether this device is registered for alerts, and why not when it isn't.
   *
   * Retried here rather than only at sign-in. Registration used to happen at
   * that one instant, so anything that went wrong — a build without its
   * VITE_FIREBASE_* values, an offline first load, permission granted only
   * later in site settings — stayed broken until the next sign-out/sign-in.
   * `prompt: false` keeps this silent: it re-registers a device whose
   * permission is already granted and otherwise just records the reason.
   *
   * It also refreshes `updated_at` on every load, which is what stops a device
   * that is still in use from being caught by the 90-day sweep.
   */
  const [push, setPush] = useState<PushResult | null>(lastPushResult);
  useEffect(() => {
    if (!user) return;
    let alive = true;
    void registerDevice(user.username).then((result) => {
      if (alive) setPush(result);
    });
    return () => {
      alive = false;
    };
  }, [user]);

  const [search, setSearch] = useState('');
  // `/` focuses it from anywhere — see the shortcut handler below.
  const searchRef = useRef<HTMLInputElement>(null);
  const [exchange, setExchange] = useState<ExchangeFilter>('NSE');
  /**
   * Which section is on screen. Two, and they share everything below the bar —
   * the same table, the same drawer, the same signal column — because a
   * watchlist you cannot read the signal off is a list of names.
   */
  const [view, setView] = useState<(typeof VIEWS)[number]['id']>('screener');
  /**
   * Switching section is the one place a whole page changes under the pointer,
   * so it goes through a view transition: the outgoing page fades as the new
   * one settles into place (`::view-transition-*(page)` in index.css). Where
   * the API is missing, or motion is reduced, it is a plain state change.
   * Phones too, as iOS's tab bar does: there the page is the whole scrolling
   * list (thousands of px), and snapshotting it froze the tap for a beat
   * before the fade, which painted over the floating tab bar.
   * `flushSync` because the browser snapshots the new page when the callback
   * returns, and React would otherwise not have rendered it yet.
   */
  const switchView = (next: typeof view) => {
    if (next === view) return;
    if (!document.startViewTransition || reducedMotion() || matchMedia('(max-width: 700px)').matches) {
      setView(next);
      return;
    }
    document.startViewTransition(() => flushSync(() => setView(next)));
  };
  const watchlistView = view === 'watchlist';
  /**
   * What the Watchlists section is showing: every list analysed, or one listed.
   *
   * Inside the section rather than beside it in the top strip. They are one
   * subject — the report is *about* the lists and every card in it opens one —
   * and a third top-level tab made that look like a third place to be. The
   * report is where the section opens, because reading the lists is the reason
   * to come here; picking a list from the strip is what puts a table up.
   */
  const [wlPane, setWlPane] = useState<'report' | 'list'>('report');
  // A page, not a table: no filters, no breadth strip, nothing to sort.
  const reportView = watchlistView && wlPane === 'report';
  // The indices are a page too: their own list, with the search box as its filter.
  const indexView = view === 'indices';
  const pageView = reportView || indexView;
  // Opens on the indices with futures and options; All is the whole list.
  const [indexScope, setIndexScope] = useState<IndexScope>('main');
  // The breadth tile picked on the Indices page — its own, so a Buy picked on
  // the Screener does not carry across (or start a chart read from here).
  const [indexTile, setIndexTile] = useState<BreadthKey | null>(null);
  const scopedIndices = useMemo(() => {
    const q = search.trim().toLowerCase();
    return indices.filter(
      (i) =>
        (indexScope === 'all' || i.fno) &&
        (!q || i.name.toLowerCase().includes(q) || (i.symbol ?? '').toLowerCase().includes(q)),
    );
  }, [indices, search, indexScope]);
  // Counted before the tile cuts the list, as the Screener's are.
  const indexBreadth = useMemo(() => {
    const count: Record<BreadthKey, number> = { up: 0, down: 0, flat: 0, priced: 0, buy: 0, sell: 0 };
    let read = 0;
    for (const i of scopedIndices) {
      const q = quotes.get(i.key);
      for (const tile of BREADTH_TILES) if (INDEX_MATCH[tile.key](i, q)) count[tile.key]++;
      if (i.reading) read++;
    }
    return { ...count, read };
  }, [scopedIndices, quotes]);
  const shownIndices = useMemo(
    () => (indexTile ? scopedIndices.filter((i) => INDEX_MATCH[indexTile](i, quotes.get(i.key))) : scopedIndices),
    [scopedIndices, indexTile, quotes],
  );
  const indexCounts = useMemo(
    () => ({ main: indices.filter((i) => i.fno).length, all: indices.length }),
    [indices],
  );
  // The list the star writes to. It lives in localStorage
  // (src/lib/watchlist.ts); nothing about it is component state.
  const active = useActiveList();
  // Every list, not just the active one — the report is about all of them.
  const { lists, activeId } = useWatchlists();
  // Not a closed union any more: the available series depend on which exchange
  // is selected, and BSE's group letters are data, not a list we can enumerate.
  const [series, setSeries] = useState<string>('ALL');
  const [segment, setSegment] = useState<SegmentFilter>('ALL');
  const [cap, setCap] = useState<CapFilter>('ALL');
  const [sorting, setSorting] = useState<SortingState>([{ id: 'symbol', desc: false }]);
  const [selected, setSelected] = useState<SecurityWithQuote | null>(null);
  // Clicking a breadth tile cuts the table to that bucket; clicking it again
  // clears. The counts themselves stay computed from the unfiltered set, or
  // picking one would zero the other three.
  const [breadthFilter, setBreadthFilter] = useState<BreadthKey | null>(null);
  // Signal filters, applied after the screen rather than with the other
  // filters: they cost a request per row, so they run over the shortlist.
  const [signal, setSignal] = useState<SignalFilter>({
    side: 'ALL',
    age: 'ALL',
    gap: 'ALL',
    score: 'ALL',
    mapo: 'ALL',
  });
  // The numeric band filters, keyed by `NUMERIC_FILTERS[].key`. One bag rather
  // than a `useState` each: they are all the same shape, and adding the next
  // one should be a row of data, not another hook.
  const [bands, setBands] = useState<Record<string, string>>({});
  /**
   * Free-form conditions, ANDed on top of everything above — see `lib/rules.ts`.
   *
   * The bands are the questions worth a preset; this is every other one. Kept
   * as a list rather than folded into `bands` because two rules can name the
   * same column ("gap ≥ 4 and gap ≤ 9" is one band, but "day move ≥ 2 and RSI
   * ≤ 70" is two rows on two columns) and a map keyed by column cannot hold it.
   */
  const [rules, setRules] = useState<Rule[]>([]);

  // The screen's answer, scraped from Chartink every five minutes and read from
  // Supabase — see useScreenMatches. It is a table read, so it is available on
  // load rather than after a click, which is why nothing here runs anything.
  const screenMatches = useScreenMatches();
  // The shortlist is the point of the page, so the table cuts to it by default;
  // the toggle in the bar puts the rest of the market back.
  const [matchesOnly, setMatchesOnly] = useState(true);

  const joined = useMemo<SecurityWithQuote[]>(
    () =>
      securities.map((s) => ({
        ...s,
        quote: quotes.get(s.symbol),
        cls: classification.get(s.symbol) ?? UNCLASSIFIED,
      })),
    [securities, quotes, classification],
  );

  /**
   * The indices as rows a watchlist, an alert and the sheet can hold: keyed by
   * their Upstox key, which is also their ticker (see `loadIndices`). Never in
   * the Screener, which is for companies.
   */
  const indexRows = useMemo<SecurityWithQuote[]>(
    () =>
      indices.map((i) => ({
        symbol: i.key,
        name: i.name,
        series: 'INDEX',
        isin: '',
        marketLot: null,
        exchanges: [i.exchange],
        ticker: i.key,
        bseCode: null,
        fno: i.fno,
        quote: quotes.get(i.key),
        cls: { fno: i.fno, capBand: null },
      })),
    [indices, quotes],
  );
  /** Shares and indices: everything a symbol on a watchlist can name. */
  const listed = useMemo(() => [...joined, ...indexRows], [joined, indexRows]);

  /**
   * The rows by symbol, for the lookups that are not a filter.
   *
   * A watchlist is a list of symbols with no rows attached, so every list the
   * report describes has to be resolved against the market one symbol at a
   * time. Over nine thousand rows and several lists that is a scan per symbol
   * without this.
   */
  const bySymbol = useMemo(() => new Map(listed.map((row) => [row.symbol, row])), [listed]);

  /**
   * Everything the exchange filter admits, before the other filters run.
   *
   * Split out because the series options are derived from it: NSE publishes
   * EQ/BE/BZ and BSE publishes A/B/X/XT/T/Z/M/…, and which vocabulary applies
   * depends entirely on the exchange selection. Offering the union would put
   * fourteen chips on screen that match nothing for the current exchange.
   */
  const exchangeRows = useMemo(
    () =>
      joined.filter((row) => {
        if (exchange === 'NSE') return row.exchanges.includes('NSE');
        if (exchange === 'BSE') return row.exchanges.includes('BSE');
        if (exchange === 'BSE_ONLY') return !row.exchanges.includes('NSE');
        return true;
      }),
    [joined, exchange],
  );

  /** Series present in the current exchange selection, with their row counts. */
  const seriesOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of exchangeRows) {
      if (row.series) counts.set(row.series, (counts.get(row.series) ?? 0) + 1);
    }

    return [
      { value: 'ALL', label: 'All', hint: 'Every settlement series and group' },
      ...[...counts.keys()].sort(compareSeries).map((code) => ({
        value: code,
        label: code,
        hint: `${describeSeries(code)} · ${counts.get(code)!.toLocaleString('en-IN')}`,
      })),
    ];
  }, [exchangeRows]);

  // Switching exchange can retire the selected series — picking EQ and then
  // "BSE only" would otherwise leave a filter applied that matches nothing, and
  // an empty table with no visible cause.
  useEffect(() => {
    if (series !== 'ALL' && !seriesOptions.some((o) => o.value === series)) setSeries('ALL');
  }, [seriesOptions, series]);

  const watched = useMemo(() => new Set(active.symbols), [active.symbols]);

  /**
   * The universe, which is a different thing in each section.
   *
   * In Watchlists it is the starred symbols and nothing else — deliberately
   * *not* cut by exchange, series, segment or cap. Those describe a market you
   * are searching through; this is a list somebody picked by hand, and a
   * default NSE filter silently hiding a starred BSE-only row would be the app
   * losing something the user put there.
   */
  const universe = useMemo(
    () => (watchlistView ? listed.filter((row) => watched.has(row.symbol)) : exchangeRows),
    [watchlistView, listed, watched, exchangeRows],
  );

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return universe.filter((row) => {
      if (watchlistView) {
        // Only the search applies on a hand-picked list; the cuts above it are
        // about narrowing a market, and this one is already narrow.
        if (q === '') return true;
      } else if (series !== 'ALL' && row.series !== series) return false;
      if (segment !== 'ALL' && (row.cls?.fno ?? false) !== (segment === 'FNO')) return false;
      if (cap !== 'ALL' && row.cls?.capBand !== cap) return false;
      if (q === '') return true;
      return (
        row.symbol.toLowerCase().includes(q) ||
        row.name.toLowerCase().includes(q) ||
        row.isin.toLowerCase().includes(q) ||
        // BSE-only names are far better known by scrip code than by ticker.
        (row.bseCode?.includes(q) ?? false)
      );
    });
  }, [universe, watchlistView, search, series, segment, cap]);

  /**
   * What the table actually shows: the filtered rows, cut to the screen's
   * matches while the toggle is on.
   *
   * Kept separate from `rows` because the two answer different questions —
   * `rows` is the market the filters select and what the filter controls count,
   * `screened` is the shortlist. Collapsing them would make the filter sheet's
   * "Show 12" button report the screen's verdict instead of the filters'.
   */
  const screened = useMemo(
    () =>
      // Two things are deliberately not cut here. The watchlist section, because
      // the list is the answer there rather than a universe to search. And an
      // empty match set — which covers both the first moments after load and a
      // scrape that failed — because cutting the table to nothing states "no
      // share qualifies" when the truth is "the list has not arrived". The bar
      // above says which.
      matchesOnly && !watchlistView && screenMatches.symbols.size > 0
        ? rows.filter((row) => screenMatches.symbols.has(row.symbol))
        : rows,
    [rows, matchesOnly, screenMatches.symbols, watchlistView],
  );

  const bandFilterOn = Object.values(bands).some((v) => v !== ANY);
  // A rule on a signal column is a chart request per row, exactly like the
  // signal filters above it, so it starts the same bulk read.
  const rulesSignal = useMemo(() => rulesNeedSignals(rules), [rules]);
  // Same bargain for the Buy and Sell tiles: they count flips, so using one as
  // a filter is what pays for the list to be read.
  const breadthSignal = breadthFilter === 'buy' || breadthFilter === 'sell';
  const signalFilterOn = !signalFilterIsEmpty(signal);
  const signalFilterAffordable = screened.length <= SIGNAL_FILTER_MAX;
  // Sorting on a signal column needs every row's signal for the same reason
  // filtering on one does: the cells fetch what is on screen, and an ordering
  // built from that is an ordering of whatever the user happened to scroll past.
  const signalSortOn = SIGNAL_SORT_IDS.has(sorting[0]?.id ?? '');

  // A filter or sort left on while the list widens past the cap would keep
  // reading signals nothing is fetching any more, which reads as a table that
  // has quietly lost rows or stopped ordering them.
  useEffect(() => {
    if (signalFilterAffordable) return;
    if (signalFilterOn) setSignal({ side: 'ALL', age: 'ALL', gap: 'ALL', score: 'ALL', mapo: 'ALL' });
    if (signalSortOn) setSorting([{ id: 'symbol', desc: false }]);
  }, [signalFilterAffordable, signalFilterOn, signalSortOn]);

  /**
   * Every list flattened against the market, once — see `groupLists`.
   *
   * Here rather than in the page because it also decides which charts get read:
   * computing it twice would be a report describing symbols nothing fetched.
   */
  const grouped = useMemo(() => groupLists(lists, bySymbol), [lists, bySymbol]);

  // The report needs a reading for every row it describes; the table needs one
  // only when a filter or a sort asks. Same cache, same cap, different trigger.
  const reportAffordable = grouped.union.length <= SIGNAL_FILTER_MAX;
  /**
   * Which lists get read without being asked.
   *
   * A watchlist does, because it is a few dozen symbols and the Buy/Sell tiles
   * above it are dead without them. The screener does not: it is thousands of
   * charts, and nothing there reads until a sort, a condition or one of those
   * two tiles says it should.
   */
  const signals = useSignals(
    reportView ? grouped.union : screened,
    reportView
      ? reportAffordable
      : (signalFilterOn || signalSortOn || rulesSignal || breadthSignal || watchlistView) &&
        signalFilterAffordable,
  );

  /**
   * One description of the filters, rendered as inline chips on wide screens
   * and as a sheet on narrow ones. Keeping it in a single place is what stops
   * the two layouts diverging as filters get added.
   */
  const filterGroups = useMemo<FilterGroupSpec[]>(
    () => [
      // The signal, first — it is what the page is for, and it was behind the
      // "More" button, which is the one place a filter you reach for every time
      // should not be. Costs a request per row, so the affordability guard
      // disables the four of them together rather than hiding them: a control
      // that vanishes reads as a bug, one that is disabled reads as a reason.
      {
        key: 'signalSide',
        section: 'Signal',
        label: 'Signal',
        value: signal.side,
        disabled: !signalFilterAffordable,
        options: SIGNAL_SIDE_OPTIONS,
        onChange: (v) => setSignal((s) => ({ ...s, side: v })),
      },
      {
        key: 'signalAge',
        section: 'Signal',
        label: 'Signal age',
        value: signal.age,
        disabled: !signalFilterAffordable,
        options: SIGNAL_AGE_OPTIONS,
        onChange: (v) => setSignal((s) => ({ ...s, age: v })),
      },
      {
        key: 'signalGap',
        section: 'Signal',
        label: 'From signal',
        value: signal.gap,
        disabled: !signalFilterAffordable,
        options: SIGNAL_GAP_OPTIONS,
        onChange: (v) => setSignal((s) => ({ ...s, gap: v })),
      },
      {
        key: 'signalScore',
        section: 'Signal',
        label: 'Signal quality',
        value: signal.score ?? 'ALL',
        disabled: !signalFilterAffordable,
        options: SIGNAL_SCORE_OPTIONS,
        onChange: (v) => setSignal((s) => ({ ...s, score: v })),
      },
      {
        key: 'signalMapo',
        section: 'Signal',
        label: 'MAPO',
        value: signal.mapo ?? 'ALL',
        disabled: !signalFilterAffordable,
        options: SIGNAL_MAPO_OPTIONS,
        onChange: (v) => setSignal((s) => ({ ...s, mapo: v })),
      },
      // The universe cuts, which the Watchlists section does not have: a list
      // is already a universe, and filtering it by exchange would hide rows
      // somebody put there on purpose. Spread rather than disabled, so the bar
      // there holds the signal filters alone.
      ...(watchlistView
        ? []
        : [
          {
            key: 'exchange',
            section: 'Universe',
            label: 'Exchange',
            value: exchange,
            options: EXCHANGE_FILTERS.map((e) => ({
              value: e,
              label: EXCHANGE_LABEL[e],
              hint: EXCHANGE_HINT[e],
            })),
            onChange: (v: string) => setExchange(v as ExchangeFilter),
          },
          {
            key: 'series',
            section: 'Universe',
            label: 'Series',
            value: series,
            options: seriesOptions,
            onChange: setSeries,
          },
          // Segment and cap read from the NSE lists, so they stay disabled until
          // those land — offering an "F&O" filter that matches nothing would look
          // like the app had lost the data.
          {
            key: 'segment',
            section: 'Universe',
            label: 'Segment',
            value: segment,
            disabled: loading,
            options: SEGMENT_FILTERS.map((s) => ({
              value: s,
              label: SEGMENT_LABEL[s],
              hint: SEGMENT_HINT[s],
            })),
            onChange: (v: string) => setSegment(v as SegmentFilter),
          },
          {
            key: 'cap',
            section: 'Universe',
            label: 'Cap',
            value: cap,
            disabled: loading,
            options: CAP_FILTERS.map((c) => ({
              value: c,
              label: CAP_FILTER_LABEL[c],
              hint: CAP_FILTER_HINT[c],
            })),
            onChange: (v: string) => setCap(v as CapFilter),
          },
        ]),
    ],
    [
      signal,
      signalFilterAffordable,
      watchlistView,
      exchange,
      series,
      seriesOptions,
      segment,
      cap,
      loading,
    ],
  );

  /** The second question, behind the "More" button: the numbers on the row. */
  const advancedGroups = useMemo<FilterGroupSpec[]>(
    () =>
      NUMERIC_FILTERS.map((f) => ({
        key: f.key,
        label: f.label,
        // One heading for all five: they are the same question — is this number
        // inside this range — asked of five different columns.
        section: 'Numbers',
        value: bands[f.key] ?? ANY,
        options: f.bands.map((b) => ({ value: b.value, label: b.label, hint: b.hint })),
        onChange: (v: string) => setBands((prev) => ({ ...prev, [f.key]: v })),
      })),
    [bands],
  );

  const breadth = useMemo(() => {
    const count: Record<BreadthKey, number> = { up: 0, down: 0, flat: 0, priced: 0, buy: 0, sell: 0 };
    /** Charts read so far — the denominator the two signal tiles are counted over. */
    let read = 0;
    for (const row of screened) {
      // Through the same predicates the filter uses, so a tile's figure and the
      // list it opens cannot disagree. Six calls a row against one branch chain,
      // which on the whole market is a few milliseconds and one fewer rule to
      // keep in step.
      for (const tile of BREADTH_TILES) if (BREADTH_MATCH[tile.key](row)) count[tile.key]++;
      if (peekReading(row.ticker) !== undefined) read++;
    }
    return { ...count, read };
    // `signals.version` is what brings us back as readings land — they live in
    // a module cache, so nothing about `screened` changes when one arrives.
  }, [screened, signals.version]);

  /** What the table shows: breadth tile and signal filters applied on top. */
  const visible = useMemo(() => {
    let out = breadthFilter ? screened.filter(BREADTH_MATCH[breadthFilter]) : screened;

    if (bandFilterOn) {
      out = out.filter((row) => matchesBands(row, bands));
    }

    // After the bands and before the signal presets: the rules are the finest
    // cut, so they run on the smallest list the cheaper filters leave.
    if (rules.length > 0) {
      out = out.filter((row) => matchesRules(row, rules, peekReading));
    }

    if (signalFilterOn) {
      // Read back through `peekSignal` rather than through a second copy of the
      // answers — `useSignals` fills the same cache the cells read from, and
      // `signals.version` is what brings us back here as it fills.
      out = out.filter((row) =>
        matchesSignalFilter(peekSignal(row.ticker), row.quote?.price, signal, peekMapo(row.ticker)),
      );
    }

    // A new array while sorting on a signal column, so the table re-sorts as
    // the answers land — TanStack rebuilds its row model from `data` identity,
    // and every other input to the order is unchanged by a signal arriving.
    return signalSortOn ? [...out] : out;
  }, [
    screened,
    breadthFilter,
    bandFilterOn,
    bands,
    rules,
    signalFilterOn,
    signalSortOn,
    signal,
    signals.version,
  ]);

  /**
   * Two shortcuts, and only two: `/` to search from anywhere and `w` to star
   * whatever is open. Both are what the keyboard already does on every screener
   * worth using, and neither needs a legend to be discovered by the people who
   * try them.
   *
   * Escape belongs to whatever is on top — the drawer and the filter sheet each
   * close themselves — so the only Escape handled here is the one that gets you
   * out of the search box. Nothing fires while a field has focus, or the letter
   * `w` could not be typed into it.
   */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing =
        !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);

      if (e.key === 'Escape' && typing) {
        el.blur();
        return;
      }
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === '/') {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (e.key === 'w' && selected) {
        toggleWatch(selected.symbol);
      }
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected]);

  // Honest about which lists actually loaded: if BSE's API was unreachable the
  // merge falls back to NSE alone, and the header should say so rather than
  // claim coverage the table doesn't have.
  const listedOn = useMemo(
    () => (securities.some((s) => s.exchanges.includes('BSE')) ? 'NSE + BSE' : 'NSE'),
    [securities],
  );

  const marketOpen = isMarketOpen(now);

  // Only worth flagging during a live session — outside market hours prices are
  // *supposed* to be hours old, and shouting about it would be noise.
  const stale =
    marketOpen && dataAsOf !== null && now.getTime() - dataAsOf.getTime() > STALE_AFTER_MS;

  // Same rule as `stale` above, on the same five-minute cron: the screen list
  // is only worth flagging as old while the market is open, because outside the
  // session it is supposed to be hours old.
  const screenStale =
    marketOpen &&
    screenMatches.fetchedAt !== null &&
    now.getTime() - screenMatches.fetchedAt.getTime() > STALE_AFTER_MS;

  // PostgREST answers PGRST205 ("Could not find the table … in the schema cache")
  // when the migration hasn't been run — worth calling out by name, because the
  // raw message reads like a bug rather than a missing setup step.
  const missingTable = /schema cache|PGRST205/i.test(error ?? '');

  // Keep the drawer showing live prices as refreshes land.
  const selectedRow = selected ? bySymbol.get(selected.symbol) ?? selected : null;

  // The summary panel reads whichever page is up: the shares, or the indices.
  const tiles = indexView ? indexBreadth : breadth;
  const tileFilter = indexView ? indexTile : breadthFilter;
  const setTileFilter = indexView ? setIndexTile : setBreadthFilter;
  const tileBase = indexView ? scopedIndices.length : screened.length;

  const pct = (n: number) =>
    tiles.priced === 0 ? '—' : `${Math.round((n / tiles.priced) * 100)}% of priced`;

  return (
    <div className="app" data-docked={selectedRow && docked ? '' : undefined}>
      <header className="topbar">
        <div className="brand">
          {/* The lockup, masked in and printed in ink by .brand-logo, which
              also swaps it for the monogram on a small phone. The heading keeps
              its text for anything that isn't looking at the pixels. */}
          <h1 className="brand-logo">
            <span className="sr-only">FiveAlpha</span>
          </h1>
          {/* iOS's large title, shown on a phone only: the section you are in,
              in place of the lockup. Hidden from assistive tech — the tab bar
              already says which section is selected. */}
          <span className="large-title" aria-hidden>
            {VIEWS.find((v) => v.id === view)?.label}
          </span>
          <span className="count num">
            {loading
              ? 'Loading…'
              : indexView
                ? `${shownIndices.length.toLocaleString('en-IN')} of ${indices.length.toLocaleString('en-IN')} indices`
                : reportView
                ? `${lists.length.toLocaleString('en-IN')} ${lists.length === 1 ? 'list' : 'lists'} · ${grouped.held.toLocaleString('en-IN')} symbols analysed`
                : watchlistView
                  ? `${active.name} · ${visible.length.toLocaleString('en-IN')} of ${active.symbols.length.toLocaleString('en-IN')} starred`
                  : `${listedOn} · ${visible.length.toLocaleString('en-IN')} of ${securities.length.toLocaleString('en-IN')} companies`}
          </span>
        </div>

        <div className="spacer" />

        <div className="search">
          <Icon name="search" size={18} />
          <input
            ref={searchRef}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={indexView ? 'Search indices' : 'Search symbol, company or ISIN'}
            aria-label={indexView ? 'Search indices' : 'Search shares'}
            // Tickers, not prose: no autocorrect turning TCS into "TVs", no
            // capital forced on the first letter, no red squiggles.
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            // The phone keyboard's return key reads "Search", and pressing it
            // puts the keyboard away so the results it was covering show.
            enterKeyHint="search"
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
          {/* The shortcut, where the thing it operates is — a legend nobody has
              to go looking for, and it disappears once you are typing. */}
          {search === '' && <kbd className="kbd-hint">/</kbd>}
        </div>

        <div className="spacer" />

        {/* Left of the theme picker, so the two icon buttons sit together and
            the account controls stay rightmost. Renders nothing at all when
            signed out — there is no `x-owner` header to read alerts with. */}
        <Alerts
          signedIn={Boolean(user)}
          // `joined` is the whole list, not the filtered view: an alert about a
          // symbol the current filters exclude must still open, and its ticker
          // is what the signal cache the panel reads is keyed on.
          lookup={(symbol) => bySymbol.get(symbol)}
          onOpen={setSelected}
          push={push}
          onEnablePush={() => {
            if (user) void registerDevice(user.username, { prompt: true }).then(setPush);
          }}
        />

        <ThemePicker />

        {/* Rightmost, where an account control is looked for. Absent entirely
            when sign-in is off, rather than showing a button that would sign
            nobody out. */}
        {user && (
          <>
            <span className="whoami" title={`Signed in as ${user.username}`}>
              {user.username}
            </span>
            <button className="btn ghost" onClick={onSignOut} title="Sign out">
              Sign out
            </button>
          </>
        )}
      </header>

      {/* Offline is a state of the whole page, so it is said once, across the
          top, rather than as a column of stale-looking figures. The data stays
          on screen — it is still the last true reading — and says how old it is. */}
      {!online && (
        <div className="offline-bar" role="status">
          <Icon name="wifiOff" size={16} />
          <span>
            <b>You’re offline.</b> Prices and signals resume when the connection returns
            {dataAsOf ? ` — the figures below are as of ${formatIstDateTime(dataAsOf)}.` : '.'}
          </span>
        </div>
      )}

      <div className="subbar">
        {/* Beside the filters rather than up in the header: it is the same kind
            of control — what the table below is showing — and the header ran
            out of room for it at laptop widths, where it landed on the brand.
            The count is of your watchlists, not the symbols in any one. */}
        <nav
          className="segmented viewnav"
          role="tablist"
          aria-label="Sections"
          onKeyDown={onTabListKeys}
        >
          {VIEWS.map(({ id, label, hint }) => (
            <button
              key={id}
              type="button"
              role="tab"
              // Roving: one tab stop for the set, arrows between them. One stop
              // per tab is what `role="tab"` exists to avoid.
              tabIndex={view === id ? 0 : -1}
              data-active={view === id}
              aria-selected={view === id}
              onClick={() => switchView(id)}
              title={hint}
            >
              <Icon
                name={id === 'watchlist' ? 'star' : id === 'indices' ? 'layers' : 'list'}
                size={18}
                className="viewnav-icon"
              />
              <span className="viewnav-label">{label}</span>
              {id === 'watchlist' && lists.length > 0 && (
                // Keyed so adding a list bumps the count, not just edits it.
                <span key={lists.length} className="viewnav-count num">
                  {lists.length}
                </span>
              )}
            </button>
          ))}
        </nav>

        {!pageView && (
          <Filters
            groups={filterGroups}
            advanced={advancedGroups}
            rules={rules}
            onRulesChange={setRules}
            resultCount={visible.length}
          />
        )}
        {/* Without this the table looks like it is losing rows: a signal filter
            excludes rows whose signal has not arrived. On a screen's shortlist
            that is a few seconds; on "All" it is a few thousand charts, so the
            note states the whole job rather than only what is left of it — and
            says what could not be read, because a blank cell nobody explained
            reads as "no signal" rather than "not fetched". */}
        {indexView ? null : signals.pending > 0 ? (
          <span className="subbar-note num">
            Reading signals · {(signals.total - signals.pending).toLocaleString('en-IN')} of{' '}
            {signals.total.toLocaleString('en-IN')}
            {signals.failed > 0 && ` · ${signals.failed.toLocaleString('en-IN')} unreadable`}
          </span>
        ) : signals.unavailable + signals.failed > 0 ? (
          // Stated against the list, not against the last retry pass. Failures
          // are re-asked, so once everything readable is read the pass is *only*
          // the leftovers — and "377 of 377 couldn't be read" reads as a total
          // failure when 5,323 of 5,700 had just been read fine.
          <span
            className="subbar-note"
            title={[
              signals.unavailable > 0 &&
                `${signals.unavailable.toLocaleString('en-IN')} have no signal from Yahoo — mostly NSE Emerge and BSE-only scrips. Their charts open from Upstox. That is an answer, not a fault, and it is not asked again today.`,
              signals.failed > 0 &&
                `${signals.failed.toLocaleString('en-IN')} errored and are not cached, so sorting again asks for them.`,
            ]
              .filter(Boolean)
              .join(' ')}
          >
            {(signals.unavailable + signals.failed).toLocaleString('en-IN')} of{' '}
            {screened.length.toLocaleString('en-IN')} have no signal
          </span>
        ) : null}
      </div>

      {/* Same slot, because it is the same job: the thing that decides what the
          table underneath is showing. A screen in one section, a list in the
          other. */}
      {indexView ? (
        <div className="screenbar">
          <div className="screenbar-row">
            <div className="segmented" role="group" aria-label="Which indices">
              <button
                type="button"
                data-active={indexScope === 'main'}
                onClick={() => setIndexScope('main')}
                title="Indices with futures and options: NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY, SENSEX and the like"
              >
                Main <span className="num idx-count">{indexCounts.main}</span>
              </button>
              <button type="button" data-active={indexScope === 'all'} onClick={() => setIndexScope('all')}>
                All <span className="num idx-count">{indexCounts.all}</span>
              </button>
            </div>
          </div>
        </div>
      ) : watchlistView ? (
        <WatchlistBar shown={visible.length} pane={wlPane} onPane={setWlPane} />
      ) : (
        <ScreenBar
          screen={ALL_TIME_HIGH_BREAKOUT}
          matches={screenMatches}
          shown={screened.length}
          matchesOnly={matchesOnly}
          onMatchesOnlyChange={setMatchesOnly}
        />
      )}

      {/* Breadth across whatever the current filter selects — the closest thing
          this dataset has to a market summary. The report page states its own,
          per list, and has no table for these to filter. */}
      {/* Not over a list that failed to load: a row of zeros is not a reading. */}
      {!reportView && !(indexView && indexError && indices.length === 0) && (
      <section className="summary" aria-label="Market breadth">
        {BREADTH_TILES.map((tile, i) => {
          const value = tiles[tile.key];
          const sub = tile.signal
            ? tiles.read === 0
              ? indexView
                ? 'none read yet'
                : 'click to read charts'
              : `of ${tiles.read.toLocaleString('en-IN')} read`
            : tile.key === 'priced'
              ? `of ${tileBase.toLocaleString('en-IN')} shown`
              : pct(value);
          return (
            <button
              key={tile.key}
              type="button"
              className={`stat${tileFilter === tile.key ? ' active' : ''}`}
              // Its place in the entrance stagger — see `.stat` in index.css.
              style={{ '--i': i } as React.CSSProperties}
              aria-pressed={tileFilter === tile.key}
              title={`${indexView ? INDEX_TITLE[tile.key] : tile.title}. Click to show only these.`}
              onClick={() => setTileFilter((f) => (f === tile.key ? null : tile.key))}
            >
              <div className="stat-label">{tile.label}</div>
              <div className={`stat-value num ${tile.tone}`}>
                {loading ? <Bone className="sk-stat" /> : <Count value={value} />}
              </div>
              <div className="stat-sub">{loading ? <Bone className="sk-stat-sub" /> : sub}</div>
            </button>
          );
        })}
        {/* The day's breadth as one line along the panel's foot: advancing,
            unchanged and declining in proportion. The tiles above state the
            same counts, so this is for the eye only. */}
        <div
          className="breadth-bar"
          aria-hidden
          style={
            { '--b-up': tiles.up, '--b-flat': tiles.flat, '--b-down': tiles.down } as React.CSSProperties
          }
        >
          <span className="b-up" />
          <span className="b-flat" />
          <span className="b-down" />
        </div>
      </section>
      )}

      {reportView ? (
        <WatchlistsReport
          lists={lists}
          activeId={activeId}
          grouped={grouped}
          bySymbol={bySymbol}
          matchSymbols={screenMatches.symbols}
          version={signals.version}
          pending={signals.pending}
          affordable={reportAffordable}
          loading={loading}
          onOpenList={(id) => {
            setActiveList(id);
            setWlPane('list');
          }}
          onSelect={setSelected}
        />
      ) : indexView ? (
        <IndexList
          indices={shownIndices}
          quotes={quotes}
          loading={loading}
          quotesLoaded={quotesLoaded}
          search={search}
          scope={indexScope}
          tileFiltered={indexTile !== null}
          error={indexError}
          onRetry={retry}
          selectedKey={selectedRow?.symbol}
          onSelect={(key) => setSelected(bySymbol.get(key) ?? null)}
        />
      ) : (
      <main className="content">
        <div className="card">
          {loading ? (
            // Rows shaped like the ones on their way, rather than a message in
            // an empty card: the screen is already the screen while it fills.
            <ListSkeleton caption="Reading the equity list…" />
          ) : error && securities.length === 0 ? (
            <div className="center-msg" style={{ flex: 1 }}>
              <strong>Couldn’t load the equity list</strong>
              <span>{error}</span>
              {/* A migration not yet run is the one cause a retry cannot fix. */}
              {missingTable ? (
                <span>
                  The list view doesn’t exist yet. Run{' '}
                  <code>supabase/migrations/0018_upstox_universe.sql</code> in the Supabase SQL
                  Editor, then the <code>sync-securities</code> function once.
                </span>
              ) : (
                <button type="button" className="btn" onClick={retry}>
                  Try again
                </button>
              )}
            </div>
          ) : (
            <StockTable
              rows={visible}
              quotesLoaded={quotesLoaded}
              sorting={sorting}
              onSortingChange={setSorting}
              signalSortable={signalFilterAffordable}
              selectedSymbol={selectedRow?.symbol ?? null}
              onSelect={setSelected}
              empty={
                watchlistView && active.symbols.length === 0
                  ? {
                      icon: 'star',
                      title: `${active.name} is empty`,
                      body: 'Star a share in the Screener — the star beside its symbol — and it is filed here.',
                    }
                  : search.trim() !== ''
                    ? {
                        icon: 'search',
                        title: `Nothing matches “${search.trim()}”`,
                        body: 'Check the spelling, or search by ISIN. Filters still apply to search results.',
                      }
                    : {
                        icon: 'filters',
                        title: 'No shares pass these filters',
                        body: 'Loosen one of them, or clear them all from Filters.',
                      }
              }
            />
          )}
        </div>
      </main>
      )}

      {/* Source and market state are status, not filters — they live beside the
          other provenance rather than competing with the filter chips. */}
      <footer className="statusbar">
        <span className="pill">
          <span className={`dot${quotesLoaded ? '' : ' busy'}`} />
          {liveConnected ? 'Upstox live' : 'Upstox'}
        </span>

        {/* Live streams; Every minute closes the socket and the minute read
            that ran underneath it for whatever it did not cover takes all of it. */}
        <div
          className="segmented"
          role="group"
          aria-label="Price updates"
          title="Live streams Upstox prices while the market is open. Every minute asks Upstox once a minute."
        >
          <button type="button" data-active={livePrices} onClick={() => setLivePrices(true)}>
            Live
          </button>
          <button type="button" data-active={!livePrices} onClick={() => setLivePrices(false)}>
            Every minute
          </button>
        </div>

        <span
          className="pill"
          title={
            marketOpen ? 'NSE & BSE 09:15–15:30 IST' : 'Outside 09:15–15:30 IST, Mon–Fri'
          }
        >
          <span className={`dot${marketOpen ? '' : ' off'}`} />
          Market {marketOpen ? 'open' : 'closed'}
        </span>

        {error && securities.length > 0 && <span style={{ color: 'var(--down)' }}>{error}</span>}

        {/* The age of the prices themselves: the exchange's print time, not
            when the page last asked. Out of hours that is the closing print. */}
        <span
          style={stale ? { color: 'var(--down)', fontWeight: 600 } : undefined}
          title={dataAsOf ? `Price printed ${dataAsOf.toISOString()}` : undefined}
        >
          {dataAsOf
            ? `Prices as of ${formatIstDateTime(dataAsOf)} · ${formatAge(dataAsOf, now)}`
            : 'Prices pending'}
        </span>

        {/* The screen list, said exactly the way the prices are said above —
            same wording, same clock, same staleness rule. The two are written by
            the same five-minute cron, so anything that stalls one and not the
            other should be visible by the two lines disagreeing. */}
        <span
          style={screenStale ? { color: 'var(--down)', fontWeight: 600 } : undefined}
          title={
            screenMatches.fetchedAt
              ? `Chartink scraped ${screenMatches.fetchedAt.toISOString()} by sync-screen, every 5 min through the session`
              : undefined
          }
        >
          {screenMatches.fetchedAt
            ? `Screen as of ${formatIstDateTime(screenMatches.fetchedAt)} · ${formatAge(
                screenMatches.fetchedAt,
                now,
              )}`
            : 'Screen pending'}
        </span>

        <div className="spacer" />

        <span style={{ color: 'var(--on-surface-faint)' }}>
          Lists and prices: Upstox (NSE book where dual-listed) · exchange print time, not for trading
        </span>
      </footer>

      {selectedRow && (
        // No fallback: the panel slides in when it is ready, which after the
        // idle prefetch is the same frame.
        <Suspense fallback={null}>
          <StockDetail
            docked={docked}
            security={selectedRow}
            quote={selectedRow.quote}
            cls={selectedRow.cls}
            onClose={() => setSelected(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
