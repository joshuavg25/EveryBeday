'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CheckIcon, ChevronDownIcon, LocateIcon, PinIcon, SortIcon } from '@/components/icons';
import { useI18n } from '@/i18n/I18nProvider';
import type { DistanceOrigin } from './search';

const options = [
  { origin: 'user', label: 'search.nearestToYou', Icon: LocateIcon },
  { origin: 'place', label: 'search.nearestToPlace', Icon: PinIcon },
] as const;

// The results header positions the menu against its right edge, including when the count wraps.
export function DistanceSort({
  origin,
  canSortByUser,
  onSelect,
}: {
  origin: DistanceOrigin;
  canSortByUser: boolean;
  onSelect: (origin: DistanceOrigin) => void;
}) {
  const { t } = useI18n();
  const menuId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const initialItem = useRef(0);
  const [open, setOpen] = useState(false);
  const currentOption = options.find((option) => option.origin === origin);
  const TriggerIcon = currentOption?.Icon ?? SortIcon;

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !containerRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', dismissOutside);
    return () => document.removeEventListener('pointerdown', dismissOutside);
  }, [open]);

  useLayoutEffect(() => {
    if (open) {
      const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]');
      items?.[initialItem.current]?.focus({ preventScroll: true });
    }
  }, [open]);

  function openMenu(index: number) {
    initialItem.current = index;
    setOpen(true);
  }

  function closeMenu(restoreFocus = true) {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
    else triggerRef.current?.blur();
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
      return;
    }
    if (event.key === 'Tab' && event.shiftKey) {
      closeMenu();
      return;
    }
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'));
    const index = items.findIndex((item) => item === document.activeElement);
    let next: number;
    switch (event.key) {
      case 'ArrowDown':
        next = (index + 1) % items.length;
        break;
      case 'ArrowUp':
        next = (index + items.length - 1) % items.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = items.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    items[next]?.focus({ preventScroll: true });
  }

  return (
    <div
      ref={containerRef}
      className="ms-auto min-w-0"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      {/* Extend the touch target 6px above and below the visible button. */}
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        onPointerDown={(event) => {
          // A tap on the trigger can blur the focused menu item before click.
          if (open && event.button === 0) event.preventDefault();
        }}
        onClick={(event) => {
          if (open) closeMenu(event.detail === 0);
          else openMenu(origin === 'place' ? 1 : 0);
        }}
        onKeyDown={(event) => {
          if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            openMenu(event.key === 'ArrowUp' ? options.length - 1 : 0);
          }
        }}
        className="border-ink-soft/35 hover:border-ink-soft/70 hover:bg-mist aria-expanded:border-water/70 aria-expanded:text-ink relative flex min-h-8 max-w-full cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-0.5 text-start text-xs transition-colors aria-disabled:cursor-wait any-pointer-coarse:after:absolute any-pointer-coarse:after:inset-x-0 any-pointer-coarse:after:-inset-y-[7px]"
      >
        <TriggerIcon width={14} height={14} className="text-water shrink-0" />
        <span className="wrap-anywhere">{t(currentOption?.label ?? 'search.sortByDistance')}</span>
        <ChevronDownIcon
          width={14}
          height={14}
          className={`shrink-0 ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div
          id={menuId}
          ref={menuRef}
          role="menu"
          aria-label={t('search.sortByDistance')}
          onKeyDown={handleMenuKeyDown}
          className="border-ink-soft/35 shadow-float absolute inset-e-0 top-full z-20 mt-2 w-64 max-w-full rounded-xl border bg-[color-mix(in_srgb,var(--color-surface)_90%,var(--color-ink-soft))] p-1"
        >
          <p aria-hidden="true" className="px-2.5 py-2 text-sm">
            {t('search.sortByDistance')}
          </p>
          {options.map(({ origin: option, label, Icon }) => {
            const available = option === 'place' || canSortByUser;
            const checked = option === origin;
            return (
              <button
                key={option}
                type="button"
                role="menuitemradio"
                tabIndex={-1}
                aria-checked={checked}
                aria-disabled={!available}
                onClick={() => {
                  if (!available) return;
                  closeMenu();
                  onSelect(option);
                }}
                className="text-ink hover:bg-mist focus-visible:bg-mist aria-checked:bg-foam flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-start text-sm focus-visible:-outline-offset-2 aria-disabled:cursor-default aria-disabled:opacity-55"
              >
                <Icon width={17} height={17} className="text-water shrink-0" />
                <span className="flex-1">{t(label)}</span>
                {checked && <CheckIcon width={16} height={16} className="text-water shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
