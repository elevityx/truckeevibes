// Spec_Food_Drink_S3 AC9-AC11 (#192): the regular-nights polite checker. Written failing-first: ./nightFetch does not exist yet.
// Fake deps only (http, resolve, now, sleep); the fake clock advances on sleep, so spacing is asserted from request timestamps.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CurlReq, CurlResult } from './manualDb';
import { aliasOk, createNightFetcher, hasPhrase, isPrivateAddress, looksJsOnly, normPhrase, NIGHT_MIN_SPACING_MS, type NightDeps } from './nightFetch';

type Answer = Partial<CurlResult> & { status: number; body?: string };
const full = (a: Answer): CurlResult => ({ body: '', complete: true, truncated: false, exit: 0, ...a });
const BIG = `<html><body>${'<p>We serve things all week long, come by.</p>'.repeat(20)} Taco Tuesday is back every week.</body></html>`;

interface Rig { fetcher: ReturnType<typeof createNightFetcher>; log: Array<{ t: number; url: string; req: CurlReq }>; clock: { t: number }; resolves: string[] }
function rig(routes: Record<string, Answer | (() => Answer)>, dns: Record<string, string[]> = {}, extra: Partial<NightDeps> = {}): Rig {
  const log: Rig['log'] = [];
  const clock = { t: 1_000_000 };
  const resolves: string[] = [];
  const deps: NightDeps = {
    async http(req) {
      log.push({ t: clock.t, url: req.url, req });
      const r = routes[req.url] ?? (req.url.endsWith('/robots.txt') ? { status: 404, body: '' } : { status: 404, body: 'nf' });
      return full(typeof r === 'function' ? r() : r);
    },
    async resolve(host) { resolves.push(host); return dns[host] ?? ['203.0.113.10']; },
    now: () => clock.t,
    async sleep(ms) { clock.t += ms; },
    ...extra,
  };
  return { fetcher: createNightFetcher(deps), log, clock, resolves };
}
const PAGE = 'https://example.test/specials';
const RB = 'https://example.test/robots.txt';
const check = (r: Rig, url = PAGE, phrases = ['Taco Tuesday']) => r.fetcher.check(url, phrases);
const pages = (r: Rig) => r.log.filter((l) => !l.url.endsWith('/robots.txt'));
const robots = (r: Rig) => r.log.filter((l) => l.url.endsWith('/robots.txt'));

describe('AC9 response matrix', () => {
  const cases: Array<[string, Answer, string]> = [
    ['200 with the phrase', { status: 200, body: BIG }, 'found'],
    ['200 without the phrase', { status: 200, body: BIG.replace('Taco Tuesday', 'Nothing') }, 'missing'],
    ['404', { status: 404, body: 'x' }, 'gone'],
    ['410', { status: 410, body: 'x' }, 'gone'],
    ['500', { status: 500, body: 'x' }, 'transient'],
    ['503', { status: 503, body: 'x' }, 'transient'],
    ['curl timeout (status 0, incomplete)', { status: 0, complete: false, exit: 28 }, 'transient'],
    ['truncated body', { status: 200, complete: true, truncated: true, exit: 63, body: BIG }, 'transient'],
    ['mid-body timeout', { status: 200, complete: false, truncated: false, exit: 28, body: '<html>partial' }, 'transient'],
    ['partial 403 still blocks', { status: 403, complete: false, exit: 28, body: '' }, 'blocked'],
    ['403', { status: 403, body: 'x' }, 'blocked'],
    ['401', { status: 401, body: 'x' }, 'blocked'],
    ['429', { status: 429, body: 'x' }, 'blocked'],
    ['451', { status: 451, body: 'x' }, 'blocked'],
    ['200 with cf-chl', { status: 200, body: '<html>cf-chl-bypass</html>' }, 'blocked'],
    ['200 short visible text', { status: 200, body: '<html><body><p>Hi</p></body></html>' }, 'needs_js'],
    ['200 "Please enable JavaScript"', { status: 200, body: `<html><body>Please enable JavaScript ${'filler text here. '.repeat(30)}</body></html>` }, 'needs_js'],
    ['418', { status: 418, body: 'x' }, 'http_other'],
  ];
  for (const [name, ans, outcome] of cases) {
    it(`${name} -> ${outcome}`, async () => {
      const r = rig({ [PAGE]: ans });
      expect((await check(r)).outcome).toBe(outcome);
    });
  }
  it('found reports the http status and zero hops', async () => {
    const r = rig({ [PAGE]: { status: 200, body: BIG } });
    expect(await check(r)).toMatchObject({ outcome: 'found', http: 200, hops: 0 });
  });
});

