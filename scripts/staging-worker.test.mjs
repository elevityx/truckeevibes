import assert from 'node:assert/strict';
import { test } from 'vitest';
import worker from '../workers/staging/index.mjs';

const host = 'https://staging.example.test';
const env = {
  STAGING_USER: 'tester',
  STAGING_PASSWORD: 'synthetic-test-password',
  CATALOG_ORIGIN: 'https://synthetic.supabase.co',
  ASSETS: { fetch(req) {
    assert.equal(req.headers.has('Authorization'),false);
    assert.equal(req.headers.has('Cookie'),false);
    return new Response('calendar', {headers:{'Cache-Control':'public, max-age=99','Content-Security-Policy':"script-src 'self'"}});
  }},
};
function req(path, credentials, method='GET') {
  const headers = { Cookie:'synthetic=local-only' };
  if (credentials) headers.Authorization = 'Basic '+btoa(credentials);
  return new Request(host+path,{method,headers});
}
test('every path fails closed for missing or incorrect credentials, including static assets',async()=>{
  for (const path of ['/','/sources/','/_next/static/app.js','/robots.txt','/api/v1/events','/missing']) {
    for (const [request,vars] of [[req(path),env],[req(path,'tester:wrong'),env],[req(path,'tester:synthetic-test-password'),{...env,STAGING_PASSWORD:''}]]) {
      const res=await worker.fetch(request,vars);
      assert.equal(res.status,401); assert.match(res.headers.get('www-authenticate'),/Basic/);
      assert.match(res.headers.get('x-robots-tag'),/noindex/);
    }
  }
});
test('authorized catalog files are private and mutations and admin are unavailable',async()=>{
  const credentials='tester:synthetic-test-password';
  const good=await worker.fetch(req('/sources/',credentials),env);
  assert.equal(await good.text(),'calendar'); assert.match(good.headers.get('cache-control'),/no-store/);
  assert.match(good.headers.get('content-security-policy'),/script-src 'self'/);
  assert.match(good.headers.get('content-security-policy'),/rpc\/list_sources_public/);
  assert(!good.headers.get('content-security-policy').includes('functions/v1'));
  for(const path of ['/api/admin/dispatch','/functions/v1/newsletter','/auth/v1/token']) assert.equal((await worker.fetch(req(path,credentials,'POST'),env)).status,405);
  for(const path of ['/admin','/admin/','/sitemap.xml','/rest/v1/admin']) assert.equal((await worker.fetch(req(path,credentials),env)).status,404);
  const robots=await worker.fetch(req('/robots.txt',credentials),env);
  assert.match(await robots.text(),/Disallow: \//);
});
