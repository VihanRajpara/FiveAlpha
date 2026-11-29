import type { CapBand, Classification, Quote, Security } from '../types';

/** SEBI's cut-offs by market-cap rank: 1–100 large, 101–250 mid, 251–500 small. */
const CAP_CUTOFFS: [rank: number, band: CapBand][] = [
  [100, 'large'],
  [250, 'mid'],
  [500, 'small'],
];

/**
 * F&O from the list itself (`Security.fno`, off the Upstox master) and the cap
 * band by SEBI's rank rule over the stored market caps. Both used to be NSE
 * files fetched on every load; now it is one sort of ~5,700 numbers. ETFs and fund units get no band.
 */
export function classify(securities: Security[], quotes: Map<string, Quote>): Map<string, Classification> {
  const isFund = (s: Security) => s.isin.startsWith('INF');
  const ranked = securities
    .filter((s) => !isFund(s))
    .map((s) => ({ symbol: s.symbol, cap: quotes.get(s.symbol)?.marketCapCr ?? 0 }))
    .filter((r) => r.cap > 0)
    .sort((a, b) => b.cap - a.cap);
  const band = new Map<string, CapBand>();
  ranked.forEach((r, i) => {
    const hit = CAP_CUTOFFS.find(([rank]) => i < rank);
    if (hit) band.set(r.symbol, hit[1]);
  });
  return new Map(securities.map((s) => [s.symbol, { fno: s.fno, capBand: isFund(s) ? null : (band.get(s.symbol) ?? 'micro') }]));
}

/** Cash-only and outside the top 500: a genuine classification, and most of the list. */
export const UNCLASSIFIED: Classification = { fno: false, capBand: 'micro' };

export const CAP_LABEL: Record<CapBand, string> = {
  large: 'Large cap',
  mid: 'Mid cap',
  small: 'Small cap',
  micro: 'Micro cap',
};

export const CAP_SHORT: Record<CapBand, string> = {
  large: 'Large',
  mid: 'Mid',
  small: 'Small',
  micro: 'Micro',
};

/** Sort rank: F&O before cash, then descending by size. */
export const CAP_RANK: Record<CapBand, number> = { large: 0, mid: 1, small: 2, micro: 3 };

export function classRank(cls: Classification | undefined): number {
  const c = cls ?? UNCLASSIFIED;
  return (c.fno ? 0 : 10) + (c.capBand ? CAP_RANK[c.capBand] : 4);
}
