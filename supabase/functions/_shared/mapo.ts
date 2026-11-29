// MAPO [LuxAlgo], shared by the browser (src/lib/signals.ts re-exports it) and
// the Edge Functions (sync-technicals' gap pass). Same rules as utbot.ts: no
// imports and no globals, so one file runs unchanged in both.

/**
 * Moving Averages Proximity Oscillator [LuxAlgo] — `MAPO [LuxAlgo] 5 100 3 close`,
 * transcribed from its Pine v5 source.
 *
 * A fan of simple moving averages from `minLength` to `maxLength`, and two
 * readings taken against it every bar:
 *
 *   · `above` — Pine's `per`, "Price Above MA's". How many of the 96 averages
 *     the close is currently above, as a percentage. The **histogram**, drawn
 *     teal over 50 and red under it. A trend-breadth reading: 100 means the
 *     close is above every average from the 5-day to the 100-day.
 *   · `proximity` — Pine's `len`, "Proximity Index". *Which* average sits
 *     nearest the close, rescaled onto the same 0–100 axis. The **blue line**.
 *     It says nothing about direction — a price hugging its 100-day reads high
 *     whether it is above or below — so it is context, not a signal.
 *
 * Both are smoothed by `ta.sma(·, smooth)` and then normalised, in that order.
 *
 * Free to compute: `latestSignal` has already fetched these bars, so this costs
 * no request. The cumulative-sum trick is Pine's own and is what makes a
 * 96-deep fan affordable — each average is O(1) rather than O(period).
 *
 * Checked against the chart: CGPOWER on 2026-09-04 reads `proximity` **54.86**
 * here and 54.86 on TradingView. `above` comes out 42.01 against 41.67, which
 * is one count of ninety-six on one of the three smoothed bars — a single close
 * where Yahoo and TradingView disagree, not a difference in the arithmetic.
 */
export const MAPO = {
  /** `min`. The script's own default is 10; the chart this follows uses 5. */
  minLength: 5,
  /** `max`. */
  maxLength: 100,
  /** `smooth` — an SMA over both outputs. The script defaults to 9. */
  smooth: 3,
};

/** The script's `hline`s, and the `histbase` between them. */
export const MAPO_HIGH = 80;
export const MAPO_MID = 50;
export const MAPO_LOW = 20;

export interface Mapo {
  /** `per` normalised: percent of the fan the close is above. 0–100. */
  above: number;
  /** `len` normalised: where the nearest average sits in the fan. 0–100. */
  proximity: number;
}

/**
 * The latest MAPO reading, or null if there are not enough bars for the fan.
 *
 * Only the last `smooth` bars are evaluated. Pine computes every bar because a
 * chart plots every bar; a table needs one number, and 3 bars × 96 averages is
 * three hundred operations against the forty thousand a full history would be.
 */
/**
 * The cumulative-sum SMA the oscillator is built on.
 *
 * `csum[n + 1]` is the sum through bar `n`, so any period's average is one
 * subtraction — which is what makes evaluating ninety-six of them per bar
 * affordable at all.
 */
function smaOver(closes: number[]) {
  const csum = [0];
  for (let i = 0; i < closes.length; i++) csum.push(csum[i] + closes[i]);
  /** Pine's `(csum - csum[i]) / i` — the `i`-period average ending at bar `n`. */
  return (n: number, i: number) => (csum[n + 1] - csum[n + 1 - i]) / i;
}

/**
 * One bar's raw `per` and `len`, before smoothing or normalisation.
 *
 * Split out so the table's single reading and the chart's whole series run the
 * *same* arithmetic. They have genuinely different cost profiles — one is
 * called for thousands of tickers and evaluates three bars, the other for one
 * ticker and evaluates a thousand — but if they were two transcriptions of the
 * Pine they would eventually disagree, and the chart would draw a line that
 * contradicted the column beside it.
 */
function mapoBar(closes: number[], sma: (n: number, i: number) => number, n: number, cfg: typeof MAPO) {
  const { minLength: min, maxLength: max } = cfg;
  const src = closes[n];
  // `max_min` is seeded from the i = min average *before* the loop, so the
  // first iteration always ties and `len` starts at `min` rather than at 0.
  let maxMin = Math.abs(src - sma(n, min));
  let nearest = min;
  let above = 0;

  for (let i = min; i <= max; i++) {
    const ma = sma(n, i);
    if (src > ma) above++;

    // Pine assigns `max_min := min(ae, max_min)` and then takes `i` whenever
    // `ae == max_min`, so an exact tie moves to the *later* period. A strict
    // `<` would keep the earlier one and quietly disagree with the chart.
    const ae = Math.abs(src - ma);
    if (ae <= maxMin) {
      maxMin = ae;
      nearest = i;
    }
  }

  return { per: above, len: nearest };
}

const meanOf = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

export function mapo(closes: number[], cfg = MAPO): Mapo | null {
  const { minLength: min, maxLength: max, smooth } = cfg;
  const span = max - min + 1;
  // `sma(n, max)` needs `max` closes behind it, and the smoothing needs
  // `smooth` such bars.
  if (closes.length < max + smooth - 1) return null;

  const sma = smaOver(closes);
  const per: number[] = [];
  const len: number[] = [];

  for (let n = closes.length - smooth; n < closes.length; n++) {
    const bar = mapoBar(closes, sma, n, cfg);
    per.push(bar.per);
    len.push(bar.len);
  }

  // Smoothed first, normalised second — the order the script uses.
  return {
    above: (meanOf(per) / span) * 100,
    proximity: ((meanOf(len) - min) / span) * 100,
  };
}

/**
 * `above` at every bar, for the chart's oscillator pane.
 *
 * Aligned to `closes` by index and `null` until the fan has enough history —
 * `max + smooth - 1` bars, which on a daily series is about five months. That
 * warm-up is the reason the chart computes its studies over a long history and
 * then *windows* the result: asked to compute over a one-month view there would
 * be nothing to draw at all.
 *
 * ~96 averages a bar, each a single subtraction. Over five years of dailies
 * that is roughly 120k operations — a few milliseconds, once, for a chart that
 * is drawn on demand for one symbol. The single-reading `mapo` above stays
 * separate precisely because it runs for thousands of them.
 */
export function mapoSeries(closes: number[], cfg = MAPO): (Mapo | null)[] {
  const { minLength: min, maxLength: max, smooth } = cfg;
  const span = max - min + 1;
  const out: (Mapo | null)[] = new Array(closes.length).fill(null);
  if (closes.length < max + smooth - 1) return out;

  const sma = smaOver(closes);
  const per: number[] = [];
  const len: number[] = [];

  for (let n = max - 1; n < closes.length; n++) {
    const bar = mapoBar(closes, sma, n, cfg);
    per.push(bar.per);
    len.push(bar.len);
    if (per.length > smooth) {
      per.shift();
      len.shift();
    }
    // Both outputs, because the script plots both: `per` is the histogram and
    // `len` is the line drawn over it. A pane with only the histogram is half
    // the indicator, and the table's single reading already carries the pair.
    if (per.length === smooth) {
      out[n] = {
        above: (meanOf(per) / span) * 100,
        proximity: ((meanOf(len) - min) / span) * 100,
      };
    }
  }

  return out;
}
