/**
 * Upstox Market Data Feed V3, price-only (`ltpc`) mode, in the browser.
 *
 * The token never reaches the page: the `upstox-feed` Edge Function trades it
 * for Upstox's one-time `wss://` URL, and that URL alone opens the socket
 * (measured 2026-11-29: no Authorization header needed).
 *
 * Frames are protobuf (MarketDataFeed.proto, v3). Four fields of it are read
 * here, so it is a hand-rolled wire reader rather than a protobuf dependency.
 */

/** One price print: instrument key, last traded price, previous close, trade time (ms). */
export interface Tick {
  key: string;
  ltp: number;
  cp: number;
  ltt: number;
}

/**
 * Per connection in `ltpc` mode (Upstox V3 docs). The universe is ~5,200 keys,
 * so the tail of the BSE-only rows misses out and keeps the minute's price.
 * ponytail: one connection, capped; a second socket for the rest if it matters.
 */
export const FEED_KEY_LIMIT = 5000;

/** `NSE_EQ|<ISIN>`, NSE first: the same rule as `toInstrumentKey` in the Edge Functions. */
export function instrumentKey(isin: string, exchanges: readonly string[]): string | null {
  const trimmed = (isin ?? '').trim();
  if (!/^[A-Za-z0-9]{12}$/.test(trimmed)) return null;
  return `${exchanges.includes('NSE') ? 'NSE_EQ' : 'BSE_EQ'}|${trimmed}`;
}

/** The subscribe request. Upstox wants it as a binary frame. */
export const subscribeFrame = (keys: string[]): Uint8Array =>
  new TextEncoder().encode(
    JSON.stringify({ guid: 'fivealpha', method: 'sub', data: { mode: 'ltpc', instrumentKeys: keys } }),
  );

const text = new TextDecoder();

function varint(b: Uint8Array, p: number): [number, number] {
  // Multiplication, not shifts: `ltt` is epoch ms, past 32 bits.
  let v = 0;
  let mul = 1;
  let byte: number;
  do {
    byte = b[p++];
    v += (byte & 0x7f) * mul;
    mul *= 128;
  } while (byte & 0x80);
  return [v, p];
}

/** Calls `on(field, start, end)` for each field of the message in b[p, end). */
function walk(b: Uint8Array, p: number, end: number, on: (field: number, s: number, e: number) => void) {
  while (p < end) {
    let tag: number;
    [tag, p] = varint(b, p);
    const field = Math.floor(tag / 8);
    const s = p;
    switch (tag & 7) {
      case 0:
        [, p] = varint(b, p);
        break;
      case 1:
        p += 8;
        break;
      case 2: {
        let len: number;
        [len, p] = varint(b, p);
        on(field, p, p + len);
        p += len;
        continue;
      }
      case 5:
        p += 4;
        break;
      default:
        return; // groups: not in this schema
    }
    on(field, s, p);
  }
}

/** FeedResponse → its LTPC prints. Market-info frames and zero prices yield nothing. */
export function decodeFeed(buf: ArrayBuffer | Uint8Array): Tick[] {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ticks: Tick[] = [];
  // FeedResponse.feeds = 2: map<string, Feed>, i.e. entries of {key = 1, value = 2}.
  walk(b, 0, b.length, (f, s, e) => {
    if (f !== 2) return;
    let key = '';
    const tick: Tick = { key: '', ltp: 0, cp: 0, ltt: 0 };
    walk(b, s, e, (f, s, e) => {
      if (f === 1) key = text.decode(b.subarray(s, e));
      // Feed.ltpc = 1 → LTPC { ltp = 1 double, ltt = 2 int64, cp = 4 double }
      else if (f === 2)
        walk(b, s, e, (f, s, e) => {
          if (f !== 1) return;
          walk(b, s, e, (f, s) => {
            if (f === 1) tick.ltp = view.getFloat64(s, true);
            else if (f === 2) tick.ltt = varint(b, s)[0];
            else if (f === 4) tick.cp = view.getFloat64(s, true);
          });
        });
    });
    if (key && tick.ltp > 0) ticks.push({ ...tick, key });
  });
  return ticks;
}
