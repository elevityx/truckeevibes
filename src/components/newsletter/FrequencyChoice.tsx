'use client';

import { useId, useRef } from 'react';
import type { NlEmailPrefs } from '@/lib/data/newsletter';

export type NlFrequency = 'weekly' | 'monthly' | 'both' | 'none';

export function prefsToFrequency(prefs: NlEmailPrefs): NlFrequency {
  if (prefs.weekly && prefs.monthly) return 'both';
  if (prefs.weekly) return 'weekly';
  if (prefs.monthly) return 'monthly';
  return 'none';
}

export function frequencyToPrefs(freq: NlFrequency): NlEmailPrefs {
  if (freq === 'weekly') return { weekly: true, monthly: false };
  if (freq === 'monthly') return { weekly: false, monthly: true };
  if (freq === 'both') return { weekly: true, monthly: true };
  return { weekly: false, monthly: false };
}

const OPTIONS: { value: Exclude<NlFrequency, 'none'>; label: string }[] = [
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'both', label: 'Both' },
];

interface Props {
  value: NlFrequency;
  onChange(next: NlFrequency): void;
  disabled?: boolean;
  allowNone?: boolean;
  /** Hide Weekly/Monthly schedule lines (signup popup §16.24). */
  hideSchedule?: boolean;
}

/** Pill radiogroup for Weekly / Monthly / Both (§16.21 rule 3). */
export default function FrequencyChoice({ value, onChange, disabled, allowNone, hideSchedule }: Props) {
  const gid = useId();
  const refs = useRef<(HTMLInputElement | null)[]>([]);

  const pick = (v: Exclude<NlFrequency, 'none'>) => {
    if (disabled) return;
    onChange(v);
  };

  const onKey = (e: React.KeyboardEvent, i: number) => {
    if (disabled) return;
    const last = OPTIONS.length - 1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      const next = i === last ? 0 : i + 1;
      pick(OPTIONS[next].value);
      refs.current[next]?.focus();
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = i === 0 ? last : i - 1;
      pick(OPTIONS[next].value);
      refs.current[next]?.focus();
    }
  };

  const shown = value === 'none' && !allowNone ? 'both' : value === 'none' ? null : value;

  return (
    <fieldset className="nl-freq-fs" disabled={disabled}>
      <legend className="field-label">How often?</legend>
      <div className="nl-freq" role="radiogroup" aria-label="How often?">
        {OPTIONS.map((opt, i) => {
          const id = `${gid}-${opt.value}`;
          const checked = shown === opt.value;
          return (
            <label key={opt.value} htmlFor={id}>
              <input
                ref={(el) => {
                  refs.current[i] = el;
                }}
                id={id}
                type="radio"
                name={gid}
                value={opt.value}
                checked={checked}
                tabIndex={checked ? 0 : value === 'none' && allowNone && i === 0 ? 0 : -1}
                onChange={() => pick(opt.value)}
                onKeyDown={(e) => onKey(e, i)}
              />
              <span className="nl-freq-pill">{opt.label}</span>
            </label>
          );
        })}
      </div>
      {hideSchedule ? null : (
        <div className="nl-freq-schedule">
          <p>
            <strong>Weekly:</strong> 5–7 picks, Sundays at 6 pm.
          </p>
          <p>
            <strong>Monthly:</strong> a Wednesday evening, 1–2 weeks before each month.
          </p>
        </div>
      )}
    </fieldset>
  );
}