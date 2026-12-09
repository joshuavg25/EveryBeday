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
import { formatDistance, toiletName } from '@/features/toilets/format';
import type { ToiletPin } from '@/features/toilets/types';
import { useI18n } from '@/i18n/I18nProvider';
import { DistanceSort } from './DistanceSort';
import {
  SEARCH_PAGE_SIZE,
  getPickerTransitDestination,
  hasPlaceOutsideSeoul,
  isWithinSeoulBounds,
  searchMapToilets,
  searchSeoulPlaces,
  validCoordinate,
  type PlaceSearchResult,
  type ServiceResults,
  type ToiletSearchSummary,
} from './search';

type SearchResult =
  | { kind: 'place'; place: PlaceSearchResult; label: string; address: string }
  | { kind: 'toilet'; toilet: ToiletPin; label: string; address: string; distanceM: number | null };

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

// The main map shows catalog toilets. The location picker shows places and addresses.
export function PlaceSearch({
  onSelect,
  onSelectToilet,
  toiletFilters = '',
  userLocation = null,
  onRequestSortLocation,
  disabled = false,
  className = '',
  resultsClassName = '',
  resultsPortal,
  onEscape,
  onResultsOpenChange,
  onResultsOpenRequest,
  resultsForcedClosed = false,
}: {
  onSelect?: (result: PlaceSearchResult) => void;
  onSelectToilet?: (toilet: ToiletPin) => void;
  toiletFilters?: string;
  userLocation?: { lat: number; lng: number } | null;
  onRequestSortLocation?: () => Promise<{ lat: number; lng: number } | null>;
  disabled?: boolean;
  className?: string;
  resultsClassName?: string;
  resultsPortal?: Element | null;
  onEscape?: () => void;
  onResultsOpenChange?: (open: boolean) => void;
  onResultsOpenRequest?: () => void;
  resultsForcedClosed?: boolean;
}) {
  const { t, locale } = useI18n();
  const listId = useId();
  const searchController = useRef<AbortController>(null);
  const debounceTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const resultSelected = useRef(false);
  const resultsDismissed = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsPanelRef = useRef<HTMLDivElement>(null);
  const scrollActiveResult = useRef(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [toiletSearch, setToiletSearch] = useState<ToiletSearchSummary | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [outsideSeoul, setOutsideSeoul] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [focused, setFocused] = useState(false);
  const [resultsNeedScrollbar, setResultsNeedScrollbar] = useState(false);
  const [preferPlace, setPreferPlace] = useState(false);
  const [requestingSortLocation, setRequestingSortLocation] = useState(false);
  const [sortLocationUnavailable, setSortLocationUnavailable] = useState(false);

  useEffect(() => () => searchController.current?.abort(), []);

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
    searchController.current?.abort();
    resultSelected.current = true;
    setQuery(result.kind === 'toilet' ? '' : result.label);
    closeResults();
    setResults([]);
    setActiveIndex(-1);
    if (result.kind === 'toilet') onSelectToilet?.(result.toilet);
    else onSelect?.(result.place);
  };

  const search = useCallback(
    async (trimmed: string) => {
      searchController.current?.abort();
      const controller = new AbortController();
      searchController.current = controller;
      const { signal } = controller;
      setLoading(true);
      setFailed(false);
      setOutsideSeoul(false);
      if (!resultsDismissed.current) showResults();
      setActiveIndex(-1);

      if (searchesToilets) {
        try {
          const {
            results: toilets,
            nearby,
            distanceFrom,
            canSortByPlace,
          } = await searchMapToilets(trimmed, toiletFilters, userLocation, signal, preferPlace);
          if (signal.aborted) return;
          setToiletSearch({ nearby, distanceFrom, canSortByPlace });
          setResults(
            toilets.map(({ toilet, address, distanceM }) => ({
              kind: 'toilet',
              toilet,
              label: toiletName(toilet, locale),
              address: address || toilet.buildingName || '',
              distanceM: distanceM ?? null,
            })),
          );
        } catch {
          if (!signal.aborted) setFailed(true);
        } finally {
          if (!signal.aborted) setLoading(false);
        }
        return;
      }

      const destination = getPickerTransitDestination(trimmed);
      const [places, addresses] = await Promise.all([
        searchSeoulPlaces(trimmed, destination, signal),
        destination ? { available: false, results: [] } : searchAddresses(trimmed),
      ]);
      if (signal.aborted) return;

      // Address search has no rect option. Reuse those matches to detect out-of-area addresses.
      const matches = [...places.results, ...addresses.results];
      const nextResults = uniqueResults(matches.filter(isWithinSeoulBounds));
      const onlyOutsideSeoul =
        nextResults.length === 0 &&
        (matches.length > 0 ||
          (places.available && (await hasPlaceOutsideSeoul(trimmed, destination, signal))));
      if (signal.aborted) return;

      setOutsideSeoul(onlyOutsideSeoul);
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
    [
      locale,
      searchesToilets,
      setActiveIndex,
      setFailed,
      setLoading,
      setResults,
      setToiletSearch,
      showResults,
      preferPlace,
      toiletFilters,
      userLocation,
    ],
  );

  // Match the behavior of map apps: wait briefly for typing to pause, then search.
  useEffect(() => {
    clearTimeout(debounceTimer.current);
    const trimmed = query.trim();
    if (!trimmed || disabled || resultSelected.current) return;

    debounceTimer.current = setTimeout(() => {
      debounceTimer.current = undefined;
      void search(trimmed);
    }, 300);
    return () => {
      clearTimeout(debounceTimer.current);
      searchController.current?.abort();
    };
  }, [disabled, query, search]);

  function submitSearch(event: FormEvent) {
    event.preventDefault();
    clearTimeout(debounceTimer.current);
    const trimmed = query.trim();
    if (trimmed && !disabled) {
      resultSelected.current = false;
      resultsDismissed.current = false;
      void search(trimmed);
    }
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      // Keep a pending search from reopening the panel after the user dismisses it.
      resultsDismissed.current = true;
      closeResults();
      setActiveIndex(-1);
      event.currentTarget.blur();
      onEscape?.();
      return;
    }

    if (loading || !results.length) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      showResults();
      scrollActiveResult.current = searchesToilets;
      setActiveIndex((index) => (index + 1) % results.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      showResults();
      scrollActiveResult.current = searchesToilets;
      setActiveIndex((index) => (index <= 0 ? results.length - 1 : index - 1));
    } else if (event.key === 'Enter' && activeIndex >= 0) {
      event.preventDefault();
      select(results[activeIndex]);
    }
  }

  // Filters temporarily hide the panel but retain results so refocusing the input restores it.
  const hasPanel = open && !resultsForcedClosed;
  const joined = hasPanel && searchesToilets;
  const summary = joined && !failed ? toiletSearch : null;
  const canSortByUser = Boolean(userLocation || onRequestSortLocation);
  const sortBusy = loading || requestingSortLocation;
  const showKeyboardHelp = summary && results.length > 0;

  async function changeSort(origin: NonNullable<ToiletSearchSummary['distanceFrom']>) {
    setSortLocationUnavailable(false);
    if (origin === 'place') {
      setPreferPlace(true);
      return;
    }
    if (userLocation) {
      setPreferPlace(false);
      return;
    }
    if (!onRequestSortLocation) return;

    setRequestingSortLocation(true);
    try {
      const position = await onRequestSortLocation();
      if (position) setPreferPlace(false);
      else setSortLocationUnavailable(true);
    } catch {
      setSortLocationUnavailable(true);
    } finally {
      setRequestingSortLocation(false);
    }
  }

  // Reconcile the parent with the rendered panel after external filter changes.
  useEffect(() => {
    onResultsOpenChange?.(hasPanel);
  }, [hasPanel, onResultsOpenChange]);

  useLayoutEffect(() => {
    if (!hasPanel || !scrollActiveResult.current) return;
    scrollActiveResult.current = false;
    document.getElementById(`${listId}-${activeIndex}`)?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, hasPanel, listId]);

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

  const resultPanelClass =
    resultsClassName ||
    (joined
      ? 'map-desktop:max-h-[min(29rem,calc(100dvh-13rem))] max-h-[min(29rem,calc(100dvh-10rem))]'
      : 'max-h-[min(29rem,calc(100dvh-10rem))]');
  const resultsPanel = hasPanel ? (
    <div
      className={`pointer-events-auto flex flex-col ${joined ? '' : 'shadow-float bg-surface mt-2 overflow-hidden rounded-2xl'} ${resultPanelClass}`}
    >
      {joined && <div aria-hidden="true" className="bg-line mx-3 h-px shrink-0 rounded-full" />}
      {summary && (
        <header className="shrink-0 px-3 pt-4 pb-3">
          <h2 className="text-ink flex items-start gap-1.5 text-sm font-semibold">
            <PinIcon width={16} height={16} className="text-ink-soft mt-0.5 shrink-0" />
            <span className="truncate">
              {t(summary.nearby ? 'search.nearbyHeading' : 'search.matchingHeading', {
                query: query.trim(),
              })}
            </span>
          </h2>
          <div className="text-ink-soft relative mt-3 flex items-center gap-2 text-xs sm:text-sm">
            <p role="status" className="flex-1">
              {results.length === 1
                ? t('search.oneToiletFound')
                : t('search.toiletsFound', { count: results.length })}
            </p>
            {results.length > 0 && (canSortByUser || summary.canSortByPlace) && (
              <DistanceSort
                origin={summary.distanceFrom}
                canSortByUser={canSortByUser}
                canSortByPlace={summary.canSortByPlace}
                busy={sortBusy}
                onSelect={changeSort}
              />
            )}
          </div>
          {sortLocationUnavailable && !userLocation && (
            <p role="status" className="text-ink-soft mt-2 text-xs sm:text-sm">
              {t('search.sortLocationUnavailable')}
            </p>
          )}
        </header>
      )}
      <div
        ref={resultsPanelRef}
        className={`clean-scrollbar min-h-0 overflow-y-auto ${resultsNeedScrollbar ? 'clean-scrollbar--overflowing' : ''} ${joined ? 'rounded-b-2xl' : 'p-1.5'} ${showKeyboardHelp ? 'map-desktop:rounded-b-none' : ''}`}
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
          <ul
            id={listId}
            role="listbox"
            aria-label={t('search.results')}
            className={joined ? 'divide-line divide-y' : undefined}
          >
            {results.map((result, index) => (
              <li key={result.kind === 'toilet' ? `toilet-${result.toilet.id}` : result.place.id}>
                <button
                  id={`${listId}-${index}`}
                  type="button"
                  role="option"
                  aria-selected={activeIndex === index}
                  onClick={() => select(result)}
                  onMouseMove={() => setActiveIndex(index)}
                  className={`flex w-full text-left transition-colors ${
                    joined
                      ? 'items-center gap-2.5 px-3 py-3'
                      : 'items-start gap-2 rounded-xl px-2.5 py-2'
                  } ${activeIndex === index ? 'bg-foam' : 'hover:bg-mist'}`}
                >
                  {!joined && <PinIcon className="text-water mt-0.5 shrink-0" />}
                  <span className={joined ? 'min-w-0 flex-1' : 'min-w-0'}>
                    <span className="block truncate text-sm font-medium">{result.label}</span>
                    <span
                      className={`text-ink-soft block truncate text-xs ${joined ? 'mt-1 sm:text-sm' : ''}`}
                    >
                      {joined && !result.address ? t('search.addressUnavailable') : result.address}
                    </span>
                  </span>
                  {result.kind === 'toilet' &&
                    result.distanceM !== null &&
                    summary?.distanceFrom && (
                      <span className="shrink-0 text-right">
                        <span className="block text-sm font-medium tabular-nums">
                          {formatDistance(result.distanceM, locale)}
                        </span>
                        <span className="text-ink-soft mt-1 block text-xs sm:text-sm">
                          {t(
                            summary.distanceFrom === 'user' ? 'search.fromYou' : 'search.fromPlace',
                          )}
                        </span>
                      </span>
                    )}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p role="status" className="text-ink-soft px-3 py-2.5 text-sm">
            {t(
              searchesToilets
                ? 'search.toiletEmpty'
                : outsideSeoul
                  ? 'search.outsideSeoul'
                  : 'search.empty',
            )}
          </p>
        )}
      </div>
      {showKeyboardHelp && (
        <p className="map-desktop:block border-line text-ink-soft hidden shrink-0 border-t px-3 py-2.5 text-center text-sm">
          {t('search.keyboardHelp')}
        </p>
      )}
    </div>
  ) : null;

  return (
    <div className={joined ? `${className} shadow-float bg-surface rounded-2xl` : className}>
      <form
        role="search"
        onSubmit={submitSearch}
        className={`map-desktop:h-12 pointer-events-auto flex h-11 items-center ps-3 pe-2 ${
          joined ? '' : 'shadow-float bg-surface rounded-2xl'
        } ${focused && !hasPanel ? 'outline-water outline-2 -outline-offset-2' : ''}`}
      >
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          value={query}
          onChange={(event) => {
            searchController.current?.abort();
            resultSelected.current = false;
            resultsDismissed.current = false;
            setQuery(event.target.value);
            setResults([]);
            setToiletSearch(null);
            setSortLocationUnavailable(false);
            closeResults();
            setLoading(false);
            setFailed(false);
            setActiveIndex(-1);
          }}
          onFocus={() => {
            resultsDismissed.current = false;
            setFocused(true);
            if (loading || results.length > 0) showResults();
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
          className="place-search-input placeholder:text-ink-soft min-w-0 flex-1 appearance-none border-0 bg-transparent px-2 text-[15px] outline-none disabled:cursor-not-allowed any-pointer-coarse:text-base"
        />
        <kbd
          aria-hidden="true"
          className={`map-desktop:size-8 map-desktop:px-1 ml-1 hidden h-6 min-w-6 shrink-0 items-center justify-center rounded-md border px-1.5 text-[13px] font-semibold sm:flex ${
            focused ? 'border-water text-water' : 'border-water/50 text-water/50'
          }`}
        >
          {focused ? 'Esc' : '/'}
        </kbd>
        <button
          type="submit"
          disabled={!query.trim() || disabled || loading}
          className="text-water hover:bg-foam flex size-8 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50"
          aria-label={t('search.submit')}
        >
          <SearchIcon width={24} height={24} />
        </button>
      </form>

      {resultsPanel && (resultsPortal ? createPortal(resultsPanel, resultsPortal) : resultsPanel)}
    </div>
  );
}
