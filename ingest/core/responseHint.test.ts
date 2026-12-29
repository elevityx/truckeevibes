import { describe, expect, it } from 'vitest';
import { responseHint } from './responseHint';

const hint = (body: string, headers: Record<string, string> = {}, status = 200) =>
  responseHint(status, new Headers(headers), new TextEncoder().encode(body));

describe('responseHint', () => {
  it('tells an empty body, a page, a cut calendar and a whole calendar apart', () => {
    expect(hint('')).toBe('http_200 type_none body_empty');
    expect(hint(' \n')).toBe('http_200 type_none body_blank');
    expect(hint('\uFEFF<!DOCTYPE html><title>x</title>', { 'content-type': 'text/html; charset=UTF-8' })).toBe('http_200 type_html body_html');
    expect(hint('BEGIN:VCALENDAR\r\nVERSION:2.0', { 'content-type': 'text/calendar' })).toBe('http_200 type_calendar body_ics_cut');
    expect(hint('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', { 'content-type': 'text/calendar' })).toBe('http_200 type_calendar body_ics');
    expect(hint('{"a":1}', { 'content-type': 'application/json' })).toBe('http_200 type_json body_json');
    expect(hint('Service message')).toBe('http_200 type_none body_other');
  });
  it('names a challenge from its own header or its own page marker', () => {
    expect(hint('<html></html>', { 'content-type': 'text/html', 'cf-mitigated': 'challenge' }, 403)).toBe('http_403 type_html body_html challenge_cloudflare');
    expect(hint('<html></html>', { 'content-type': 'text/html', 'sg-captcha': 'challenge' }, 202)).toBe('http_202 type_html body_html challenge_siteground');
    expect(hint('<html><meta http-equiv="refresh" content="0;/.well-known/sgcaptcha/?r=x"></html>')).toContain('challenge_siteground');
    // Cloudflare adds this script to ordinary pages, so on its own it is not a challenge.
    expect(hint('<html><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></html>')).not.toContain('challenge');
  });
  it('never repeats anything the site sent (V11)', () => {
    const out = hint('SENTINEL-BODY', { 'content-type': 'application/x-sentinel-type', 'cf-mitigated': 'sentinel', server: 'sentinel' });
    expect(out).toBe('http_200 type_other body_other');
  });
});
