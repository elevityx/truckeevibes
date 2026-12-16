// Allowed Origin for public intake (SITE_URL plus optional SUBMISSION_EXTRA_ORIGINS comma list).
import { siteUrl } from './http.ts';

export function allowedOrigins(envExtra?: string): Set<string> {
  const out = new Set<string>();
  const site = siteUrl();
  out.add(site);
  if (site.endsWith('/')) out.add(site.slice(0, -1));
  const extra = envExtra ?? Deno.env.get('SUBMISSION_EXTRA_ORIGINS') ?? '';
  for (const part of extra.split(',')) {
    const o = part.trim().replace(/\/+$/, '');
    if (o) out.add(o);
  }
  return out;
}

export function originAllowed(origin: string, allowed: Set<string>): boolean {
  const o = origin.replace(/\/+$/, '');
  return allowed.has(o);
}

export function intakeCors(origin: string, allowed: Set<string>): Record<string, string> | null {
  if (!originAllowed(origin, allowed)) return null;
  return { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin' };
}
export function serveStaff(handler: (req: Request) => Promise<Response>) {
  const allowed = allowedOrigins();
  Deno.serve(async (req) => {
    const origin = req.headers.get('Origin') ?? '';
    const cors = intakeCors(origin, allowed);
    if (!cors) return new Response(null, { status: 403 });
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: {
        ...cors, 'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info'
      } });
    }
    const res = await handler(req);
    for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
    return res;
  });
}
