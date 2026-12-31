// Organizer intake staging: same host as catalog staging, but runtime auth/RPC/functions go only to INTAKE_ORIGIN.
// STAGING_PASSWORD is an owner-only Worker secret. Never embed prod Supabase in connect-src.
const encoder = new TextEncoder();
const robotHeaders = {
  'X-Robots-Tag': 'noindex, nofollow',
  'Cache-Control': 'private, no-store',
  Vary: 'Authorization',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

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
  const [a, b] = await Promise.all([
    supplied,
    encoder.encode(user + ':' + secret),
  ].map(x => crypto.subtle.digest('SHA-256', x)));
  let diff = 0;
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

function supabaseOriginOk(origin) {
  if (typeof origin !== 'string' || !origin) return false;
  try {
    const u = new URL(origin);
    return u.protocol === 'https:' && /^[a-z0-9]+\.supabase\.co$/.test(u.hostname) && u.origin === origin;
  } catch {
    return false;
  }
}

function intakeCsp(intakeOrigin) {
  const base = new URL(intakeOrigin);
  const connect = [
    base.origin + '/auth/v1/',
    base.origin + '/rest/v1/',
    base.origin + '/functions/v1/',
    base.origin + '/storage/v1/',
    'https://challenges.cloudflare.com',
  ].join(' ');
  return [
    `connect-src 'self' ${connect}`,
    "form-action 'self'",
    'frame-src https://challenges.cloudflare.com',
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Paths served only on the staging host, not proxied to Supabase. */
function unavailableOnStagingHost(pathname) {
  return /^\/(?:sitemap[^/]*\.xml$|api\/(?!v1\/events)|rest\/|functions\/|auth\/)/.test(pathname);
}

export default {
  async fetch(request, env) {
    if (!await authorized(request, env.STAGING_USER, env.STAGING_PASSWORD)) {
      return response('Authentication required', 401, {
        'WWW-Authenticate': 'Basic realm="Truckee Vibes staging", charset="UTF-8"',
      });
    }
    const url = new URL(request.url);
    if (!['GET', 'HEAD'].includes(request.method)) return response('Staging is read-only.', 405, { Allow: 'GET, HEAD' });

    if (!supabaseOriginOk(env.INTAKE_ORIGIN)) {
      return response('Staging intake is not configured.', 503);
    }
    if (env.CATALOG_ORIGIN && (!supabaseOriginOk(env.CATALOG_ORIGIN) || env.CATALOG_ORIGIN === env.INTAKE_ORIGIN)) {
      return response('Staging catalog separation is not configured.', 503);
    }

    if (url.pathname === '/robots.txt') {
      return response(
        request.method === 'HEAD' ? null : 'User-agent: *\nDisallow: /\n',
        200,
        { 'Content-Type': 'text/plain; charset=utf-8' },
      );
    }
    if (url.pathname === '/api/v1/events' || url.pathname === '/api/v1/events/') {
      const upstream = new URL('https://truckeevibes.com/api/v1/events');
      upstream.search = url.search;
      const catalog = await fetch(upstream, {
        method: request.method,
        redirect: 'error',
        headers: { Accept: 'application/json' },
      });
      const headers = new Headers(catalog.headers);
      for (const [key, value] of Object.entries(robotHeaders)) headers.set(key, value);
      return new Response(catalog.body, { status: catalog.status, headers });
    }
    if (unavailableOnStagingHost(url.pathname)) return response('Unavailable on staging.', 404);

    const assetHeaders = new Headers(request.headers);
    assetHeaders.delete('Authorization');
    assetHeaders.delete('Cookie');
    const result = await env.ASSETS.fetch(new Request(request, { headers: assetHeaders }));
    const headers = new Headers(result.headers);
    for (const [k, v] of Object.entries(robotHeaders)) headers.set(k, v);
    headers.set('Content-Security-Policy', intakeCsp(env.INTAKE_ORIGIN));
    return new Response(result.body, { status: result.status, headers });
  },
};