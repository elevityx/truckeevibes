// AC-S1-05/06: the public CSS carries no raw colors; the browser-chrome color equals the ground token.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const files = ['src/app/globals.css', 'src/components/list/list.css'];

describe('AC-S1-05 public CSS has no raw color literals', () => {
  for (const f of files) {
    it(`${f} has no hex colors`, () => {
      const css = readFileSync(join(process.cwd(), f), 'utf8');
      expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
    });
    it(`${f} has no rgb/hsl functions`, () => {
      const css = readFileSync(join(process.cwd(), f), 'utf8');
      expect(css.match(/\b(rgba?|hsla?)\(/g) ?? []).toEqual([]);
    });
  }
});

describe('AC-S1-06 layout themeColor equals ground', () => {
  it('layout.tsx themeColor equals ground in both themes', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/layout.tsx'), 'utf8');
    const tokens = JSON.parse(readFileSync(join(process.cwd(), 'src/styles/tokens.json'), 'utf8')) as {
      color: { tokens: { name: string; value: { daylight: string; afterdark: string } }[] };
    };
    const ground = tokens.color.tokens.find((c) => c.name === 'ground')!.value;
    expect(src).toContain(`color: '${ground.daylight}'`);
    expect(src).toContain(`color: '${ground.afterdark}'`);
  });
});

describe('AC-S3-21 hover guard', () => {
  it('every :hover sits inside @media (hover:hover) and (pointer:fine)', () => {
    for (const f of files) {
      let css = readFileSync(join(process.cwd(), f), 'utf8');
      for (let i = css.indexOf('@media (hover:hover) and (pointer:fine)'); i !== -1; i = css.indexOf('@media (hover:hover) and (pointer:fine)')) {
        let j = css.indexOf('{', i);
        let depth = 1;
        while (depth) {
          j++;
          if (css[j] === '{') depth++;
          else if (css[j] === '}') depth--;
        }
        css = css.slice(0, i) + css.slice(j + 1);
      }
      expect(css.includes(':hover'), f).toBe(false);
    }
  });
});