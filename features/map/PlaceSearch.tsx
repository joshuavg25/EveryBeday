'use client';

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { PinIcon, SearchIcon } from '@/components/icons';
import { api } from '@/features/api/client';
import { toiletName } from '@/features/toilets/format';
import type { ToiletPin } from '@/features/toilets/types';
import { useI18n } from '@/i18n/I18nProvider';

export type PlaceSearchResult = {
  id: string;
  label: string;
  address: string;
  lat: number;
  lng: number;
};

type SearchResult =
  | { kind: 'place'; place: PlaceSearchResult; label: string; address: string }
  | { kind: 'toilet'; toilet: ToiletPin; label: string; address: string };

type ServiceResults = { available: boolean; results: PlaceSearchResult[] };

// Fetch enough matches to make the list useful, while the panel itself shows eight at a time.
const SEARCH_PAGE_SIZE = 15;

const validCoordinate = (value: string) => {
  const coordinate = Number(value);
  return Number.isFinite(coordinate) ? coordinate : null;
};

function searchPlaces(query: string): Promise<ServiceResults> {
  return new Promise((resolve) => {
    try {
      new kakao.maps.services.Places().keywordSearch(
        query,
        (items, status) => {
          if (status !== kakao.maps.services.Status.OK) {
            resolve({ available: status !== kakao.maps.services.Status.ERROR, results: [] });
            return;
          }

          const results = items.flatMap((item) => {
            const lat = validCoordinate(item.y);
            const lng = validCoordinate(item.x);
            if (lat === null || lng === null) return [];
            return [
              {
                id: `place-${item.id}`,
                label: item.place_name,
                address: item.road_address_name || item.address_name,
                lat,
                lng,
              },
            ];
          });
          resolve({ available: true, results });
        },
        { size: SEARCH_PAGE_SIZE },
      );
    } catch {
      resolve({ available: false, results: [] });
    }
  });
}

function searchAddresses(query: string): Promise<ServiceResults> {
  return new Promise((resolve) => {
    try {
      new kakao.maps.services.Geocoder().addressSearch(
        query,
        (items, status) => {
          if (status !== kakao.maps.services.Status.OK) {
            resolve({ available: status !== kakao.maps.services.Status.ERROR, results: [] });
            return;
          }

          const results = items.flatMap((item) => {
            const lat = validCoordinate(item.y);
            const lng = validCoordinate(item.x);
            if (lat === null || lng === null) return [];
            const address = item.road_address?.address_name ?? item.address_name;
            return [
              {
                id: `address-${item.x}-${item.y}`,
                label: address,
                address,
                lat,
                lng,
              },
            ];
          });
          resolve({ available: true, results });
        },
        { page: 1, size: SEARCH_PAGE_SIZE, analyze_type: kakao.maps.services.AnalyzeType.SIMILAR },
      );
    } catch {
      resolve({ available: false, results: [] });
    }
  });
}

