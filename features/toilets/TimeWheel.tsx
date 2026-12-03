'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ClockIcon } from '@/components/icons';
import { useI18n } from '@/i18n/I18nProvider';

const ROW = 44; // px height of one row in the wheel
const VISIBLE = 5; // rows shown; the middle one is the picked one
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
// 5-minute steps keep the wheel short; opening hours are almost never at odd minutes
const MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0'));

// Rounds a time like "13:07" to the nearest minute on the wheel ("13:05")
function toWheel(time: string): [string, string] {
  const [hours, minutes] = time.split(':');
  const rounded = (Math.round(Number(minutes) / 5) * 5) % 60;
  return [hours, String(rounded).padStart(2, '0')];
}

// A time field that opens a wheel picker, so the time is chosen by scrolling or tapping
// instead of typed. Looks the same on every phone and browser, unlike <input type="time">.
export function TimeField({
  label,
  value,
  fallback,
  onChange,
}: {
  label: string;
  value: string;
  // Where the wheel starts when the field is empty, e.g. 09:00 for an opening time
  fallback: string;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const labelId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<[string, string]>(toWheel(value || fallback));

  function openPicker() {
    setDraft(toWheel(value || fallback));
    // Open the dialog before the wheels render, so they can scroll to the current time
    dialogRef.current?.showModal();
    setOpen(true);
  }

  function close() {
    dialogRef.current?.close();
  }

  function save() {
    onChange(`${draft[0]}:${draft[1]}`);
    close();
  }

  return (
    <div>
      <span id={labelId} className="text-ink-soft block text-sm">
        {label}
      </span>
      <div className="relative mt-1.5">
        <button
          type="button"
          onClick={openPicker}
          aria-labelledby={labelId}
          aria-haspopup="dialog"
          className="border-line text-ink bg-surface flex min-h-11 w-full items-center gap-2 rounded-xl border px-3 text-left text-[15px] tabular-nums"
        >
          <ClockIcon width={18} height={18} className="text-ink-soft shrink-0" />
          {value ? value : <span className="text-ink-soft">{t('add.pickTime')}</span>}
        </button>
        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label={t('add.clearTime')}
            className="text-ink-soft hover:bg-mist hover:text-ink absolute top-1/2 right-1 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-xl leading-none"
          >
            ×
          </button>
        )}
      </div>

      <dialog
        ref={dialogRef}
        aria-label={label}
        onClose={() => setOpen(false)}
        // Tapping the dark area around the picker cancels, like most phone pickers
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
        className="bg-surface text-ink m-auto w-[min(320px,calc(100vw-32px))] rounded-[20px] p-0 shadow-xl backdrop:bg-black/45"
      >
        {open && (
          <>
            <div className="border-line flex items-center justify-between border-b px-1.5 py-1.5">
              <button
                type="button"
                onClick={close}
                className="text-ink-soft hover:bg-mist min-h-11 rounded-full px-3.5"
              >
                {t('common.cancel')}
              </button>
              <h3 className="font-semibold">{label}</h3>
              <button
                type="button"
                onClick={save}
                className="text-water hover:bg-mist min-h-11 rounded-full px-3.5 font-bold"
              >
                {t('add.timeSave')}
              </button>
            </div>
            <div className="relative flex items-center justify-center gap-2 px-4 pt-3 pb-4">
              {/* The band behind the middle row marks the picked time */}
              <div
                className="bg-foam pointer-events-none absolute inset-x-4 rounded-xl"
                style={{ top: 12 + ROW * 2, height: ROW }}
              />
              <Wheel
                label={t('add.hour')}
                values={HOURS}
                value={draft[0]}
                onChange={(h) => setDraft(([, m]) => [h, m])}
                autoFocus
              />
              <span className="relative text-[22px] font-bold" aria-hidden="true">
                :
              </span>
              <Wheel
                label={t('add.minute')}
                values={MINUTES}
                value={draft[1]}
                onChange={(m) => setDraft(([h]) => [h, m])}
              />
            </div>
          </>
        )}
      </dialog>
    </div>
  );
}

// One scrolling column that loops (23 sits above 00, like a real wheel). The values are
// repeated a few times; once scrolling stops near either end, the wheel jumps back to the same
// value in the middle copy, which looks identical.
const COPIES = 7;
const MIDDLE = 3;

function Wheel({
  label,
  values,
  value,
  onChange,
  autoFocus = false,
}: {
  label: string;
  values: string[];
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const n = values.length;
  const startRow = MIDDLE * n + Math.max(0, values.indexOf(value));
  const [row, setRow] = useState(startRow);

  // Start on the current value. The dialog is already open here, so scrolling works.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = startRow * ROW;
    if (autoFocus) el.focus();
    // Only when the wheel first appears; later changes come from the user's own scrolling
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => clearTimeout(settleTimer.current), []);

  const rowAt = (el: HTMLDivElement) =>
    Math.max(0, Math.min(n * COPIES - 1, Math.round(el.scrollTop / ROW)));

  function scrollToRow(target: number, smooth: boolean) {
    ref.current?.scrollTo({ top: target * ROW, behavior: smooth ? 'smooth' : 'instant' });
  }

  function onScroll() {
    const el = ref.current;
    if (!el) return;
    const current = rowAt(el);
    if (current !== row) {
      setRow(current);
      onChange(values[current % n]);
    }
    // Once scrolling has stopped, move back into the middle copy without a visible change
    clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => {
      const settled = rowAt(el);
      if (Math.floor(settled / n) !== MIDDLE) {
        const centred = MIDDLE * n + (settled % n);
        el.scrollTop = centred * ROW;
        setRow(centred);
      }
    }, 180);
  }

  return (
    <div
      ref={ref}
      role="listbox"
      tabIndex={0}
      aria-label={label}
      aria-activedescendant={`${id}-${row}`}
      onScroll={onScroll}
      onKeyDown={(e) => {
        const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 3, PageUp: -3 }[e.key];
        if (!step || !ref.current) return;
        e.preventDefault();
        // Keys move instantly, so pressing quickly never reads a half-finished scroll
        scrollToRow(rowAt(ref.current) + step, false);
      }}
      className="no-scrollbar relative w-[76px] snap-y snap-mandatory overflow-y-auto overscroll-contain rounded-xl [mask-image:linear-gradient(transparent,#000_30%,#000_70%,transparent)]"
      style={{ height: ROW * VISIBLE }}
    >
      <div style={{ height: ROW * 2 }} />
      {Array.from({ length: n * COPIES }, (_, k) => (
        <div
          key={k}
          id={`${id}-${k}`}
          role="option"
          aria-selected={k === row}
          onClick={() => scrollToRow(k, true)}
          className={`flex cursor-pointer snap-center items-center justify-center tabular-nums select-none ${
            k === row ? 'text-ink text-[22px] font-bold' : 'text-ink-soft text-xl'
          }`}
          style={{ height: ROW }}
        >
          {values[k % n]}
        </div>
      ))}
      <div style={{ height: ROW * 2 }} />
    </div>
  );
}
