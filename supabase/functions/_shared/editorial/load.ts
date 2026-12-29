// Load editorial edition JSON by weekly issue period start (YYYY-MM-DD).

import newYear2027 from './2026-12-28.json' with { type: 'json' };
import christmas2026 from './2026-12-21.json' with { type: 'json' };
import type { EditorialEdition, EditorialSection, EditorialSectionLabel } from './types.ts';
import { EDITORIAL_SECTION_LABELS } from './types.ts';

const LABEL_SET = new Set<string>(EDITORIAL_SECTION_LABELS);

export function editionDateFromWeeklyCode(code: string): string | null {
  const m = code.match(/^W-(\d{4}-\d{2}-\d{2})(?:-R\d+)?$/);
  return m ? m[1]! : null;
}

export function editorialJsonName(date: string): string | null {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}.json` : null;
}

function isString(v: unknown): v is string {
  return typeof v === 'string';
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(isString);
}

export function parseEditorialEdition(raw: unknown): EditorialEdition | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (!isString(o.subject) || !isString(o.headline) || !isString(o.intro) || !isString(o.signoff)) return null;
  if (!Array.isArray(o.sections)) return null;
  const sections: EditorialSection[] = [];
  for (const item of o.sections) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return null;
    const s = item as Record<string, unknown>;
    if (!isString(s.label) || !LABEL_SET.has(s.label)) return null;
    if (!isString(s.slug) || !isString(s.title) || !isString(s.when) || !isString(s.place)) return null;
    if (!isString(s.linkLabel) || !isStringArray(s.body) || s.body.length === 0) return null;
    if (s.aside !== undefined && !isString(s.aside)) return null;
    sections.push({
      label: s.label as EditorialSectionLabel,
      slug: s.slug,
      title: s.title,
      when: s.when,
      place: s.place,
      body: s.body,
      linkLabel: s.linkLabel,
      ...(s.aside !== undefined ? { aside: s.aside } : {}),
    });
  }
  if (sections.length === 0) return null;
  return { subject: o.subject, headline: o.headline, intro: o.intro, signoff: o.signoff, sections };
}

// Static imports include editions in the deployed Edge Function bundle.
const bundledEdition = (rel: string): unknown => rel === './2026-12-21.json' ? christmas2026 : rel === './2026-12-28.json' ? newYear2027 : null;
let readJson = bundledEdition;

/** Test hook: replace filesystem reads. */
export function setEditorialJsonReader(fn: (rel: string) => unknown): void {
  readJson = fn;
}

export function resetEditorialJsonReader(): void {
  readJson = bundledEdition;
}

const cache = new Map<string, EditorialEdition | null>();

export function loadEditorialEdition(date: string): EditorialEdition | null {
  const name = editorialJsonName(date);
  if (!name) return null;
  if (cache.has(date)) return cache.get(date)!;
  try {
    const parsed = parseEditorialEdition(readJson(`./${name}`));
    cache.set(date, parsed);
    return parsed;
  } catch {
    cache.set(date, null);
    return null;
  }
}

export function editorialEditionForWeeklyCode(code: string): EditorialEdition | null {
  const date = editionDateFromWeeklyCode(code);
  if (!date) return null;
  return loadEditorialEdition(date);
}

export function clearEditorialCache(): void {
  cache.clear();
}