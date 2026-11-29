import { Icon } from './Icon';
import { SelectMenu } from './SelectMenu';

const PAGE_SIZES = [25, 50, 100, 250];

/**
 * Rows per page, the range shown, and first / previous / next / last. One
 * pager for the Screener's table and the index table, so they page alike.
 */
export function Pager({
  pageIndex,
  pageSize,
  total,
  onPage,
  onPageSize,
}: {
  pageIndex: number;
  pageSize: number;
  total: number;
  onPage: (index: number) => void;
  onPageSize: (size: number) => void;
}) {
  const pageCount = Math.ceil(total / pageSize);
  const firstOnPage = total === 0 ? 0 : pageIndex * pageSize + 1;
  const lastOnPage = Math.min(total, (pageIndex + 1) * pageSize);
  const canPrev = pageIndex > 0;
  const canNext = pageIndex < pageCount - 1;

  return (
    <div className="pagebar">
      <div className="pagebar-group">
        <span className="pagebar-label">Rows per page</span>
        <SelectMenu
          ariaLabel="Rows per page"
          value={String(pageSize)}
          options={PAGE_SIZES.map((n) => ({
            value: String(n),
            label: String(n),
          }))}
          // Changing page size mid-list has no sensible landing spot, so the
          // caller goes back to the top rather than guess.
          onChange={(v) => onPageSize(Number(v))}
          minMenuWidth={96}
        />
      </div>

      <span className="num pagebar-range">
        {total === 0
          ? 'No matches'
          : `${firstOnPage.toLocaleString('en-IN')}–${lastOnPage.toLocaleString('en-IN')} of ${total.toLocaleString('en-IN')}`}
      </span>

      <div className="pagebar-group">
        <button
          type="button"
          className="page-btn"
          onClick={() => onPage(0)}
          disabled={!canPrev}
          aria-label="First page"
          title="First page"
        >
          <Icon name="chevronsLeft" size={18} />
        </button>
        <button
          type="button"
          className="page-btn"
          onClick={() => onPage(pageIndex - 1)}
          disabled={!canPrev}
          aria-label="Previous page"
          title="Previous page"
        >
          <Icon name="chevronLeft" size={18} />
        </button>
        <span className="pagebar-page num">
          {pageCount === 0 ? '0 of 0' : `${pageIndex + 1} of ${pageCount.toLocaleString('en-IN')}`}
        </span>
        <button
          type="button"
          className="page-btn"
          onClick={() => onPage(pageIndex + 1)}
          disabled={!canNext}
          aria-label="Next page"
          title="Next page"
        >
          <Icon name="chevronRight" size={18} />
        </button>
        <button
          type="button"
          className="page-btn"
          onClick={() => onPage(pageCount - 1)}
          disabled={!canNext}
          aria-label="Last page"
          title="Last page"
        >
          <Icon name="chevronsRight" size={18} />
        </button>
      </div>
    </div>
  );
}
