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
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  BackIcon,
  ChevronDownIcon,
  CloseIcon,
  PinIcon,
  RestroomIcon,
  SearchIcon,
} from '@/components/icons';
import { formatDistance, toiletName } from '@/features/toilets/format';
import type { ToiletPin } from '@/features/toilets/types';
import { useI18n } from '@/i18n/I18nProvider';
import { DistanceSort } from './DistanceSort';
import {
  SEARCH_PAGE_SIZE,
  SEARCH_DEBOUNCE_MS,
  getPickerTransitDestination,
  hasPlaceOutsideSeoul,
  isWithinSeoulBounds,
  searchSeoulPlaces,
  validCoordinate,
  type PlaceSearchResult,
  type ServiceResults,
} from './search';
import type { useMapSearch } from './useMapSearch';

type SearchResult =
  | {
      kind: 'place';
      place: PlaceSearchResult;
      label: string;
      address: string;
      distanceM?: number | null;
    }
  | { kind: 'toilet'; toilet: ToiletPin; label: string; address: string; distanceM: number | null };

const resultId = (result: SearchResult) =>
  result.kind === 'toilet' ? `toilet-${result.toilet.id}` : result.place.id;

type ResultCategory = 'toilets' | 'places';
type ResultView = 'combined' | ResultCategory;
const previewLimit = 3;
const resultsNavButtonClass =
  'group text-water flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-sm font-semibold';
const resultsNavLabelClass =
  'group-hover:bg-foam group-active:bg-foam flex items-center gap-0.5 rounded-lg py-1 transition-colors motion-reduce:transition-none';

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

