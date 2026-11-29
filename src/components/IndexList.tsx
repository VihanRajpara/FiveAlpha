import { useEffect, useMemo, useState } from 'react';
import type { MarketIndex } from '../lib/market';
import { formatDate, formatPercent, formatPrice } from '../lib/format';
import { formatGap, MAPO_HIGH, MAPO_LOW, MAPO_MID, signalGapPct } from '../lib/signals';
import type { Quote } from '../types';
import { Icon } from './Icon';
import { Pager } from './Pager';
import { MapoMeter } from './StockTable';
import { ListSkeleton } from './Skeleton';
import { WatchPicker } from './WatchPicker';

export type IndexScope = 'main' | 'all';

type Col = 'idx' | 'symbol' | 'name' | 'ltp' | 'pts' | 'pct' | 'side' | 'at' | 'gap' | 'mapo';

interface Row {
  index: MarketIndex;
  quote: Quote | undefined;
}

const num = (v: number | null | undefined) => (typeof v === 'number' ? v : null);

/** What each sortable column sorts on. Text sorts A→Z first, figures high→low. */
const SORT: Partial<Record<Col, { text?: boolean; of: (r: Row) => string | number | null }>> = {
  symbol: { text: true, of: (r) => r.index.symbol ?? r.index.name },
  name: { text: true, of: (r) => r.index.name },
  ltp: { of: (r) => num(r.quote?.price) },
  pts: { of: (r) => num(r.quote?.change) },
  pct: { of: (r) => num(r.quote?.changePercent) },
  side: { text: true, of: (r) => r.index.reading?.signal?.side ?? null },
  at: { of: (r) => num(r.index.reading?.signal?.price) },
  gap: {
    of: (r) => {
      const s = r.index.reading?.signal;
      return s ? signalGapPct(s, r.quote?.price) : null;
    },
  },
  mapo: { of: (r) => num(r.index.reading?.mapo?.above) },
};

const COLUMNS: { id: Col; label: string; right?: boolean; edge?: string }[] = [
  { id: 'idx', label: '#', right: true },
  { id: 'symbol', label: 'Symbol' },
  { id: 'name', label: 'Index' },
  { id: 'ltp', label: 'LTP', right: true },
  { id: 'pts', label: 'Chg', right: true },
  { id: 'pct', label: 'Chg %', right: true },
  { id: 'side', label: 'Signal', edge: 'group-start' },
  { id: 'at', label: 'At', right: true },
  { id: 'gap', label: 'Gap', right: true },
  { id: 'mapo', label: 'MAPO', right: true, edge: 'group-end' },
];

/**
 * Every NSE and BSE index as one table, like the Screener's: live LTP and the
 * day's change, and the UT Bot signal read overnight from Upstox
 * (sync-technicals?indices=1). Opens on the indices with futures and options —
 * NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY, SENSEX… — with All a tap away.
 */
