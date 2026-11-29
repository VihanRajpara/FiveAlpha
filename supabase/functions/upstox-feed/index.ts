// Trades the stored Upstox token for a one-time Market Data Feed V3 URL, so the
// browser streams live prices without ever holding the token
// (src/lib/upstoxFeed.ts). The URL's `code` is single-use; the socket needs no
// Authorization header (measured 2026-11-29).
//
// Upstox allows 2 feed connections per account; a third caller is refused at
// the handshake and that browser stays on the minute read (upstox-quotes).
import { adminClient, assertAccount, CORS_HEADERS, fetchWithTimeout, json } from '../_shared/edge.ts';
import { hasUpstox, loadUpstoxToken, upstoxToken } from '../_shared/upstox.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });

  const admin = adminClient();
  const denied = await assertAccount(req, admin);
  if (denied) return denied;

  await loadUpstoxToken(admin);
  if (!hasUpstox()) return json({ error: 'no Upstox token stored' }, 503);

  const res = await fetchWithTimeout('https://api.upstox.com/v3/feed/market-data-feed/authorize', {
    headers: { Accept: 'application/json', Authorization: `Bearer ${upstoxToken()}` },
  });
  const body = await res.json().catch(() => null);
  const url = body?.data?.authorized_redirect_uri;
  if (!res.ok || typeof url !== 'string') return json({ error: `Upstox authorize: HTTP ${res.status}` }, 502);

  return json({ url });
});
