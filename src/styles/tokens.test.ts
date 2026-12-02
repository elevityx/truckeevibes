// AC-R1a-03: contrast pairs from the design tokens, both themes, plus the byte-identity pin.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** sha256 of the approved design-token file: Brand refresh build S1 (2026-12; DESIGN.md rev 3). Change it only with an owner-approved token change. */
const DS_TOKENS_SHA256 = 'f8b16f443c7cdc4b47282badffb01884510e7f38372051c39cad613ccbbb4ba7';

const raw = readFileSync(join(process.cwd(), 'src/styles/tokens.json'));
type Mix = { mix: string; percent: number; into: string } | { token: string };
type TypeStyle = {
  name: string;
  fontSize: string;
  lineHeight: string;
  fontWeight: number;
  letterSpacing?: string;
};
const tokens = JSON.parse(raw.toString('utf8')) as {
  color: { tokens: { name: string; value: { daylight: string; afterdark: string }; derivation?: { daylight: Mix; afterdark: Mix } }[] };
  type: { groups: { name: string; styles: TypeStyle[] }[] };
  spacing: { tokens: { name: string; value: string }[] };
  radius: { tokens: { name: string; value: string }[] };
};

type Theme = 'daylight' | 'afterdark';
const color = (name: string, theme: Theme): string => {
  const t = tokens.color.tokens.find((c) => c.name === name);
  if (!t) throw new Error(`no token ${name}`);
  return t.value[theme];
};

