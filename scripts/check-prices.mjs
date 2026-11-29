#!/usr/bin/env node
// `npm run check:prices` — the price path, offline, no token needed:
//   · the live-feed decoder (src/lib/upstoxFeed.ts) on a hand-built V3 frame;
//   · the merge (src/lib/market.ts): an older print never replaces a newer one;
//   · the cap bands (src/lib/classification.ts): SEBI's rank rule;
//   · chart bars (src/lib/signals.ts): what Yahoo does not carry comes from Upstox.
// Bundled through esbuild because Node 18 cannot import TypeScript.
import { build } from 'esbuild';
import assert from 'node:assert/strict';

/** One bundle re-exporting these files, so they share module state. */
const load = async (...files) => {
  const out = await build({
    stdin: { contents: files.map((f) => `export * from './${f}';`).join('\n'), resolveDir: process.cwd() },
    bundle: true,
    alias: { '@supabase/supabase-js': './scripts/no-supabase.mjs' },
    format: 'esm',
    platform: 'node',
    write: false,
    // supabaseClient reads Vite's env; unset here, so the client is null and never called.
    define: { 'import.meta.env': '{}' },
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const { decodeFeed, instrumentKey } = await load('src/lib/upstoxFeed.ts');
const { mergePrints } = await load('src/lib/market.ts');
const { classify } = await load('src/lib/classification.ts');

// Minimal protobuf writer: just enough to build a FeedResponse.
const varint = (n) => {
  const b = [];
  while (n >= 128) {
    b.push((n % 128) | 128);
    n = Math.floor(n / 128);
  }
  return [...b, n];
};
const tag = (field, wire) => varint(field * 8 + wire);
const double = (field, v) => {
  const b = Buffer.alloc(8);
  b.writeDoubleLE(v);
  return [...tag(field, 1), ...b];
};
const msg = (field, bytes) => [...tag(field, 2), ...varint(bytes.length), ...bytes];
const str = (field, s) => msg(field, [...Buffer.from(s)]);
const int = (field, v) => [...tag(field, 0), ...varint(v)];

// LTPC { ltp = 1, ltt = 2, ltq = 3, cp = 4 } inside Feed { ltpc = 1 }, inside a
// feeds map entry { key = 1, value = 2 } of FeedResponse { type = 1, feeds = 2, currentTs = 3 }.
const entry = (key, ltp, ltt, cp) =>
  msg(2, [...str(1, key), ...msg(2, msg(1, [...double(1, ltp), ...int(2, ltt), ...int(3, 25), ...double(4, cp)]))]);

const ltt = 1764239333640; // past 32 bits, as real epoch-ms trade times are
const frame = Uint8Array.from([
  ...int(1, 1),
  ...entry('NSE_EQ|INE002A01018', 1382.6, ltt, 1396.2),
  ...entry('BSE_EQ|INE000000000', 0, ltt, 10), // no trade: dropped
  ...int(3, ltt),
]);

assert.deepEqual(decodeFeed(frame), [{ key: 'NSE_EQ|INE002A01018', ltp: 1382.6, cp: 1396.2, ltt }]);
assert.deepEqual(decodeFeed(Uint8Array.from(int(1, 2))), [], 'market_info frame yields no ticks');

assert.equal(instrumentKey('INE002A01018', ['NSE', 'BSE']), 'NSE_EQ|INE002A01018');
assert.equal(instrumentKey('INE002A01018', ['BSE']), 'BSE_EQ|INE002A01018');
assert.equal(instrumentKey('NA', ['BSE']), null);

// --- merge ---------------------------------------------------------------
const metricsOnly = { symbol: 'TCS', price: null, previousClose: null, change: null, changePercent: null, updatedAt: null, marketCapCr: 900000 };
let q = mergePrints(new Map([['TCS', metricsOnly]]), [{ symbol: 'TCS', price: 110, previousClose: 100, at: '2026-11-30T04:00:00.000Z' }]);
assert.equal(q.get('TCS').price, 110);
assert.equal(q.get('TCS').change, 10);
assert.equal(q.get('TCS').changePercent, 10);
assert.equal(q.get('TCS').marketCapCr, 900000, 'metrics survive a price merge');

q = mergePrints(q, [{ symbol: 'TCS', price: 105, previousClose: 100, at: '2026-11-30T03:59:00.000Z' }]);
assert.equal(q.get('TCS').price, 110, 'an older print does not replace a newer one');

q = mergePrints(q, [{ symbol: 'TCS', price: 120, previousClose: null, at: '2026-11-30T04:01:00.000Z' }]);
assert.equal(q.get('TCS').price, 120, 'a newer print does');
assert.equal(q.get('TCS').previousClose, 100, 'a print without a previous close keeps the one held');
assert.equal(q.get('TCS').change, 20);

// --- cap bands --------------------------------------------------------------
const securities = [
  { symbol: 'ETF', isin: 'INF769K01HF4', fno: false },
  ...Array.from({ length: 600 }, (_, i) => ({ symbol: `S${i}`, isin: 'INE000000000', fno: i === 0 })),
];
const quotes = new Map(securities.map((s, i) => [s.symbol, { marketCapCr: s.symbol === 'S599' ? null : 1e7 - i }]));
const cls = classify(securities, quotes);
assert.deepEqual(cls.get('S0'), { fno: true, capBand: 'large' });
assert.equal(cls.get('S99').capBand, 'large', 'rank 100 is large');
assert.equal(cls.get('S100').capBand, 'mid', 'rank 101 is mid');
assert.equal(cls.get('S249').capBand, 'mid');
assert.equal(cls.get('S250').capBand, 'small');
assert.equal(cls.get('S499').capBand, 'small', 'rank 500 is small');
assert.equal(cls.get('S500').capBand, 'micro');
assert.equal(cls.get('S599').capBand, 'micro', 'no market cap is micro');
assert.equal(cls.get('ETF').capBand, null, 'a fund has no cap band, and takes no rank from a company');

// --- chart bars Yahoo does not carry ---------------------------------------
const { fetchChartSeries, instrumentByTicker } = await load('src/lib/signals.ts', 'src/lib/market.ts');
const bar = (date, c) => [`${date}T00:00:00+05:30`, c - 1, c + 1, c - 2, c, 100, 0];
const reply = (candles) => new Response(JSON.stringify({ data: { candles } }));
globalThis.fetch = async (url) => {
  url = String(url);
  if (url.startsWith('/api/yahoo/')) return new Response('', { status: 404 });
  if (url.includes('/intraday/')) return reply([bar('2026-11-27', 64)]);
  if (url.includes('/historical-candle/')) return reply([bar('2026-11-27', 63), bar('2026-11-26', 62), bar('2026-11-25', 61)]);
  throw new Error(`unexpected fetch ${url}`);
};
instrumentByTicker.set('AAKAAR.NS', 'NSE_EQ|INE1GYP01013');
const chart = await fetchChartSeries('AAKAAR.NS');
assert.deepEqual(
  chart.bars.map((b) => [b.date, b.close]),
  [['2026-11-25', 61], ['2026-11-26', 62], ['2026-11-27', 64]],
  "Yahoo's 404 falls back to Upstox: oldest first, today's forming bar over history's copy",
);
await assert.rejects(fetchChartSeries('NOKEY.NS'), /Yahoo/, 'with no Upstox key, Yahoo’s answer stands');

// An index's 15-minute candles: Upstox's minute path, IST time kept, oldest first.
const tick = (t, c) => [`${t}:00+05:30`, c - 1, c + 1, c - 2, c, 0, 0];
globalThis.fetch = async (url) => {
  url = String(url);
  if (!url.includes('/minutes/15')) throw new Error(`unexpected fetch ${url}`);
  if (url.includes('/intraday/')) return reply([tick('2026-11-27T09:30', 12), tick('2026-11-27T09:15', 11)]);
  return reply([tick('2026-11-26T15:15', 10)]);
};
const fifteen = await fetchChartSeries('NSE_INDEX|Nifty Bank', '15m');
assert.deepEqual(
  fifteen.bars.map((b) => b.date),
  ['2026-11-26T15:15', '2026-11-27T09:15', '2026-11-27T09:30'],
  '15-minute bars keep their IST time, oldest first',
);

console.log('prices: decoder, merge, cap bands and chart fallback ok');