describe('AC10 fetch rules', () => {
  it('fetches robots.txt before the page and sends the pinned resolve, the https-only request and no redirect following', async () => {
    const r = rig({ [PAGE]: { status: 200, body: BIG } });
    await check(r);
    expect(r.log.map((l) => l.url)).toEqual([RB, PAGE]);
    for (const l of r.log) expect(l.req.resolve).toEqual({ host: 'example.test', ip: '203.0.113.10' });
    expect(r.log[0].req.method).toBe('GET');
  });
  it('robots Disallow: / for TruckeeVibesBot -> robots, zero page requests', async () => {
    const r = rig({ [RB]: { status: 200, body: 'User-agent: TruckeeVibesBot\nDisallow: /\n' }, [PAGE]: { status: 200, body: BIG } });
    expect((await check(r)).outcome).toBe('robots');
    expect(pages(r)).toHaveLength(0);
  });
  it('Crawl-delay 31 -> crawl_delay', async () => {
    const r = rig({ [RB]: { status: 200, body: 'User-agent: *\nCrawl-delay: 31\n' }, [PAGE]: { status: 200, body: BIG } });
    expect((await check(r)).outcome).toBe('crawl_delay');
    expect(pages(r)).toHaveLength(0);
  });
  it('robots 403 -> blocked; 404 -> allowed; 500 -> transient', async () => {
    expect((await check(rig({ [RB]: { status: 403, body: '' }, [PAGE]: { status: 200, body: BIG } }))).outcome).toBe('blocked');
    expect((await check(rig({ [RB]: { status: 404, body: '' }, [PAGE]: { status: 200, body: BIG } }))).outcome).toBe('found');
    expect((await check(rig({ [RB]: { status: 500, body: '' }, [PAGE]: { status: 200, body: BIG } }))).outcome).toBe('transient');
  });
  it('a robots 301 apex -> www is followed once with its own resolve; gaps of at least 2,000 ms; separate cache entries', async () => {
    const r = rig({
      [RB]: { status: 301, location: 'https://www.example.test/robots.txt' },
      'https://www.example.test/robots.txt': { status: 200, body: 'User-agent: *\nAllow: /\n' },
      [PAGE]: { status: 200, body: BIG },
    });
    expect((await check(r)).outcome).toBe('found');
    const urls = r.log.map((l) => l.url);
    expect(urls).toEqual([RB, 'https://www.example.test/robots.txt', PAGE]);
    expect(r.log[1].t - r.log[0].t).toBeGreaterThanOrEqual(NIGHT_MIN_SPACING_MS);
    expect(r.log[2].t - r.log[1].t).toBeGreaterThanOrEqual(NIGHT_MIN_SPACING_MS);
    expect(r.log[1].req.resolve?.host).toBe('www.example.test');
    expect(r.resolves).toContain('www.example.test');
  });
  it('after apex robots were cached via 301, a www URL still fetches www robots.txt', async () => {
    const wwwPage = 'https://www.example.test/specials';
    const wwwRb = 'https://www.example.test/robots.txt';
    const r = rig({
      [RB]: { status: 301, location: wwwRb },
      [wwwRb]: { status: 200, body: 'User-agent: *\nAllow: /\n' },
      [PAGE]: { status: 200, body: BIG },
      [wwwPage]: { status: 200, body: BIG },
    });
    await check(r);
    const n = r.log.length;
    expect((await check(r, wwwPage)).outcome).toBe('found');
    expect(r.log.slice(n).map((l) => l.url)).toEqual([wwwRb, wwwPage]);
  });
  it('robots isAllowed returning undefined -> robots with zero page requests', async () => {
    const r = rig(
      { [RB]: { status: 200, body: 'User-agent: *\nAllow: /\n' }, [PAGE]: { status: 200, body: BIG } },
      {},
      { parseRobots: () => ({ isAllowed: () => undefined, getCrawlDelay: () => undefined, getMatchingLineNumber: () => 0 }) as unknown as ReturnType<typeof import('robots-parser').default> },
    );
    expect((await check(r)).outcome).toBe('robots');
    expect(pages(r)).toHaveLength(0);
  });
  it('fail-open guard: a www robots body of Disallow: / reached by 301 still blocks the page (parser built on the original host)', async () => {
    const r = rig({
      [RB]: { status: 301, location: 'https://www.example.test/robots.txt' },
      'https://www.example.test/robots.txt': { status: 200, body: 'User-agent: *\nDisallow: /\n' },
      [PAGE]: { status: 200, body: BIG },
    });
    expect((await check(r)).outcome).toBe('robots');
    expect(pages(r)).toHaveLength(0);
  });
  for (const loc of ['https://www.example.test:8443/robots.txt', 'https://u:p@www.example.test/robots.txt', 'https://other.test/robots.txt']) {
    it(`robots 301 -> ${loc} is refused: transient, zero follow requests`, async () => {
      const r = rig({ [RB]: { status: 301, location: loc }, [loc]: { status: 200, body: 'User-agent: *\nAllow: /\n' }, [PAGE]: { status: 200, body: BIG } });
      expect((await check(r)).outcome).toBe('transient');
      expect(r.log.map((l) => l.url)).toEqual([RB]);
    });
  }
  it('the robots result is cached per host, so a second entry never re-requests after a 403', async () => {
    const r = rig({ [RB]: { status: 403, body: '' }, [PAGE]: { status: 200, body: BIG }, 'https://example.test/two': { status: 200, body: BIG } });
    expect((await check(r)).outcome).toBe('blocked');
    expect((await check(r, 'https://example.test/two')).outcome).toBe('blocked');
    expect(robots(r)).toHaveLength(1);
  });
  it('an allowed host is read once for two checks', async () => {
    const r = rig({ [PAGE]: { status: 200, body: BIG }, 'https://example.test/two': { status: 200, body: BIG } });
    await check(r);
    await check(r, 'https://example.test/two');
    expect(robots(r)).toHaveLength(1);
    expect(pages(r)).toHaveLength(2);
  });
  it('a page redirect to another registrable host, to http:, or a 4th hop -> redirect', async () => {
    expect((await check(rig({ [PAGE]: { status: 302, location: 'https://elsewhere.test/x' } }))).outcome).toBe('redirect');
    expect((await check(rig({ [PAGE]: { status: 302, location: 'http://example.test/x' } }))).outcome).toBe('redirect');
    const hops = rig({
      [PAGE]: { status: 302, location: 'https://example.test/a' }, 'https://example.test/a': { status: 302, location: 'https://example.test/b' },
      'https://example.test/b': { status: 302, location: 'https://example.test/c' }, 'https://example.test/c': { status: 302, location: 'https://example.test/d' },
      'https://example.test/d': { status: 200, body: BIG },
    });
    expect((await check(hops)).outcome).toBe('redirect');
  });
  it('a www alias hop is followed (robots re-read for that host) and found', async () => {
    const r = rig({ [PAGE]: { status: 301, location: 'https://www.example.test/specials' }, 'https://www.example.test/specials': { status: 200, body: BIG } });
    const out = await check(r);
    expect(out).toMatchObject({ outcome: 'found', hops: 1 });
    expect(robots(r).map((l) => l.url)).toContain('https://www.example.test/robots.txt');
  });
  for (const ip of ['10.0.0.5', '127.0.0.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:192.168.1.1', '::ffff:7f00:1', '64:ff9b::a00:5', '0:0:0:0:0:0:0:1', '0::1', '0:0:0:0:0:0:0:0', '64:ff9b:0:0:0:0:a00:5', '64:ff9b:0:0::a00:5', '0064:ff9b::a00:5']) {
    it(`a host resolving to ${ip} -> private_ip with zero HTTP requests`, async () => {
      const r = rig({ [PAGE]: { status: 200, body: BIG } }, { 'example.test': [ip] });
      expect((await check(r)).outcome).toBe('private_ip');
      expect(r.log).toHaveLength(0);
    });
  }
  it('203.0.113.10 is allowed, and any private address in a multi-answer blocks', async () => {
    expect(isPrivateAddress('203.0.113.10')).toBe(false);
    expect(isPrivateAddress('::ffff:203.0.113.10')).toBe(false);
    expect(isPrivateAddress('64:ff9b::cb00:710a')).toBe(false);
    expect(isPrivateAddress('2001:db8::1')).toBe(false);
    const pub = rig({ [PAGE]: { status: 200, body: BIG } }, { 'example.test': ['64:ff9b::cb00:710a'] });
    expect((await check(pub)).outcome).toBe('found');
    const r = rig({ [PAGE]: { status: 200, body: BIG } }, { 'example.test': ['203.0.113.10', '10.0.0.1'] });
    expect((await check(r)).outcome).toBe('private_ip');
  });
  it('isPrivateAddress covers every listed range and treats garbage as private', () => {
    for (const ip of ['0.0.0.1', '10.1.2.3', '100.64.0.1', '127.9.9.9', '169.254.1.1', '172.16.0.1', '172.31.255.255', '192.0.0.1', '192.168.0.1', '198.18.0.1', '224.0.0.1', '240.0.0.1', '::', '::1', 'fc00::1', 'fe80::1', 'ff02::1', 'not-an-ip', ''])
      expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '172.32.0.1', '100.63.0.1', '198.20.0.1']) expect(isPrivateAddress(ip), ip).toBe(false);
  });
  it('a resolver that throws or returns nothing -> transient', async () => {
    const empty = rig({ [PAGE]: { status: 200, body: BIG } }, { 'example.test': [] });
    expect((await check(empty)).outcome).toBe('transient');
  });
  it('spacing: two requests to one host are at least 2,000 ms apart', async () => {
    const r = rig({ [PAGE]: { status: 200, body: BIG } });
    await check(r);
    for (let i = 1; i < r.log.length; i++) expect(r.log[i].t - r.log[i - 1].t).toBeGreaterThanOrEqual(NIGHT_MIN_SPACING_MS);
  });
  it('spacing: Crawl-delay 5 gives at least 5,000 ms', async () => {
    const r = rig({ [RB]: { status: 200, body: 'User-agent: *\nCrawl-delay: 5\n' }, [PAGE]: { status: 200, body: BIG } });
    await check(r);
    expect(r.log[1].t - r.log[0].t).toBeGreaterThanOrEqual(5_000);
  });
  it('a bad url (http, port, userinfo) throws bad_url before any request', async () => {
    const r = rig({});
    for (const u of ['http://example.test/x', 'https://example.test:8443/x', 'https://u:p@example.test/x'])
      await expect(check(r, u)).rejects.toThrow('bad_url');
    expect(r.log).toHaveLength(0);
  });
  it('a thrown error inside check is transient', async () => {
    const deps: NightDeps = { http: async () => { throw new Error('boom'); }, resolve: async () => ['203.0.113.10'], now: () => 0, sleep: async () => {} };
    expect((await createNightFetcher(deps).check(PAGE, ['x phrase'])).outcome).toBe('transient');
  });
  it('aliasOk accepts the same host and www pairs only', () => {
    expect(aliasOk('a.test', 'a.test')).toBe(true);
    expect(aliasOk('a.test', 'www.a.test')).toBe(true);
    expect(aliasOk('www.a.test', 'a.test')).toBe(true);
    expect(aliasOk('a.test', 'b.test')).toBe(false);
    expect(aliasOk('a.test', 'x.a.test')).toBe(false);
  });
});