function lum(hex: string): number {
  const h = hex.replace('#', '').slice(0, 6);
  const ch = [0, 2, 4].map((i) => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const THEMES: Theme[] = ['daylight', 'afterdark'];
// alpenglow-ink on surface-raised is 4.36:1 in Daylight; the design system says to use ink there.
const NOT_A_TEXT_PAIR = [['alpenglow-ink', 'surface-raised']];

describe('AC-R1a-03 contrast', () => {
  for (const theme of THEMES) {
    describe(theme, () => {
      for (const fg of ['ink', 'ink-muted', 'river', 'alpenglow-ink', 'pine', 'danger'])
        for (const bg of ['ground', 'surface'])
          it(`${fg} on ${bg} >= 4.5`, () => expect(contrast(color(fg, theme), color(bg, theme))).toBeGreaterThanOrEqual(4.5));
      for (const fg of ['ink', 'ink-muted', 'river'])
        it(`${fg} on surface-raised >= 4.5`, () => expect(contrast(color(fg, theme), color('surface-raised', theme))).toBeGreaterThanOrEqual(4.5));
      for (const [fg, bg] of [['on-river', 'river'], ['on-alpenglow', 'alpenglow'], ['on-aspen', 'aspen']])
        it(`${fg} on ${bg} >= 4.5`, () => expect(contrast(color(fg, theme), color(bg, theme))).toBeGreaterThanOrEqual(4.5));
      for (const bg of ['ground', 'surface', 'surface-raised'])
        it(`line-strong on ${bg} >= 3.0`, () => expect(contrast(color('line-strong', theme), color(bg, theme))).toBeGreaterThanOrEqual(3));
    });
  }
  it('the excluded pair really is below 4.5 in Daylight (why it is not a text pair)', () => {
    expect(NOT_A_TEXT_PAIR).toContainEqual(['alpenglow-ink', 'surface-raised']);
    for (const [fg, bg] of NOT_A_TEXT_PAIR) expect(contrast(color(fg, 'daylight'), color(bg, 'daylight'))).toBeLessThan(4.5);
  });
  it('the contrast check can fail: a fixture pair of #949494 on white is below 4.5', () => {
    expect(contrast('#949494', '#ffffff')).toBeLessThan(4.5);
  });
});

// Brand Kit v2 (2026-12-01): every tint is a palette token or an oklab mix of two palette tokens, and its pairs pass AA.
function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}
function toOklab(hex: string): number[] {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => srgbToLinear(parseInt(h.slice(i, i + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function fromOklab([L, a, b]: number[]): number[] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((c) => Math.round(Math.min(1, Math.max(0, linearToSrgb(c))) * 255));
}
/** color-mix(in oklab, a pct%, b), as 0..255 channels. */
function mixOklab(a: string, pct: number, b: string): number[] {
  const [A, B] = [toOklab(a), toOklab(b)];
  return fromOklab(A.map((v, i) => v * (pct / 100) + B[i] * (1 - pct / 100)));
}
const channels = (hex: string) => [0, 2, 4].map((i) => parseInt(hex.replace('#', '').slice(i, i + 2), 16));

const DERIVED = ['wash', 'band-lists', 'band-dates', 'band-filters'];
const PALETTE = ['ground', 'surface', 'surface-raised', 'river', 'pine', 'aspen'];

describe('Brand Kit v2: shading tokens come from the palette', () => {
  it('every derived token names its derivation', () => {
    for (const name of DERIVED) expect(tokens.color.tokens.find((c) => c.name === name)?.derivation, name).toBeDefined();
  });
  for (const theme of THEMES)
    for (const name of DERIVED)
      it(`${name} (${theme}) equals its mix of palette tokens, within 1/255 per channel`, () => {
        const d = tokens.color.tokens.find((c) => c.name === name)!.derivation![theme];
        const want = 'token' in d ? channels(color(d.token, theme)) : mixOklab(color(d.mix, theme), d.percent, color(d.into, theme));
        if ('token' in d) expect(PALETTE).toContain(d.token);
        else {
          expect(PALETTE).toContain(d.mix);
          expect(PALETTE).toContain(d.into);
        }
        const have = channels(color(name, theme));
        have.forEach((v, i) => expect(Math.abs(v - want[i]), `${name} channel ${i}`).toBeLessThanOrEqual(1));
      });
  it('the mix check can fail: a hand-picked band (#dce9ef, the pre-v2 lists band) is not river 16% into surface', () => {
    const want = mixOklab(color('river', 'daylight'), 16, color('surface', 'daylight'));
    expect(channels('#dce9ef').some((v, i) => Math.abs(v - want[i]) > 1)).toBe(true);
  });
});

describe('Brand Kit v2 contrast', () => {
  for (const theme of THEMES) {
    describe(theme, () => {
      for (const [fg, bg] of [['river', 'band-lists'], ['ink-muted', 'band-dates'], ['pine', 'band-filters'], ['ink', 'band-lists'], ['ink', 'band-dates'], ['ink', 'band-filters'], ['river', 'wash'], ['ink', 'wash']])
        it(`label ${fg} on ${bg} >= 4.5`, () => expect(contrast(color(fg, theme), color(bg, theme))).toBeGreaterThanOrEqual(4.5));
      for (const bg of ['band-lists', 'band-dates', 'band-filters'])
        it(`chip outline line-strong on ${bg} >= 3.0`, () => expect(contrast(color('line-strong', theme), color(bg, theme))).toBeGreaterThanOrEqual(3));
      const LIST: [string, string][] = [['lupine', 'tint-art'], ['river', 'tint-music'], ['alpenglow-ink', 'tint-21'], ['aspen-ink', 'tint-kids'], ['lake', 'tint-family'], ['pine', 'tint-outdoors'], ['cocoa', 'tint-food']];
      for (const [icon, tint] of LIST) {
        it(`list icon ${icon} on ${tint} >= 4.3 (icons need 3:1; kept near text grade)`, () => expect(contrast(color(icon, theme), color(tint, theme))).toBeGreaterThanOrEqual(4.3));
        for (const bg of ['surface', 'ground'])
          it(`list icon ${icon} on ${bg} >= 4.5`, () => expect(contrast(color(icon, theme), color(bg, theme))).toBeGreaterThanOrEqual(4.5));
      }
      it('river month on the surface-raised date chip >= 4.5', () => expect(contrast(color('river', theme), color('surface-raised', theme))).toBeGreaterThanOrEqual(4.5));
    });
  }
});

describe('AC-R1a-03 tokens.json is the approved file', () => {
  it('sha256 matches DS_TOKENS_SHA256', () => expect(createHash('sha256').update(raw).digest('hex')).toBe(DS_TOKENS_SHA256));
});

function styleByName(name: string): { style: TypeStyle; group: string } | undefined {
  for (const g of tokens.type.groups) {
    const style = g.styles.find((s) => s.name === name);
    if (style) return { style, group: g.name };
  }
  return undefined;
}

describe('Brand refresh: approved sizes are tokens', () => {
  const approved: [string, string, string, number, string][] = [
    ['row-title', '16px', '20px', 700, 'Text'],
    ['date-day', '22px', '22px', 800, 'Display'],
    ['date-day-sm', '18px', '18px', 800, 'Display'],
    ['list-count', '25px', '25px', 600, 'Display'],
    ['list-count-sm', '20px', '20px', 600, 'Display'],
    ['group-head-sm', '18px', '22px', 700, 'Display'],
    ['band-label', '12px', '16px', 700, 'Text'],
  ];

  for (const [name, fontSize, lineHeight, fontWeight, groupHint] of approved) {
    it(`${name} is ${fontSize}/${lineHeight}/${fontWeight} in ${groupHint}`, () => {
      const hit = styleByName(name);
      expect(hit, name).toBeDefined();
      expect(hit!.style.fontSize).toBe(fontSize);
      expect(hit!.style.lineHeight).toBe(lineHeight);
      expect(hit!.style.fontWeight).toBe(fontWeight);
      if (groupHint === 'Display') expect(hit!.group.startsWith('Display')).toBe(true);
      else expect(hit!.group.startsWith('Text')).toBe(true);
    });
  }

  it('each approved style name appears exactly once across groups', () => {
    const names = approved.map(([n]) => n);
    for (const name of names) {
      const hits = tokens.type.groups.flatMap((g) => g.styles.filter((s) => s.name === name));
      expect(hits).toHaveLength(1);
    }
  });

  it('band-label letterSpacing is 0.12em', () => {
    expect(styleByName('band-label')!.style.letterSpacing).toBe('0.12em');
  });

  it('space-row is 6px', () => {
    expect(tokens.spacing.tokens.find((t) => t.name === 'space-row')?.value).toBe('6px');
  });

  it('radius-chip-sm is 8px', () => {
    expect(tokens.radius.tokens.find((t) => t.name === 'radius-chip-sm')?.value).toBe('8px');
  });

  it('still has exactly 32 color tokens', () => {
    expect(tokens.color.tokens).toHaveLength(32);
  });
});

const LIST_INKS = ['river', 'lupine', 'alpenglow-ink', 'aspen-ink', 'lake', 'pine', 'cocoa'] as const;

describe('Brand refresh contrast', () => {
  for (const theme of THEMES) {
    describe(theme, () => {
      it('ink-muted on wash >= 4.5', () => expect(contrast(color('ink-muted', theme), color('wash', theme))).toBeGreaterThanOrEqual(4.5));
      it('line-strong on wash >= 3.0', () => expect(contrast(color('line-strong', theme), color('wash', theme))).toBeGreaterThanOrEqual(3));
      for (const icon of LIST_INKS)
        it(`list ink ${icon} on wash >= 3.0`, () => expect(contrast(color(icon, theme), color('wash', theme))).toBeGreaterThanOrEqual(3));
      it('on-alpenglow on alpenglow >= 4.5', () => expect(contrast(color('on-alpenglow', theme), color('alpenglow', theme))).toBeGreaterThanOrEqual(4.5));
      it('ink on surface-raised >= 4.5', () => expect(contrast(color('ink', theme), color('surface-raised', theme))).toBeGreaterThanOrEqual(4.5));
    });
  }
});
