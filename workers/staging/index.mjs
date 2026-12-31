// This Worker is deployed only to staging.truckeevibes.com. Only the owner stores STAGING_PASSWORD in Cloudflare.
const encoder = new TextEncoder();
const permittedReads = ['list_events', 'list_sources_public', 'list_regular_nights', 'public_nl_enroll_open', 'public_nl_next_sends', 'public_nl_latest_picks'];
const robotHeaders = { 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'private, no-store', Vary: 'Authorization', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };

function response(body, status, headers = {}) {
  return new Response(body, { status, headers: { ...robotHeaders, ...headers } });
}

async function authorized(request, user, secret) {
  if (typeof user !== 'string' || !user || typeof secret !== 'string' || !secret.trim()) return false;
  const match = /^Basic ([a-z0-9+/]+=*)$/i.exec(request.headers.get('Authorization') ?? '');
  if (!match) return false;
  let supplied;
  try {
    supplied = Uint8Array.from(atob(match[1]), c => c.charCodeAt(0));
  } catch {
    return false;
  }
  const [a, b] = await Promise.all([supplied, encoder.encode(user + ':' + secret)].map(x => crypto.subtle.digest('SHA-256', x)));
  // Fixed-length digests also avoid leaking password length.
  let diff = 0;
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

export default {
  async fetch(request, env) {
    if (!await authorized(request, env.STAGING_USER, env.STAGING_PASSWORD)) {
      return response('Authentication required', 401, { 'WWW-Authenticate': 'Basic realm="Truckee Vibes staging", charset="UTF-8"' });
    }
    const url = new URL(request.url);
    if (!['GET', 'HEAD'].includes(request.method)) return response('Staging is read-only.', 405, { Allow: 'GET, HEAD' });
    if (url.pathname === '/robots.txt') return response(request.method === 'HEAD' ? null : 'User-agent: *\nDisallow: /\n', 200, { 'Content-Type': 'text/plain; charset=utf-8' });
    if (url.pathname === '/api/v1/events' || url.pathname === '/api/v1/events/') {
      const upstream = new URL('https://truckeevibes.com/api/v1/events');
      upstream.search = url.search;
      const catalog = await fetch(upstream, { method: request.method, redirect: 'error', headers: { Accept: 'application/json' } });
      const headers = new Headers(catalog.headers);
      for (const [key, value] of Object.entries(robotHeaders)) headers.set(key, value);
      return new Response(catalog.body, { status: catalog.status, headers });
    }
    if (/^\/(?:sitemap[^/]*\.xml$|admin(?:\/|$)|api\/|rest\/|functions\/|auth\/)/.test(url.pathname)) return response('Unavailable on staging.', 404);

    // The page uses production catalog reads. The browser is allowed to contact only their exact read-only RPCs.
    // Signup, email management, login, Turnstile and other write endpoints have no allowed destination.
    const source = new URL(env.CATALOG_ORIGIN);
    if (source.protocol !== 'https:' || !/^[a-z0-9]+\.supabase\.co$/.test(source.hostname) || source.origin !== env.CATALOG_ORIGIN) {
      return response('Staging catalog is not configured.', 503);
    }
    const connect = permittedReads.map(fn => source.origin + '/rest/v1/rpc/' + fn).join(' ');
    const assetHeaders = new Headers(request.headers);
    assetHeaders.delete('Authorization');
    assetHeaders.delete('Cookie');
    const result = await env.ASSETS.fetch(new Request(request, { headers: assetHeaders }));
    const headers = new Headers(result.headers);
    for (const [k, v] of Object.entries(robotHeaders)) headers.set(k, v);
    headers.append('Content-Security-Policy', "connect-src 'self' " + connect + "; form-action 'self'; frame-src 'none'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
    return new Response(result.body, { status: result.status, headers });
  },
};
