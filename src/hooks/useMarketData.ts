import { describeError } from '../lib/format';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { classify } from '../lib/classification';
import { isMarketOpen } from '../lib/format';
import { fetchPrices, loadIndices, loadMarket, mergePrints, type MarketIndex, type Print } from '../lib/market';
import { supabase } from '../lib/supabaseClient';
import { decodeFeed, FEED_KEY_LIMIT, instrumentKey, subscribeFrame, type Tick } from '../lib/upstoxFeed';
import type { Classification, Quote, Security } from '../types';

/**
 * How often prices are re-read from Upstox while the market is open, for
 * whatever the live socket is not streaming (all of it, with Live off or the
 * socket refused). The tab must be visible: nobody is reading a hidden one.
 */
const POLL_INTERVAL_MS = 60_000;

/**
 * How often live ticks reach the table. Each flush is one new quotes map and a
 * re-render of everything derived from it, so ticks are pooled rather than
 * applied as they land: a phone re-rendering per frame would stutter.
 */
const LIVE_FLUSH_MS = 2_000;

/** The person's choice of price updates, per browser. Absent means live. */
const LIVE_PREF_KEY = 'fivealpha.livePrices';

export interface MarketData {
  securities: Security[];
  /** Every NSE and BSE index; each one's price is in `quotes` under its key. */
  indices: MarketIndex[];
  /** Per symbol: the metrics from the list read, with Upstox prices merged on. */
  quotes: Map<string, Quote>;
  /** Symbol → F&O / cap band. Complete once `loading` is false. */
  classification: Map<string, Classification>;
  loading: boolean;
  /**
   * True once the first price read has answered, successfully or not. Before
   * it a missing price is "not yet" and shimmers; after it, "none" and reads —.
   */
  quotesLoaded: boolean;
  error: string | null;
  /** Why the index list did not load, when it did not. The shares are unaffected. */
  indexError: string | null;
  /** Read both lists again, after a failure. */
  retry: () => void;
  /** The newest print time among the prices: how fresh they are, not when they were asked for. */
  dataAsOf: Date | null;
  /** The person's choice: stream Upstox prices (true) or the minute read only. */
  livePrices: boolean;
  setLivePrices: (on: boolean) => void;
  /** Whether the Upstox socket is open and feeding prices right now. */
  liveConnected: boolean;
}

