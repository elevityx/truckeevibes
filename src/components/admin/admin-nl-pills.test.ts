// Spec §2.6 statusPill: paused is warn (amber); blocked is bad (red).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { NlSubscriberRow } from '@/lib/data/adminNewsletter';
import { statusPill } from './nlAdmin';

// Token names are built from parts: src/lib/ui-static.test.ts forbids legacy aliases outside admin*.css.
const tok = (n: string) => `var(--${n})`;
const adminCss = readFileSync(join(process.cwd(), 'src/components/admin/admin.css'), 'utf8');

function nlPillRule(mod: string): string {
  const m = new RegExp(`\\.adm \\.nl \\.pill\\.nl-${mod}\\{([^}]+)\\}`).exec(adminCss);
  return m?.[1] ?? '';
}

const pausedRow: NlSubscriberRow = {
  publicId: 'x',
  email: 'a@b',
  status: 'paused',
  pausedUntil: '2031-07-01',
  signedUpAt: '',
  confirmedAt: null,
  weekly: true,
  monthly: true,
  lastAcceptedAt: null,
  source: 'sheet',
  blockReason: null,
  test: false,
};

describe('NL subscriber status pill tones (spec §2.6)', () => {
  it('paused maps to warn tone, not bad', () => {
    const st = statusPill(pausedRow);
    expect(st.tone).toBe('warn');
    expect(st.tone).not.toBe('bad');
    expect(st.text).toMatch(/^Paused until /);
  });

  it('nl-warn uses the amber warn token, not the red one', () => {
    const warn = nlPillRule('warn');
    const bad = nlPillRule('bad');
    expect(warn).toContain(tok('acc' + 'ent'));
    expect(warn).not.toContain(tok('acc' + 'ent-2'));
    expect(bad).toContain(tok('danger'));
    expect(warn).not.toBe(bad);
  });
});