describe('AC11 phrase matching', () => {
  it('Taco Tuesday matches &nbsp;, a line break and lowercase inside JSON', () => {
    expect(hasPhrase('<p>TACO&nbsp;TUESDAY</p>', ['Taco Tuesday'])).toBe(true);
    expect(hasPhrase('<p>Taco\n  Tuesday</p>', ['Taco Tuesday'])).toBe(true);
    expect(hasPhrase('{"name":"taco tuesday"}', ['Taco Tuesday'])).toBe(true);
  });
  it('documented non-match: a zero-width character is not removed', () => {
    expect(hasPhrase('<p>Wine&#8203;Wednesday</p>', ['Wine Wednesday'])).toBe(false);
    expect(hasPhrase('<p>Wine​Wednesday</p>', ['Wine Wednesday'])).toBe(false);
  });
  it('"all night on Thursdays" matches the Cottonwood sentence with a curly apostrophe nearby', () => {
    expect(hasPhrase('<p>Thursdays, we don’t bother stopping. It runs all night on Thursdays.</p>', ['all night on Thursdays'])).toBe(true);
  });
  it('$12 Burger Day matches the synthetic Elfsight fixture; the renamed fixture does not', () => {
    const f = (n: string) => readFileSync(join(process.cwd(), 'ingest/fixtures/nights', n), 'utf8');
    expect(hasPhrase(f('elfsight-rmu-boot.json'), ['$12 Burger Day'])).toBe(true);
    expect(hasPhrase(f('elfsight-rmu-boot-renamed.json'), ['$12 Burger Day'])).toBe(false);
  });
  it('"Bloody Sundays" does not match "Bloody Mary Sundays"', () => {
    expect(hasPhrase('<p>Bloody Mary Sundays</p>', ['Bloody Sundays'])).toBe(false);
    expect(hasPhrase('<p>Bloody Sundays Served on Sundays only.</p>', ['Bloody Sundays'])).toBe(true);
  });
  it('normPhrase folds dashes, NBSP and whitespace runs; hasPhrase also reads the cheerio text', () => {
    expect(normPhrase('  A–B  C—D  ')).toBe('a-b c-d');
    expect(hasPhrase('<p>Taco <b>Tues</b>day</p>', ['Taco Tuesday'])).toBe(true); // raw body has tags between, the cheerio text does not
    expect(hasPhrase('<p>Taco <b>Wednesday</b></p>', ['Taco Tuesday'])).toBe(false);
  });
  it('looksJsOnly: short visible text, or a JavaScript-required message, but not a normal page', () => {
    expect(looksJsOnly('<html><body><script>var x=1</script><p>hi</p></body></html>')).toBe(true);
    expect(looksJsOnly(`<html><body>${'<p>Plenty of visible words on this page for a person to read.</p>'.repeat(10)}</body></html>`)).toBe(false);
    expect(looksJsOnly(`<html><body>${'text '.repeat(100)} JavaScript is required to view this</body></html>`)).toBe(true);
  });
});