function SearchResultRows({
  rows,
  id,
  label,
  joined,
  fromUser,
  optionPrefix,
  activeId,
  onSelect,
  onHighlight,
}: {
  rows: SearchResult[];
  id: string;
  label: string;
  joined: boolean;
  fromUser: boolean;
  optionPrefix: string;
  activeId: string | null;
  onSelect: (result: SearchResult) => void;
  onHighlight: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  return (
    <ul
      id={id}
      role="listbox"
      aria-label={label}
      className={joined ? 'divide-line divide-y' : undefined}
    >
      {rows.map((result) => {
        const active = resultId(result) === activeId;
        return (
          <li key={resultId(result)} role="presentation">
            <button
              id={`${optionPrefix}-${resultId(result)}`}
              type="button"
              role="option"
              aria-selected={active}
              onClick={() => onSelect(result)}
              onMouseMove={() => onHighlight(resultId(result))}
              className={`flex w-full text-left transition-colors ${
                joined
                  ? 'min-h-11 items-center gap-2.5 px-3 py-2.5'
                  : 'items-start gap-2 rounded-xl px-2.5 py-2'
              } ${active ? 'bg-foam' : 'hover:bg-mist'}`}
            >
              {!joined && <PinIcon className="text-water mt-0.5 shrink-0" />}
              <span className={joined ? 'min-w-0 flex-1' : 'min-w-0'}>
                <span
                  className={`block text-sm font-medium ${joined ? 'wrap-anywhere' : 'truncate'}`}
                >
                  {result.label}
                </span>
                <span
                  className={`text-ink-soft block text-xs ${joined ? 'mt-0.5 wrap-anywhere sm:text-sm' : 'truncate'}`}
                >
                  {joined && !result.address ? t('search.addressUnavailable') : result.address}
                </span>
              </span>
              {result.distanceM != null && (
                <span className="shrink-0 text-right">
                  <span className="block text-sm font-medium tabular-nums">
                    {formatDistance(result.distanceM, locale)}
                  </span>
                  <span className="text-ink-soft mt-0.5 block text-xs sm:text-sm">
                    {t(fromUser ? 'search.fromYou' : 'search.fromPlace')}
                  </span>
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// The main map controls its search session so list and marker selections share the same state.
export function PlaceSearch({
  onSelect,
  onSelectToilet,
  mapSearch,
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
  mapSearch?: ReturnType<typeof useMapSearch>;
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
  const combinedScrollTop = useRef(0);
  const [view, setView] = useState<ResultView>('combined');
  const [pickerQuery, setQuery] = useState('');
  const [pickerResults, setResults] = useState<SearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const [pickerLoading, setLoading] = useState(false);
  const [pickerFailed, setFailed] = useState(false);
  const [outsideSeoul, setOutsideSeoul] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [resultsNeedScrollbar, setResultsNeedScrollbar] = useState(false);
  const query = mapSearch?.query ?? pickerQuery;
  const place = mapSearch?.place;
  const loading = mapSearch ? mapSearch.nearbyLoading : pickerLoading;
  const failed = mapSearch ? mapSearch.nearbyFailed : pickerFailed;
  const toiletResults =
    (place ? mapSearch?.toilets : mapSearch?.toiletMatches)?.map(
      ({ toilet, address, distanceM }): SearchResult => ({
        kind: 'toilet',
        toilet,
        label: toiletName(toilet, locale),
        address: address || toilet.buildingName || '',
        distanceM,
      }),
    ) ?? [];
  const placeResults =
    mapSearch?.places.map(({ place, distanceM }): SearchResult => ({
      kind: 'place',
      place,
      label: place.label,
      address: place.address,
      distanceM,
    })) ?? [];
  const categories = {
    toilets: {
      title: t('search.toiletsHeading'),
      allTitle: t('search.allToilets'),
      icon: RestroomIcon,
      results: toiletResults,
      loading: mapSearch?.toiletsLoading,
      failed: mapSearch?.toiletsFailed,
      limited: mapSearch?.toiletsLimited,
      empty: t('search.toiletKeywordEmpty'),
    },
    places: {
      title: t('search.placesHeading'),
      allTitle: t('search.allPlaces'),
      icon: PinIcon,
      results: placeResults,
      loading: mapSearch?.placesLoading,
      failed: mapSearch?.placesFailed,
      limited: mapSearch?.placesLimited,
      empty: t('search.placesEmpty'),
    },
  };
  const isKeywordSearch = mapSearch?.stage === 'results';
  const combined = isKeywordSearch && view === 'combined';
  const dedicated = isKeywordSearch && view !== 'combined' ? view : null;
  const visibleCategories: ResultCategory[] = combined
    ? ['toilets', 'places']
    : dedicated
      ? [dedicated]
      : [];
  const categoryRows = visibleCategories.map((category) => ({
    category,
    results: combined
      ? categories[category].results.slice(0, previewLimit)
      : categories[category].results,
  }));
  const results = isKeywordSearch
    ? categoryRows.flatMap((section) => section.results)
    : place
      ? toiletResults
      : pickerResults;
  const activeIndex = results.findIndex((result) => resultId(result) === activeId);
  const optionId = (result: SearchResult) => `${listId}-${resultId(result)}`;
  const controlledLists = isKeywordSearch
    ? categoryRows
        .filter((section) => section.results.length)
        .map(({ category }) => `${listId}-${category}`)
        .join(' ')
    : results.length && !loading && !failed
      ? listId
      : '';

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
    setActiveId(null);
  }, [onResultsOpenChange]);
  const showResults = useCallback(() => {
    // Update related UI in the same React batch as the panel, preventing a one-frame
    // toast offset before the search results are painted.
    onResultsOpenRequest?.();
    onResultsOpenChange?.(true);
    setOpen(true);
  }, [onResultsOpenChange, onResultsOpenRequest]);
  const select = (result: SearchResult) => {
    if (mapSearch) {
      if (result.kind === 'place') {
        setActiveId(null);
        mapSearch.selectPlace(result.place);
      } else {
        inputRef.current?.blur();
        closeResults();
        onSelectToilet?.(result.toilet);
      }
      return;
    }

    if (result.kind !== 'place') return;
    searchController.current?.abort();
    resultSelected.current = true;
    setQuery(result.label);
    closeResults();
    setResults([]);
    onSelect?.(result.place);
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
      setActiveId(null);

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
    [showResults],
  );

  // Match the behavior of map apps: wait briefly for typing to pause, then search.
  useEffect(() => {
    clearTimeout(debounceTimer.current);
    const trimmed = pickerQuery.trim();
    if (!trimmed || disabled || resultSelected.current) return;

    debounceTimer.current = setTimeout(() => {
      debounceTimer.current = undefined;
      void search(trimmed);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(debounceTimer.current);
      searchController.current?.abort();
    };
  }, [disabled, pickerQuery, search]);

  function submitSearch(event: FormEvent) {
    event.preventDefault();
    if (mapSearch) {
      if (mapSearch.stage === 'idle' || disabled) return;
      if (mapSearch.debouncing) mapSearch.search(query, true);
      else if (isKeywordSearch) mapSearch.retryFailed();
      showResults();
      return;
    }
    clearTimeout(debounceTimer.current);
    const trimmed = query.trim();
    if (trimmed && !disabled) {
      resultSelected.current = false;
      resultsDismissed.current = false;
      void search(trimmed);
    }
  }

  function handleEscape(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      // Keep a pending search from reopening the panel after the user dismisses it.
      resultsDismissed.current = true;
      closeResults();
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      onEscape?.();
    }
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || loading || !results.length) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      showResults();
      scrollActiveResult.current = Boolean(mapSearch);
      setActiveId(resultId(results[(activeIndex + 1) % results.length]));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      showResults();
      scrollActiveResult.current = Boolean(mapSearch);
      setActiveId(resultId(results[activeIndex <= 0 ? results.length - 1 : activeIndex - 1]));
    } else if (event.key === 'Enter' && activeIndex >= 0 && hasPanel && results[activeIndex]) {
      event.preventDefault();
      select(results[activeIndex]);
    }
  }

  function keepSearchFocus(event: ReactPointerEvent<HTMLButtonElement>) {
    // Mouse down would move focus to the button before its click returns focus to the input.
    if (
      event.pointerType === 'mouse' &&
      event.button === 0 &&
      document.activeElement === inputRef.current
    ) {
      event.preventDefault();
    }
  }

  function changeView(next: ResultView, keyboard: boolean) {
    if (view === 'combined' && resultsPanelRef.current) {
      combinedScrollTop.current = resultsPanelRef.current.scrollTop;
    }
    setActiveId(null);
    setView(next);
    if (keyboard || window.matchMedia('(pointer: fine)').matches) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }

  function resetView() {
    setView('combined');
    combinedScrollTop.current = 0;
    if (resultsPanelRef.current) resultsPanelRef.current.scrollTop = 0;
    setActiveId(null);
  }

  // Filters temporarily hide the panel but retain results so refocusing the input restores it.
  const hasPanel = (mapSearch ? mapSearch.stage !== 'idle' : open) && !resultsForcedClosed;
  const joined = hasPanel && Boolean(mapSearch);
  const showKeyboardHelp = joined && results.length > 0;

  useLayoutEffect(() => {
    if (place && window.matchMedia('(any-pointer: coarse)').matches) inputRef.current?.blur();
  }, [place]);

  // Reconcile the parent with the rendered panel after external filter changes.
  useEffect(() => {
    onResultsOpenChange?.(hasPanel);
  }, [hasPanel, onResultsOpenChange]);

  useLayoutEffect(() => {
    if (!hasPanel || !scrollActiveResult.current) return;
    scrollActiveResult.current = false;
    const panel = resultsPanelRef.current;
    const row = document.getElementById(`${listId}-${activeId}`);
    if (!panel || !row) return;
    const viewport = panel.getBoundingClientRect();
    const item = row.getBoundingClientRect();
    if (item.top < viewport.top) panel.scrollTop += item.top - viewport.top;
    else if (item.bottom > viewport.bottom) panel.scrollTop += item.bottom - viewport.bottom;
  }, [activeId, activeIndex, hasPanel, listId]);

  useLayoutEffect(() => {
    if (joined && resultsPanelRef.current) {
      resultsPanelRef.current.scrollTop = combined ? combinedScrollTop.current : 0;
    }
  }, [combined, dedicated, joined, place]);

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
  }, [failed, hasPanel, loading, results.length, resultsPortal, combined, dedicated]);

  function renderCategoryHeader(category: ResultCategory, all: boolean) {
    const {
      title,
      allTitle,
      icon: Icon,
      results: matches,
      loading,
      failed,
      limited,
    } = categories[category];
    const count = matches.length;
    const countLabel = limited
      ? t(count === 1 ? 'search.oneResultShown' : 'search.resultsShown', { count })
      : t(count === 1 ? 'search.oneResult' : 'search.resultCount', { count });
    return (
      <header
        className={`min-h-11 shrink-0 items-center px-3 ${
          all
            ? 'grid grid-cols-[minmax(3.5rem,1fr)_minmax(0,2fr)_minmax(3.5rem,1fr)] gap-1.5'
            : 'flex gap-2'
        }`}
      >
        {all && (
          <button
            type="button"
            onPointerDown={keepSearchFocus}
            onClick={(event) => changeView('combined', event.detail === 0)}
            className={`${resultsNavButtonClass} -ms-1 justify-self-start`}
          >
            <span className={`${resultsNavLabelClass} ps-1 pe-2`}>
              <BackIcon width={16} height={16} />
              {t('search.back')}
            </span>
          </button>
        )}
        <div
          className={
            all ? 'contents' : 'flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 py-1.5'
          }
        >
          <h2
            className={`text-ink flex min-w-0 items-center gap-1.5 text-sm font-semibold ${all ? 'justify-self-center py-1 text-center' : ''}`}
          >
            <Icon
              className="text-water shrink-0"
              width={category === 'toilets' ? 21 : 18}
              height={18}
            />
            <span className="min-w-0 wrap-anywhere">{all ? allTitle : title}</span>
          </h2>
          {!loading && !failed && (
            <span
              role="status"
              className={`bg-mist text-ink-soft rounded-lg px-2 py-0.5 text-xs font-medium tabular-nums ${all ? 'max-w-full justify-self-end text-center wrap-anywhere' : ''}`}
            >
              {countLabel}
            </span>
          )}
        </div>
        {!all && count > previewLimit && (
          <button
            type="button"
            aria-label={t('search.viewAllCategory', { category: title })}
            onPointerDown={keepSearchFocus}
            onClick={(event) => changeView(category, event.detail === 0)}
            className={resultsNavButtonClass}
          >
            <span className={`${resultsNavLabelClass} ps-2 pe-1`}>
              {t('search.viewAll')}
              <ChevronDownIcon width={16} height={16} className="-rotate-90" />
            </span>
          </button>
        )}
      </header>
    );
  }

  function renderStatus(loading: boolean | undefined, failed: boolean | undefined, empty: string) {
    return (
      <p
        role={failed ? 'alert' : 'status'}
        className={`${failed ? 'text-danger' : 'text-ink-soft'} min-h-11 px-3 py-2.5 text-sm`}
      >
        {loading ? t('search.loading') : failed ? t('search.error') : empty}
      </p>
    );
  }

  const rowProps = {
    joined,
    fromUser: !place || mapSearch?.origin === 'user',
    optionPrefix: listId,
    activeId,
    onSelect: select,
    onHighlight: setActiveId,
  };
  const resultPanelClass =
    resultsClassName ||
    (isKeywordSearch
      ? 'max-h-[min(34rem,max(0px,calc(var(--map-visible-height,100dvh)-9rem-env(safe-area-inset-top))))] map-short:max-h-[min(34rem,max(0px,calc(var(--map-visible-height,100dvh)-4rem-env(safe-area-inset-top))))]'
      : joined
        ? 'max-h-[min(29rem,max(6.5rem,calc((var(--map-visible-height,100dvh)-8rem)*0.52)))]'
        : 'max-h-[min(29rem,calc(100dvh-10rem))]');
  const resultsPanel = hasPanel ? (
    <div
      className={`pointer-events-auto flex flex-col ${joined ? '' : 'shadow-float bg-surface mt-2 overflow-hidden rounded-2xl'} ${resultPanelClass}`}
    >
      {joined && <div aria-hidden="true" className="bg-line mx-3 h-px shrink-0 rounded-full" />}
      {mapSearch && place && (
        <header className="map-short:py-1 shrink-0 px-3 pt-2 pb-3">
          <h2 className="text-ink flex items-center gap-1.5 text-sm font-semibold">
            <button
              type="button"
              aria-label={t('search.backToPlaces')}
              title={t('search.backToPlaces')}
              onPointerDown={keepSearchFocus}
              onClick={() => {
                mapSearch.back();
                setActiveId(null);
                if (!window.matchMedia('(any-pointer: coarse)').matches) {
                  inputRef.current?.focus({ preventScroll: true });
                }
              }}
              className="text-water hover:bg-mist -ms-1 flex size-11 shrink-0 items-center justify-center rounded-full"
            >
              <ChevronDownIcon width={18} height={18} className="rotate-90" />
            </button>
            <span className="line-clamp-2 wrap-anywhere" title={place.label}>
              {t('search.nearbyHeading', { query: place.label })}
            </span>
          </h2>
          {!loading && !failed && results.length > 0 && (
            <div className="text-ink-soft relative flex items-center gap-2 text-xs sm:text-sm">
              <p role="status" className="flex-1">
                {results.length === 1
                  ? t('search.oneToiletFound')
                  : t('search.toiletsFound', { count: results.length })}
              </p>
              <DistanceSort
                origin={mapSearch.origin}
                canSortByUser={mapSearch.canSortByUser}
                onSelect={(origin) => {
                  setActiveId(null);
                  mapSearch.setSort(origin);
                }}
              />
            </div>
          )}
        </header>
      )}
      {dedicated && renderCategoryHeader(dedicated, true)}
      <div
        ref={resultsPanelRef}
        className={`clean-scrollbar min-h-0 overflow-x-hidden overflow-y-auto ${resultsNeedScrollbar ? 'clean-scrollbar--overflowing' : ''} ${joined ? 'touch-pan-y overscroll-contain rounded-b-2xl' : 'p-1.5'} ${showKeyboardHelp ? 'map-desktop:rounded-b-none' : ''}`}
      >
        {isKeywordSearch ? (
          categoryRows.map(({ category, results }, index) => {
            const { title, loading, failed, empty } = categories[category];
            return (
              <section key={category} aria-label={title}>
                {index > 0 && (
                  <div aria-hidden="true" className="bg-line mx-2 my-1 h-0.5 rounded-full" />
                )}
                {combined && renderCategoryHeader(category, false)}
                {results.length ? (
                  <SearchResultRows
                    {...rowProps}
                    rows={results}
                    id={`${listId}-${category}`}
                    label={title}
                  />
                ) : (
                  renderStatus(loading, failed, empty)
                )}
              </section>
            );
          })
        ) : !loading && !failed && results.length ? (
          <SearchResultRows {...rowProps} rows={results} id={listId} label={t('search.results')} />
        ) : (
          renderStatus(
            loading,
            failed,
            t(place ? 'search.toiletEmpty' : outsideSeoul ? 'search.outsideSeoul' : 'search.empty'),
          )
        )}
      </div>
      {showKeyboardHelp && (
        <p className="map-desktop:block border-line text-ink-soft hidden shrink-0 border-t px-3 py-2 text-center text-sm">
          {t('search.keyboardHelp')}
        </p>
      )}
    </div>
  ) : null;

  return (
    <div
      className={joined ? `${className} shadow-float bg-surface rounded-2xl` : className}
      onKeyDown={handleEscape}
    >
      <form
        role="search"
        onSubmit={submitSearch}
        className={`map-desktop:h-12 pointer-events-auto flex h-11 items-center ps-3 ${
          mapSearch ? 'pe-1.5' : 'pe-2'
        } ${joined ? '' : 'shadow-float bg-surface rounded-2xl'} ${
          focused && !hasPanel ? 'outline-water outline-2 -outline-offset-2' : ''
        }`}
      >
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          value={query}
          onChange={(event) => {
            if (mapSearch) {
              const value = event.target.value;
              resetView();
              mapSearch.search(value);
              if (value.trim()) showResults();
              else closeResults();
              return;
            }
            searchController.current?.abort();
            resultSelected.current = false;
            resultsDismissed.current = false;
            setQuery(event.target.value);
            setResults([]);
            closeResults();
            setLoading(false);
            setFailed(false);
            setActiveId(null);
          }}
          onFocus={() => {
            resultsDismissed.current = false;
            setFocused(true);
            if (mapSearch ? mapSearch.stage !== 'idle' : loading || results.length > 0)
              showResults();
          }}
          onBlur={() => setFocused(false)}
          onKeyDown={handleKeyDown}
          placeholder={focused ? '' : t(mapSearch ? 'search.mapLabel' : 'search.placeholder')}
          aria-label={t(mapSearch ? 'search.mapLabel' : 'search.label')}
          aria-autocomplete="list"
          aria-controls={hasPanel && controlledLists ? controlledLists : undefined}
          aria-expanded={hasPanel}
          aria-activedescendant={
            hasPanel && results[activeIndex] ? optionId(results[activeIndex]) : undefined
          }
          autoComplete="off"
          maxLength={mapSearch ? 100 : undefined}
          disabled={disabled}
          className="place-search-input placeholder:text-ink-soft min-w-0 flex-1 appearance-none border-0 bg-transparent px-2 text-[15px] outline-none disabled:cursor-not-allowed any-pointer-coarse:text-base"
        />
        {mapSearch && query && (
          <button
            type="button"
            aria-label={t('search.clear')}
            onClick={() => {
              resetView();
              mapSearch.search('');
              closeResults();
            }}
            className="text-ink-soft hover:bg-foam flex size-11 shrink-0 items-center justify-center rounded-full"
          >
            <CloseIcon width={18} height={18} />
          </button>
        )}
        <kbd
          aria-hidden="true"
          className={`hidden shrink-0 items-center justify-center rounded-md border text-[13px] font-semibold ${
            mapSearch
              ? 'map-desktop:flex size-7'
              : 'map-desktop:size-8 map-desktop:px-1 ml-1 h-6 min-w-6 px-1.5 sm:flex'
          } ${focused ? 'border-water text-water' : 'border-water/50 text-water/50'}`}
        >
          {focused ? 'Esc' : '/'}
        </kbd>
        <button
          type="submit"
          disabled={!query.trim() || disabled || loading}
          className={`text-water hover:bg-foam flex shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50 ${mapSearch ? 'size-11' : 'size-8'}`}
          aria-label={t('search.submit')}
        >
          <SearchIcon width={24} height={24} />
        </button>
      </form>

      {resultsPanel && (resultsPortal ? createPortal(resultsPanel, resultsPortal) : resultsPanel)}
    </div>
  );
}