export function useMarketData(): MarketData {
  const [securities, setSecurities] = useState<Security[]>([]);
  const [indices, setIndices] = useState<MarketIndex[]>([]);
  const [quotes, setQuotes] = useState<Map<string, Quote>>(new Map());
  const [classification, setClassification] = useState<Map<string, Classification>>(new Map());
  const [loading, setLoading] = useState(true);
  const [quotesLoaded, setQuotesLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [indexError, setIndexError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const [livePrices, setLivePricesState] = useState(() => {
    try {
      return localStorage.getItem(LIVE_PREF_KEY) !== 'off';
    } catch {
      return true;
    }
  });
  const [liveConnected, setLiveConnected] = useState(false);
  const setLivePrices = useCallback((on: boolean) => {
    setLivePricesState(on);
    try {
      localStorage.setItem(LIVE_PREF_KEY, on ? 'on' : 'off');
    } catch {
      // Private mode: the choice holds for this visit.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (attempt > 0) {
      setLoading(true);
      setError(null);
      setIndexError(null);
    }
    // Together, so the instrument keys are settled once and one price read
    // covers both; settled apart, so either list failing costs only its own
    // section and says why.
    void Promise.allSettled([loadMarket(), loadIndices()]).then(([market, index]) => {
      if (cancelled) return;
      if (index.status === 'fulfilled') setIndices(index.value);
      else {
        console.warn('Index list unavailable', index.reason);
        setIndexError(describeError(index.reason));
      }
      if (market.status === 'fulfilled') {
        const { securities: list, metrics } = market.value;
        const held = new Map(metrics.map((q) => [q.symbol, q]));
        setSecurities(list);
        setQuotes(held);
        setClassification(classify(list, held));
      } else {
        console.warn('Equity list unavailable', market.reason);
        setError(describeError(market.reason));
      }
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  /** Instrument key ↔ symbol. NSE keys first, so the socket's cap trims BSE-only rows, which trade least. */
  const { keys, symbolOf } = useMemo(() => {
    const bySymbol = new Map<string, string>();
    // An index is its own symbol: its prints land in `quotes` under its key.
    for (const i of indices) bySymbol.set(i.key, i.key);
    for (const s of securities) {
      const key = instrumentKey(s.isin, s.exchanges);
      if (key && !bySymbol.has(key)) bySymbol.set(key, s.symbol);
    }
    // Indices first, then NSE: the feed takes the first FEED_KEY_LIMIT, and the
    // minute read covers whatever it does not.
    const rank = (k: string) => (k.includes('_INDEX|') ? 0 : k.startsWith('NSE_EQ') ? 1 : 2);
    const ordered = [...bySymbol.keys()].sort((a, b) => rank(a) - rank(b));
    return { keys: ordered, symbolOf: bySymbol };
  }, [securities, indices]);

  /** Keys the live socket is streaming right now; the minute read leaves them to it. */
  const streamed = useRef<Set<string>>(new Set());
  const reading = useRef(false);

  const readPrices = useCallback(
    async (wanted: string[]) => {
      if (wanted.length === 0 || reading.current) return;
      reading.current = true;
      try {
        const prints: Print[] = [];
        for (const [key, price, previousClose, at] of await fetchPrices(wanted)) {
          const symbol = symbolOf.get(key);
          // A literal 0 is not a price: dormant scrips report one.
          if (symbol && price !== null && price > 0) prints.push({ symbol, price, previousClose, at });
        }
        setQuotes((prev) => mergePrints(prev, prints));
        setError(null);
      } catch (err) {
        // The prices on screen are the last good ones; the next read tries again.
        console.warn('Upstox price read failed; keeping the prices on screen', err);
        setError('Couldn’t reach Upstox for prices');
      } finally {
        reading.current = false;
        // Set on failure too: leaving every cell shimmering after an error is the worse lie.
        setQuotesLoaded(true);
      }
    },
    [symbolOf],
  );

  /**
   * The minute read. The first read takes everything, open market or not —
   * Upstox answers out of hours with the last print and its time. After that,
   * only during the session, only while visible, and only what the socket is
   * not already streaming. Coming back to the tab reads at once.
   */
  useEffect(() => {
    if (keys.length === 0) return;
    void readPrices(keys);
    const poll = () => {
      if (document.visibilityState !== 'visible' || !isMarketOpen()) return;
      void readPrices(keys.filter((k) => !streamed.current.has(k)));
    };
    const timer = setInterval(poll, POLL_INTERVAL_MS);
    document.addEventListener('visibilitychange', poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [keys, readPrices]);

  /**
   * Live prices: Upstox's feed, straight into the quotes map.
   *
   * Open only while someone is looking and the market is open: Upstox allows
   * two feed connections per account, and a background tab holding one would
   * lock out the phone. The minute tick retries a refused or dropped socket,
   * and until it is back the minute read covers every key again.
   */
  useEffect(() => {
    if (!supabase || !livePrices || keys.length === 0) return;
    const client = supabase;
    const subscribed = keys.slice(0, FEED_KEY_LIMIT);

    let socket: WebSocket | null = null;
    let opening = false;
    let stopped = false;
    const ticks = new Map<string, Tick>();

    const flush = setInterval(() => {
      if (ticks.size === 0) return;
      const prints: Print[] = [];
      for (const t of ticks.values()) {
        const symbol = symbolOf.get(t.key);
        if (symbol) {
          prints.push({
            symbol,
            price: t.ltp,
            previousClose: t.cp > 0 ? t.cp : null,
            at: new Date(t.ltt || Date.now()).toISOString(),
          });
        }
      }
      ticks.clear();
      setQuotes((prev) => mergePrints(prev, prints));
    }, LIVE_FLUSH_MS);

    const dropped = () => {
      streamed.current = new Set();
      if (!stopped) setLiveConnected(false);
    };

    const close = () => {
      socket?.close();
      socket = null;
      dropped();
    };

    const open = async () => {
      if (socket || opening || stopped) return;
      opening = true;
      try {
        const { data, error } = await client.functions.invoke<{ url?: string }>('upstox-feed');
        if (error || !data?.url) throw error ?? new Error('upstox-feed returned no URL');
        if (stopped) return;
        const ws = new WebSocket(data.url);
        ws.binaryType = 'arraybuffer';
        socket = ws;
        ws.onopen = () => {
          ws.send(subscribeFrame(subscribed));
          streamed.current = new Set(subscribed);
          setLiveConnected(true);
        };
        ws.onmessage = (e) => {
          for (const t of decodeFeed(e.data as ArrayBuffer)) ticks.set(t.key, t);
        };
        ws.onclose = () => {
          if (socket !== ws) return;
          socket = null;
          dropped();
        };
      } catch (err) {
        console.warn('Live prices unavailable; staying on the minute read', err);
      } finally {
        opening = false;
      }
    };

    const check = () => {
      if (document.visibilityState === 'visible' && isMarketOpen()) void open();
      else close();
    };

    check();
    const timer = setInterval(check, POLL_INTERVAL_MS);
    document.addEventListener('visibilitychange', check);

    return () => {
      clearInterval(timer);
      clearInterval(flush);
      document.removeEventListener('visibilitychange', check);
      close();
      stopped = true;
      setLiveConnected(false);
    };
  }, [livePrices, keys, symbolOf]);

  const dataAsOf = useMemo(() => {
    let newest = 0;
    for (const q of quotes.values()) {
      const t = q.updatedAt ? Date.parse(q.updatedAt) : NaN;
      if (Number.isFinite(t) && t > newest) newest = t;
    }
    return newest > 0 ? new Date(newest) : null;
  }, [quotes]);

  return {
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
  };
}
