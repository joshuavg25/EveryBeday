'use client';

import { useState, type ReactNode } from 'react';
import { useI18n } from '@/i18n/I18nProvider';
import { TimeField } from './TimeWheel';

// Inputs shared by the add and edit forms, so both look and behave the same

// Inputs shared by the add and edit forms, so both look and behave the same

export const inputClass =
  'border-line mt-1.5 block min-h-11 w-full rounded-xl border bg-surface px-3 text-[15px] font-normal';

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block text-sm font-medium">
      {label}
      {children}
    </label>
  );
}

// A row of options where exactly one is picked, e.g. the bidet type
export function Choice<T extends string>({
  legend,
  options,
  value,
  onChange,
  label,
}: {
  legend: string;
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  label: (value: T) => string;
}) {
  return (
    <fieldset>
      <legend className="text-sm font-medium">{legend}</legend>
      <div className="mt-1.5 flex flex-wrap gap-2">
        {options.map((option) => (
          <label
            key={option}
            className={`flex min-h-11 cursor-pointer items-center rounded-full border px-4 text-[15px] has-focus-visible:outline-2 has-focus-visible:outline-offset-2 ${
              value === option
                ? 'border-action bg-action text-on-action hover:bg-action-deep'
                : 'border-line text-ink hover:bg-mist bg-surface'
            }`}
          >
            <input
              type="radio"
              className="sr-only"
              checked={value === option}
              onChange={() => onChange(option)}
            />
            {label(option)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function Toggle({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px]">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="accent-water h-5 w-5"
      />
      {children}
    </label>
  );
}

// Reads the first two times out of a saved value: "09:00–18:00", "13.00-24.00" and
// "Mo-Fr 09:00-18:00" all work. Returns null when the value has no time range.
export function parseHours(value: string): [string, string] | null {
  const times = value.match(/\b\d{1,2}[:.]\d{2}\b/g);
  if (!times || times.length < 2) return null;
  // The wheel has no 24:00, so midnight is 00:00
  const normalize = (time: string) => {
    const [hours, minutes] = time.split(/[:.]/);
    return `${String(Number(hours) % 24).padStart(2, '0')}:${minutes}`;
  };
  return [normalize(times[0]), normalize(times[1])];
}

// Closing at midnight reads better as "24:00" than "00:00"
export const formatHours = (opens: string, closes: string) =>
  `${opens}–${closes === '00:00' ? '24:00' : closes}`;

// Two wheel time pickers for opening hours.
// Reports the range as text ("10:00–22:00"), "" when both are empty, or null when only one
// is picked, so the form can ask for the other.
export function HoursField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string | null) => void;
}) {
  const { t } = useI18n();
  const initial = parseHours(value);
  const [opens, setOpens] = useState(initial?.[0] ?? '');
  const [closes, setCloses] = useState(initial?.[1] ?? '');
  // A value saved before the pickers existed that has no time range in it
  const legacy = value && !initial ? value : null;

  function update(nextOpens: string, nextCloses: string) {
    setOpens(nextOpens);
    setCloses(nextCloses);
    if (nextOpens && nextCloses) onChange(formatHours(nextOpens, nextCloses));
    else if (!nextOpens && !nextCloses) onChange('');
    else onChange(null);
  }

  return (
    <fieldset>
      <legend className="text-sm font-medium">{t('add.hours')}</legend>
      <div className="mt-1.5 grid grid-cols-2 gap-3">
        <TimeField
          label={t('add.opens')}
          value={opens}
          fallback="09:00"
          onChange={(time) => update(time, closes)}
        />
        <TimeField
          label={t('add.closes')}
          value={closes}
          fallback="18:00"
          onChange={(time) => update(opens, time)}
        />
      </div>
      {legacy && (
        <p className="text-ink-soft mt-1.5 text-sm">{t('add.hoursSaved', { hours: legacy })}</p>
      )}
      {/* 13:00 to 02:00 is a normal late-night place, not a mistake */}
      {opens && closes && closes !== '00:00' && closes <= opens && (
        <p className="text-ink-soft mt-1.5 text-sm">{t('add.closesNextDay')}</p>
      )}
    </fieldset>
  );
}
