// Amendment N1d-2 #6: the page-side copy of the spec §4.3 op × credential matrix.
import { describe, expect, it } from 'vitest';
import { NL_CRED_KINDS, NL_OPS, nlOpAllowed, type NlCredKind, type NlOp } from './ops';

// Spec §4.3, row by row: [op, c= challenge, prefs, unsub, undo].
const MATRIX: [NlOp, boolean, boolean, boolean, boolean][] = [
  ['confirm', true, false, false, false],
  ['get_prefs', false, true, false, false],
  ['set_prefs', false, true, false, false],
  ['pause', false, true, false, false],
  ['delete', false, true, false, false],
  ['unsubscribe', false, true, true, false],
  ['undo', false, false, false, true],
  ['fresh_link', false, true, true, false],
];

describe('nlOpAllowed (§4.3 matrix)', () => {
  it('covers exactly the spec ops and credential kinds', () => {
    expect([...NL_OPS].sort()).toEqual(MATRIX.map((r) => r[0]).sort());
    expect([...NL_CRED_KINDS]).toEqual(['challenge', 'prefs', 'unsub', 'undo']);
  });

  for (const [op, ...cells] of MATRIX) {
    NL_CRED_KINDS.forEach((kind: NlCredKind, i: number) => {
      it(`${op} with ${kind} → ${cells[i] ? 'allowed' : 'forbidden'}`, () => {
        expect(nlOpAllowed(op, kind)).toBe(cells[i]);
      });
    });
    it(`${op} with no credential → forbidden`, () => {
      expect(nlOpAllowed(op, null)).toBe(false);
    });
  }
});
