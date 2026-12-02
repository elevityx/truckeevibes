// The page-side copy of spec §4.3's op × credential matrix (Amendment N1d-2 #6). The function refuses every other pair
// with 403; the pages use this table so they never send one.

export const NL_CRED_KINDS = ['challenge', 'prefs', 'unsub', 'undo'] as const;
export type NlCredKind = (typeof NL_CRED_KINDS)[number];

const MATRIX = {
  confirm: ['challenge'],
  get_prefs: ['prefs'],
  set_prefs: ['prefs'],
  pause: ['prefs'],
  delete: ['prefs'],
  unsubscribe: ['prefs', 'unsub'],
  undo: ['undo'],
  fresh_link: ['prefs', 'unsub'],
} as const satisfies Record<string, readonly NlCredKind[]>;

export type NlOp = keyof typeof MATRIX;
export const NL_OPS = Object.keys(MATRIX) as NlOp[];

/** True when spec §4.3 lets a credential of this kind (from peek) run this op. No credential → false. */
export function nlOpAllowed(op: NlOp, kind: NlCredKind | null): boolean {
  return kind !== null && (MATRIX[op] as readonly NlCredKind[]).includes(kind);
}
