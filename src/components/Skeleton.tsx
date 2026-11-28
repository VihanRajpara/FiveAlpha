/**
 * Loading placeholders, the iOS way: grey shapes where the content will land,
 * under one slow sheen (`.sk` in index.css). Presentational only — every caller
 * decides when to show one from the loading state it already has.
 */

/** One grey bar. Its size and shape come from the class. */
export function Bone({ className = '' }: { className?: string }) {
  return <i className={`sk ${className}`.trim()} aria-hidden />;
}

const times = (n: number) => Array.from({ length: n }, (_, i) => i);

/**
 * The stock list while it is fetched, shaped like the rows that replace it:
 * the grouped list's cards on a phone, table lines on a wider screen. The same
 * markup serves both; index.css lays it out per width.
 */
export function ListSkeleton({ caption, rows = 9 }: { caption: string; rows?: number }) {
  return (
    <div className="sk-wrap" role="status" aria-label={caption}>
      <p className="sk-caption">
        <span className="spinner spinner-sm" aria-hidden />
        {caption}
      </p>
      <div className="sk-list" aria-hidden>
        {times(rows).map((i) => (
          <div className="sk-row" key={i}>
            <div className="sk-line">
              <Bone className="sk-sym" />
              <Bone className="sk-price" />
            </div>
            <div className="sk-line">
              <Bone className="sk-name" />
              <Bone className="sk-pill" />
            </div>
            <div className="sk-line sk-sig">
              <Bone className="sk-badge" />
              <Bone className="sk-text" />
            </div>
            <div className="sk-figs">
              {times(4).map((f) => (
                <Bone key={f} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** A block of label/value facts — the stock sheet's signal and fundamentals —
 *  in the same `.facts` grid the real values fill. */
export function FactsSkeleton({ label, count = 6 }: { label: string; count?: number }) {
  return (
    <dl className="facts" role="status" aria-label={label}>
      {times(count).map((i) => (
        <div className="fact" key={i}>
          <dt>
            <Bone className="sk-dt" />
          </dt>
          <dd>
            <Bone className="sk-dd" />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A few two-line rows, for a list whose items are text (the alerts). */
export function LinesSkeleton({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div className="sk-lines" role="status" aria-label={label}>
      {times(rows).map((i) => (
        <div className="sk-lines-row" key={i}>
          <Bone className="sk-l1" />
          <Bone className="sk-l2" />
        </div>
      ))}
    </div>
  );
}
