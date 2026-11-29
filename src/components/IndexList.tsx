import type { MarketIndex } from '../lib/market';
import { formatPercent, formatPrice } from '../lib/format';
import { formatGap, signalGapPct } from '../lib/signals';
import type { Quote } from '../types';
import { Icon } from './Icon';
import { ListSkeleton } from './Skeleton';

const EXCHANGES = [
  ['NSE', 'NSE indices'],
  ['BSE', 'BSE indices'],
] as const;

/**
 * Every NSE and BSE index: live price and the day's change, and the UT Bot
 * signal read overnight from Upstox (sync-technicals?indices=1). One grouped
 * list per exchange, rows read like the share rows: name and signal on the
 * left, price and its change on the right.
 */
export function IndexList({
  indices,
  quotes,
  loading,
  quotesLoaded,
  search,
}: {
  indices: MarketIndex[];
  quotes: Map<string, Quote>;
  loading: boolean;
  quotesLoaded: boolean;
  search: string;
}) {
  if (loading) {
    return (
      <section className="report idx" aria-label="Indices">
        <ListSkeleton caption="Reading the index list…" />
      </section>
    );
  }

  const groups = EXCHANGES.map(([exchange, title]) => ({
    exchange,
    title,
    rows: indices.filter((i) => i.exchange === exchange),
  })).filter((g) => g.rows.length > 0);

  return (
    <section className="report idx" aria-label="Indices">
      {groups.length === 0 ? (
        <div className="center-msg report-empty">
          {search.trim() ? (
            <>
              <strong>Nothing matches “{search.trim()}”</strong>
              <span>Search by the index’s name, like Nifty Bank or Sensex.</span>
            </>
          ) : (
            <>
              <strong>No indices yet</strong>
              <span>The list arrives with the daily sync of the Upstox instrument list.</span>
            </>
          )}
        </div>
      ) : (
        groups.map((g) => (
          <div key={g.exchange}>
            <h2 className="report-h">
              {g.title} <span className="num">{g.rows.length}</span>
            </h2>
            <ul className="idx-list">
              {g.rows.map((index) => (
                <IndexRow key={index.key} index={index} quote={quotes.get(index.key)} loaded={quotesLoaded} />
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}

function IndexRow({ index, quote, loaded }: { index: MarketIndex; quote: Quote | undefined; loaded: boolean }) {
  const price = quote?.price ?? null;
  const change = quote?.change ?? null;
  const pct = quote?.changePercent ?? null;
  const signal = index.reading?.signal ?? null;
  const gap = signal ? signalGapPct(signal, price) : null;

  return (
    <li className="idx-row">
      <span className="idx-name">{index.name}</span>

      {signal ? (
        <span className={`sig-strip idx-sig ${signal.side === 'BUY' ? 'up' : 'down'}`}>
          <span className="sig-badge">{signal.side}</span>
          <span className="num sig-strip-at">{formatPrice(signal.price)}</span>
          <span className="sig-strip-when">
            {gap !== null && (
              <>
                <b className={`num ${gap >= 0 ? 'up' : 'down'}`}>{formatGap(gap)}</b>
                <span className="sr-only"> from signal</span>
                {' · '}
              </>
            )}
            {signal.age === 0 ? 'today' : `${signal.age} ${signal.age === 1 ? 'bar' : 'bars'}`}
          </span>
        </span>
      ) : (
        <span className="sig-strip idx-sig muted">
          <span className="sig-strip-when">{index.reading ? 'No signal in two years' : 'No signal yet'}</span>
        </span>
      )}

      <span className="idx-price num">{price !== null ? formatPrice(price) : loaded ? '—' : <span className="skeleton" />}</span>

      <span className={`idx-pts num ${change !== null && change < 0 ? 'down' : 'up'}`}>
        {change !== null ? `${change >= 0 ? '+' : '−'}${formatPrice(Math.abs(change))}` : ''}
      </span>

      <span className="idx-chg">
        {pct !== null && (
          <span className={`chg-chip num ${pct >= 0 ? 'up' : 'down'}`}>
            <Icon name={pct >= 0 ? 'up' : 'down'} size={9} className="arrow" />
            {formatPercent(pct)}
          </span>
        )}
      </span>
    </li>
  );
}
