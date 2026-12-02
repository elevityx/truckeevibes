'use client';

import type { NlEmailPrefs } from '@/lib/data/newsletter';

interface Props {
  value: NlEmailPrefs;
  onChange(next: NlEmailPrefs): void;
  idPrefix: string;
}

/** Weekly and Monthly toggles only (§4.7; no weekend). */
export default function EmailsChoice({ value, onChange, idPrefix }: Props) {
  const flip = (key: 'weekly' | 'monthly') => onChange({ ...value, [key]: !value[key] });
  return (
    <div>
      <label className="choice">
        <input
          id={`${idPrefix}-weekly`}
          type="checkbox"
          checked={value.weekly}
          onChange={() => flip('weekly')}
        />
        <span>
          <b>Weekly picks</b>
          <span className="lede"> Sunday evenings, 6 pm</span>
        </span>
      </label>
      <label className="choice">
        <input
          id={`${idPrefix}-monthly`}
          type="checkbox"
          checked={value.monthly}
          onChange={() => flip('monthly')}
        />
        <span>
          <b>Monthly picks</b>
          <span className="lede"> A Wednesday evening, 1–2 weeks before each month</span>
        </span>
      </label>
    </div>
  );
}