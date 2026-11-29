// Prices straight from Upstox, for the instrument keys the page sends.
//
// Replaces the quotes table and the five-minute sync-quotes cron: the page
// asks for what it shows when it shows it, on load and on the minute read,
// and the live socket (upstox-feed) takes over while it is open.
// ponytail: no shared cache, so each open tab costs ~12 Upstox requests a
// read; Upstox allows ~2,000 per 30 min, i.e. about five tabs polling at once.
// A short-lived cache table if more people use it.
import { adminClient, assertAccount, CORS_HEADERS, json } from '../_shared/edge.ts';
import { fetchUpstoxQuotes, hasUpstox, loadUpstoxToken } from '../_shared/upstox.ts';

/** The universe is ~6,100 keys (shares, ETFs, ~220 indices); more than this is not the page asking. */
const MAX_KEYS = 8_000;

/** A share or fund by ISIN, or an index by name (`NSE_INDEX|Nifty 50`). */
const KEY = /^(NSE|BSE)_EQ\|[A-Za-z0-9]{12}$|^(NSE|BSE)_INDEX\|[A-Za-z0-9 -]{1,40}$/;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });

  const admin = adminClient();
  const denied = await assertAccount(req, admin);
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const keys: string[] = Array.isArray(body?.keys)
    ? body.keys.filter((k: unknown): k is string => typeof k === 'string' && KEY.test(k))
    : [];
  if (keys.length === 0 || keys.length > MAX_KEYS) {
    return json({ error: `send 1 to ${MAX_KEYS} instrument keys` }, 400);
  }

  await loadUpstoxToken(admin);
  if (!hasUpstox()) return json({ error: 'no Upstox token stored' }, 503);

  const { quotes, failedBatches } = await fetchUpstoxQuotes(keys);
  if (quotes.size === 0 && failedBatches > 0) return json({ error: 'Upstox refused every batch' }, 502);

  // Rows, not objects: [key, price, previous close, print time]. ~5,700 of
  // them are every page load, and the field names would be most of it.
  return json({
    quotes: [...quotes].map(([key, q]) => [key, q.price, q.previousClose, q.priceTime]),
    failedBatches,
  });
});
