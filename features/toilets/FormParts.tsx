import type { ReactNode } from 'react';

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