export function IndexList({
  indices,
  quotes,
  loading,
  quotesLoaded,
  search,
  scope,
  tileFiltered,
  error,
  onRetry,
  selectedKey,
  onSelect,
}: {
  indices: MarketIndex[];
  quotes: Map<string, Quote>;
  loading: boolean;
  quotesLoaded: boolean;
  search: string;
  scope: IndexScope;
  /** A breadth tile is cutting the list, so an empty one says how to undo it. */
  tileFiltered: boolean;
  /** Why the list did not load, if it did not: said as that, not as an empty list. */
  error: string | null;
  onRetry: () => void;
  /** The index whose sheet is open. */
  selectedKey: string | undefined;
  /** Open an index's sheet: its chart, signal and day, as a share's. */
  onSelect: (key: string) => void;
}) {
  const [sort, setSort] = useState<{ id: Col; desc: boolean }>({
    id: 'symbol',
    desc: false,
  });
  const [page, setPage] = useState({ index: 0, size: 50 });

  const rows = useMemo(() => {
    const list: Row[] = indices.map((index) => ({
      index,
      quote: quotes.get(index.key),
    }));
    const by = SORT[sort.id];
    if (!by) return list;
    const dir = sort.desc ? -1 : 1;
    return list.sort((a, b) => {
      const x = by.of(a);
      const y = by.of(b);
      // Blanks last whichever way round, as the Screener sorts them.
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
      return (typeof x === 'string' ? x.localeCompare(y as string) : x - (y as number)) * dir;
    });
  }, [indices, quotes, sort]);

  // Back to the first page when the list changes under it (Main / All, a search)
  // or its order does — as the Screener does. Keyed on the count, so a price
  // landing does not throw you back to page one.
  useEffect(() => setPage((p) => (p.index === 0 ? p : { ...p, index: 0 })), [rows.length, sort]);
  const shown = rows.slice(page.index * page.size, (page.index + 1) * page.size);

  const sortBy = (id: Col) => {
    const by = SORT[id];
    if (!by) return;
    setSort((s) => (s.id === id ? { id, desc: !s.desc } : { id, desc: !by.text }));
  };

  return (
    <section className="report idx" aria-label="Indices">
      {loading ? (
        <ListSkeleton caption="Reading the index list…" />
      ) : error && indices.length === 0 && !search.trim() && !tileFiltered ? (
        <div className="center-msg report-empty">
          <strong>Couldn’t load the index list</strong>
          <span>{error}</span>
          <button type="button" className="btn" onClick={onRetry}>
            Try again
          </button>
        </div>
      ) : rows.length === 0 ? (
        <div className="center-msg report-empty">
          <strong>
            {search.trim()
              ? `Nothing matches “${search.trim()}”`
              : tileFiltered
                ? 'No indices in this group'
                : 'No indices yet'}
          </strong>
          <span>
            {search.trim()
              ? scope === 'main'
                ? 'Search covers the main indices. Switch to All to search every index.'
                : 'Search by symbol or name, like BANKNIFTY or Nifty Auto.'
              : tileFiltered
                ? 'Click the highlighted figure above again to show every index.'
                : 'The list arrives with the daily sync of the Upstox instrument list.'}
          </span>
        </div>
      ) : (
        <div className="idx-panel">
          <div className="idx-table" role="grid" aria-label="Indices" aria-rowcount={rows.length + 1}>
            <div className="thead grid-row" role="row">
              {COLUMNS.map((c) => {
                const sortable = Boolean(SORT[c.id]);
                const sorted = sort.id === c.id ? (sort.desc ? 'desc' : 'asc') : null;
                return (
                  <div
                    key={c.id}
                    role="columnheader"
                    data-col={c.id}
                    aria-sort={
                      !sortable
                        ? undefined
                        : sorted === 'asc'
                          ? 'ascending'
                          : sorted === 'desc'
                            ? 'descending'
                            : 'none'
                    }
                    tabIndex={sortable ? 0 : undefined}
                    className={['th', `c-${c.id}`, c.right && 'right', c.edge, !sortable && 'th-static']
                      .filter(Boolean)
                      .join(' ')}
                    onClick={() => sortBy(c.id)}
                    onKeyDown={(e) => {
                      if (!sortable || (e.key !== 'Enter' && e.key !== ' ')) return;
                      e.preventDefault();
                      sortBy(c.id);
                    }}
                  >
                    {c.label}
                    {sorted && <Icon name="up" size={8} className="caret" data-dir={sorted} />}
                  </div>
                );
              })}
            </div>
            {shown.map((r, i) => (
              <IndexRow
                key={r.index.key}
                n={page.index * page.size + i + 1}
                row={r}
                loaded={quotesLoaded}
                showFno={scope === 'all'}
                selected={r.index.key === selectedKey}
                onSelect={onSelect}
              />
            ))}
          </div>
          <Pager
            pageIndex={page.index}
            pageSize={page.size}
            total={rows.length}
            onPage={(index) => setPage((p) => ({ ...p, index }))}
            onPageSize={(size) => setPage({ index: 0, size })}
          />
        </div>
      )}
    </section>
  );
}

