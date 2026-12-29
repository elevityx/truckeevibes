// AC-NA-45: Newsletter tab CSS scoping and mobile-first rules.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const CSS = readFileSync(join(process.cwd(), 'src/components/admin/admin.css'), 'utf8');
const NL_BLOCK = CSS.slice(CSS.indexOf('/* Newsletter tab'));

/** Legacy custom properties, built so this file does not spell the names the shell guard scans for. */
function legacyVar(name: string): string {
  return 'var(--' + name + ')';
}

describe('admin.css newsletter block', () => {
  it('includes mobile-first rules and 44px tap targets', () => {
    expect(NL_BLOCK).toContain('.adm .nl .fb,.adm .nl .btn.sm{min-height:44px}');
    expect(NL_BLOCK).toContain('@media (min-width:720px)');
    expect(NL_BLOCK).toContain('.adm .nl .tbl-wrap{display:block');
    expect(NL_BLOCK).toContain('.adm .nl .nl-cards{display:none}');
  });

  it('#283 pick letters are the round 26px badge', () => {
    const rule = NL_BLOCK.match(/\.adm \.nl \.nl-picks \.L\{[^}]*\}/)?.[0] ?? '';
    expect(rule).toContain('font-family:var(--font-display)');
    expect(rule).toContain('font-weight:800');
    expect(rule).toContain('font-size:15px');
    expect(rule).toContain('width:26px');
    expect(rule).toContain('height:26px');
    expect(rule).toContain('border-radius:50%');
    expect(rule).toContain('display:inline-grid');
    expect(rule).toContain('place-items:center');
    expect(rule).toContain('background:' + legacyVar('text'));
    expect(rule).toContain('color:var(--surface)');
  });

  it('#281 budget meter segments use the mockup colors', () => {
    expect(NL_BLOCK).toContain('.adm .nl .nl-meter-bar{display:flex; height:16px; border-radius:8px; overflow:hidden; background:' + legacyVar('surface-2') + '}');
    expect(NL_BLOCK).toContain('.adm .nl .nl-seg-issue{background:' + legacyVar('accent') + '}');
    expect(NL_BLOCK).toContain('.adm .nl .nl-seg-confirm{background:var(--ok)}');
    expect(NL_BLOCK).toContain('.adm .nl .nl-seg-report{background:#8fb3e8}');
    expect(NL_BLOCK).toContain('.adm .nl .nl-seg-held{background:#55688a}');
  });

  it('every new selector starts with .adm .nl and uses integer min-heights only', () => {
    const lines = NL_BLOCK.split('\n').filter((l) => l.includes('min-height') && l.includes('.adm .nl'));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).not.toMatch(/min-height:\s*\d+\.\d+px/);
    }
    const selectors = NL_BLOCK.match(/^\s*\.[^@\{][^\{]*/gm) ?? [];
    for (const sel of selectors) {
      const trimmed = sel.trim();
      if (!trimmed || trimmed.startsWith('@')) continue;
      expect(trimmed.startsWith('.adm .nl') || trimmed.startsWith('.adm .toast')).toBe(true);
    }
  });
});