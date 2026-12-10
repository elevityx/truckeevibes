import type { NlSource } from '@/lib/data/newsletter';

export const NL_FOLD_EVENT = 'nl:fold';

export type NlFoldDetail = { source: NlSource; trigger?: HTMLElement | null };

export function openFold(source: NlSource, trigger?: HTMLElement | null) {
  window.dispatchEvent(new CustomEvent<NlFoldDetail>(NL_FOLD_EVENT, { detail: { source, trigger } }));
}