function IndexRow({
  n,
  row,
  loaded,
  showFno,
  selected,
  onSelect,
}: {
  n: number;
  row: Row;
  loaded: boolean;
  showFno: boolean;
  selected: boolean;
  onSelect: (key: string) => void;
}) {
  const { index, quote } = row;
  const price = quote?.price ?? null;
  const change = quote?.change ?? null;
  const pct = quote?.changePercent ?? null;
  const signal = index.reading?.signal ?? null;
  const mapo = index.reading?.mapo ?? null;
  const gap = signal ? signalGapPct(signal, price) : null;
  const tone = (v: number) => (v >= 0 ? 'up' : 'down');
  const dash = loaded ? <span className="num muted-dash">—</span> : <span className="skeleton" />;
  const age = signal
    ? signal.age === 0
      ? 'today'
      : `${signal.age} ${signal.age === 1 ? 'bar' : 'bars'}`
    : '';

  return (
    <div
      className="tr grid-row"
      role="row"
      tabIndex={0}
      aria-selected={selected}
      data-selected={selected}
      onClick={() => onSelect(index.key)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        onSelect(index.key);
      }}
    >
      <div role="gridcell" className="td idx right c-idx">
        {n}
      </div>
      <div role="gridcell" className="td sym c-symbol" title={index.name}>
        <WatchPicker symbol={index.key} />
        {index.symbol ?? index.name}
        {index.exchange === 'BSE' && <span className="badge exch exch-BSE">BSE</span>}
        {showFno && index.fno && <span className="badge fno">F&amp;O</span>}
      </div>
      <div role="gridcell" className="td name c-name" title={index.name}>
        {index.name}
      </div>
      <div role="gridcell" className="td right c-ltp">
        {price !== null ? <span className="num">{formatPrice(price)}</span> : dash}
      </div>
      <div role="gridcell" className="td right c-pts">
        {change !== null ? (
          <span className={`num ${tone(change)}`}>
            {change >= 0 ? '+' : '−'}
            {formatPrice(Math.abs(change))}
          </span>
        ) : (
          dash
        )}
      </div>
      <div role="gridcell" className="td right c-pct">
        {pct !== null ? (
          <span className={`chg-chip num ${tone(pct)}`}>
            <Icon name={pct >= 0 ? 'up' : 'down'} size={9} className="arrow" />
            {formatPercent(pct)}
          </span>
        ) : (
          dash
        )}
      </div>
      <div role="gridcell" className="td group-start c-side">
        {signal ? (
          <span className={`sig sig-inline ${signal.side === 'BUY' ? 'up' : 'down'}`} title={`${age} ago`}>
            <span className="sig-badge">{signal.side}</span>
            <span className="sig-when">{formatDate(signal.date)}</span>
          </span>
        ) : (
          <span className="num muted-dash" title={index.reading ? 'No signal in two years' : 'Not read yet'}>
            —
          </span>
        )}
      </div>
      <div role="gridcell" className="td right c-at">
        {signal ? (
          <span className="num">{formatPrice(signal.price)}</span>
        ) : (
          <span className="num muted-dash">—</span>
        )}
      </div>
      <div role="gridcell" className="td right c-gap">
        {gap !== null ? (
          <span className={`num ${tone(gap)}`}>{formatGap(gap)}</span>
        ) : (
          <span className="num muted-dash">—</span>
        )}
      </div>
      <div role="gridcell" className="td right group-end c-mapo">
        {mapo ? (
          <span
            className={`num ${mapo.above > MAPO_MID ? 'up' : 'down'}${
              mapo.above >= MAPO_HIGH || mapo.above <= MAPO_LOW ? ' sig-score strong' : ''
            }`}
            title={`Above ${mapo.above.toFixed(1)}% of its 5–100 day averages`}
          >
            {mapo.above.toFixed(0)}
          </span>
        ) : (
          <span className="num muted-dash">—</span>
        )}
      </div>

      {/* The phone's signal line, as on a share row: the columns above fold into
          it, MAPO and its meter at the end. Hidden where the columns show. */}
      <div role="gridcell" className="td c-strip">
        {signal ? (
          <span className={`sig-strip ${signal.side === 'BUY' ? 'up' : 'down'}`}>
            <span className="sig-badge">{signal.side}</span>
            <span className="num sig-strip-at">{formatPrice(signal.price)}</span>
            <span className="sig-strip-when">
              {gap !== null && <b className={`num ${tone(gap)}`}>{formatGap(gap)}</b>}
              {/* Dropped under 360px, as on a share row, to leave MAPO its room. */}
              <span className="sig-strip-age">
                {gap !== null && ' · '}
                {age}
              </span>
            </span>
          </span>
        ) : (
          <span className="sig-strip muted">
            <span className="sig-strip-when">
              {index.reading ? 'No signal in two years' : 'No signal yet'}
            </span>
          </span>
        )}
        <MapoMeter ticker={index.key} />
      </div>
    </div>
  );
}