function uniqueResults(results: PlaceSearchResult[]) {
  const seen = new Set<string>();
  return results.filter((result) => {
    const key = `${result.lat.toFixed(6)},${result.lng.toFixed(6)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// With onSelectToilet, search only the toilet catalog. Without it, search Kakao's address
// and place-name indexes for choosing a new toilet location.
export function PlaceSearch({
  onSelect,
  onSelectToilet,
  toiletFilters = '',
  disabled = false,
  className = '',
  resultsClassName = '',
  resultsPortal,
  onResultsOpenChange,
  onResultsOpenRequest,
  resultsForcedClosed = false,
}: {
  onSelect?: (result: PlaceSearchResult) => void;
  onSelectToilet?: (toilet: ToiletPin) => void;
  toiletFilters?: string;
  disabled?: boolean;
  className?: string;
  resultsClassName?: string;
  resultsPortal?: Element | null;
  onResultsOpenChange?: (open: boolean) => void;
  onResultsOpenRequest?: () => void;
  resultsForcedClosed?: boolean;
}) {
  const { t, locale } = useI18n();
  const listId = useId();
  const requestId = useRef(0);
  const debounceTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const skipNextSearch = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsPanelRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [focused, setFocused] = useState(false);
  const [resultsNeedScrollbar, setResultsNeedScrollbar] = useState(false);

  useEffect(
    () => () => {
      requestId.current += 1;
      clearTimeout(debounceTimer.current);
    },
    [],
  );

  // `/` focuses this search on Windows, Linux, and macOS without hijacking typed text.
  useEffect(() => {
    const focusSearchShortcut = (event: globalThis.KeyboardEvent) => {
      const target = event.target;
      const isTextField =
        target instanceof HTMLElement &&
        (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
      if (
        event.defaultPrevented ||
        event.key !== '/' ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        isTextField ||
        disabled
      ) {
        return;
      }

      event.preventDefault();
      inputRef.current?.focus();
    };

    window.addEventListener('keydown', focusSearchShortcut);
    return () => window.removeEventListener('keydown', focusSearchShortcut);
  }, [disabled]);

  const closeResults = useCallback(() => {
    onResultsOpenChange?.(false);
    setOpen(false);
  }, [onResultsOpenChange]);
  const showResults = useCallback(() => {
    // Update related UI in the same React batch as the panel, preventing a one-frame
    // toast offset before the search results are painted.
    onResultsOpenRequest?.();
    onResultsOpenChange?.(true);
    setOpen(true);
  }, [onResultsOpenChange, onResultsOpenRequest]);
  const searchesToilets = Boolean(onSelectToilet);

  const select = (result: SearchResult) => {
    skipNextSearch.current = true;
    setQuery(result.label);
    closeResults();
    setResults([]);
    setActiveIndex(-1);
    if (result.kind === 'toilet') onSelectToilet?.(result.toilet);
    else onSelect?.(result.place);
  };

  const search = useCallback(
    async (trimmed: string) => {
      const currentRequest = ++requestId.current;
      setLoading(true);
      setFailed(false);
      showResults();
      setActiveIndex(-1);

      if (searchesToilets) {
        try {
          const params = new URLSearchParams(toiletFilters);
          params.set('q', trimmed);
          const data = await api<{
            results: { toilet: ToiletPin; address: string | null }[];
          }>(`/api/toilets/search?${params}`);
          if (currentRequest !== requestId.current) return;
          // The main map must never fall back to Kakao's general place index: every result
          // shown here needs to be a toilet already stored in our catalog.
          setResults(
            data.results.map(({ toilet, address }) => ({
              kind: 'toilet',
              toilet,
              label: toiletName(toilet, locale),
              address: [toilet.buildingName, address].filter(Boolean).join(' · '),
            })),
          );
          setLoading(false);
          return;
        } catch {
          if (currentRequest !== requestId.current) return;
          setFailed(true);
          setLoading(false);
          return;
        }
      }

      const [places, addresses] = await Promise.all([
        searchPlaces(trimmed),
        searchAddresses(trimmed),
      ]);
      if (currentRequest !== requestId.current) return;

      const nextResults = uniqueResults([...places.results, ...addresses.results]);
      setResults(
        nextResults.map((place) => ({
          kind: 'place',
          place,
          label: place.label,
          address: place.address,
        })),
      );
      setFailed(!places.available && !addresses.available);
      setLoading(false);
    },
    [locale, searchesToilets, showResults, toiletFilters],
  );

  // Match the behavior of map apps: wait briefly for typing to pause, then search.
  useEffect(() => {
    clearTimeout(debounceTimer.current);
    const trimmed = query.trim();
    if (!trimmed || disabled) return;
    if (skipNextSearch.current) {
      skipNextSearch.current = false;
      return;
    }

    debounceTimer.current = setTimeout(() => {
      debounceTimer.current = undefined;
      void search(trimmed);
    }, 300);
    return () => clearTimeout(debounceTimer.current);
  }, [disabled, query, search]);

  function submitSearch(event: FormEvent) {
    event.preventDefault();
    clearTimeout(debounceTimer.current);
    const trimmed = query.trim();
    if (trimmed && !disabled) void search(trimmed);
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (!results.length) {
      if (event.key === 'Escape') closeResults();
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      showResults();
      setActiveIndex((index) => (index + 1) % results.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      showResults();
      setActiveIndex((index) => (index <= 0 ? results.length - 1 : index - 1));
    } else if (event.key === 'Enter' && activeIndex >= 0) {
      event.preventDefault();
      select(results[activeIndex]);
    } else if (event.key === 'Escape') {
      closeResults();
      setActiveIndex(-1);
    }
  }

  // Filters temporarily hide the panel but retain results so refocusing the input restores it.
  const hasPanel = open && !resultsForcedClosed;
  // Reconcile the parent with the rendered panel after external filter changes.
  useEffect(() => {
    onResultsOpenChange?.(hasPanel);
  }, [hasPanel, onResultsOpenChange]);

  // Reserve desktop scrollbar space only after the panel actually overflows. This keeps short
  // result lists symmetrical while preventing hovered rows from sitting under a live scrollbar.
  useLayoutEffect(() => {
    const panel = resultsPanelRef.current;
    if (!panel) {
      setResultsNeedScrollbar(false);
      return;
    }

    const updateScrollbarNeed = () => {
      setResultsNeedScrollbar(panel.scrollHeight > panel.clientHeight);
    };
    updateScrollbarNeed();

    const observer = new ResizeObserver(updateScrollbarNeed);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [failed, hasPanel, loading, results.length, resultsPortal]);

  const resultPanelClass = resultsClassName || 'max-h-[min(29rem,calc(100dvh-10rem))]';
  const resultsPanel = hasPanel ? (
    <div
      ref={resultsPanelRef}
      className={`clean-scrollbar ${resultsNeedScrollbar ? 'clean-scrollbar--overflowing' : ''} shadow-float bg-surface pointer-events-auto mt-2 overflow-y-auto rounded-2xl p-1.5 ${resultPanelClass}`}
    >
      {loading ? (
        <p role="status" className="text-ink-soft px-3 py-2.5 text-sm">
          {t('search.loading')}
        </p>
      ) : failed ? (
        <p role="alert" className="text-danger px-3 py-2.5 text-sm">
          {t('search.error')}
        </p>
      ) : results.length ? (
        <ul id={listId} role="listbox" aria-label={t('search.results')}>
          {results.map((result, index) => (
            <li key={result.kind === 'toilet' ? `toilet-${result.toilet.id}` : result.place.id}>
              <button
                id={`${listId}-${index}`}
                type="button"
                role="option"
                aria-selected={activeIndex === index}
                onClick={() => select(result)}
                onMouseMove={() => setActiveIndex(index)}
                className={`flex w-full items-start gap-2 rounded-xl px-2.5 py-2 text-left transition-colors ${
                  activeIndex === index ? 'bg-foam' : 'hover:bg-mist'
                }`}
              >
                <PinIcon className="text-water mt-0.5 shrink-0" />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{result.label}</span>
                  <span className="text-ink-soft block truncate text-xs">{result.address}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status" className="text-ink-soft px-3 py-2.5 text-sm">
          {t(onSelectToilet ? 'search.toiletEmpty' : 'search.empty')}
        </p>
      )}
    </div>
  ) : null;

  return (
    <div className={className}>
      <form
        role="search"
        onSubmit={submitSearch}
        className="shadow-float bg-surface pointer-events-auto flex h-11 items-center rounded-full px-3"
      >
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          value={query}
          onChange={(event) => {
            requestId.current += 1;
            setQuery(event.target.value);
            setResults([]);
            closeResults();
            setLoading(false);
            setFailed(false);
            setActiveIndex(-1);
          }}
          onFocus={() => {
            setFocused(true);
            if (results.length > 0) showResults();
          }}
          onBlur={() => setFocused(false)}
          onKeyDown={handleKeyDown}
          placeholder={
            focused ? '' : t(onSelectToilet ? 'search.toiletPlaceholder' : 'search.placeholder')
          }
          aria-label={t(onSelectToilet ? 'search.toiletLabel' : 'search.label')}
          aria-autocomplete="list"
          aria-controls={hasPanel ? listId : undefined}
          aria-expanded={hasPanel}
          aria-activedescendant={activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
          autoComplete="off"
          maxLength={onSelectToilet ? 100 : undefined}
          disabled={disabled}
          className="place-search-input placeholder:text-ink-soft min-w-0 flex-1 appearance-none border-0 bg-transparent px-2 text-[15px] outline-none disabled:cursor-not-allowed"
        />
        <kbd
          aria-hidden="true"
          className="border-water/50 text-water/50 ml-1 hidden h-5 w-5 shrink-0 items-center justify-center rounded border text-xs font-semibold sm:flex"
        >
          /
        </kbd>
        <button
          type="submit"
          disabled={!query.trim() || disabled || loading}
          className="text-water hover:bg-foam flex h-8 w-8 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50"
          aria-label={t('search.submit')}
        >
          <SearchIcon />
        </button>
      </form>

      {resultsPanel && (resultsPortal ? createPortal(resultsPanel, resultsPortal) : resultsPanel)}
    </div>
  );
}
