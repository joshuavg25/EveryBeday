'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import Link from 'next/link';
import { CustomOverlayMap, Map, MapMarker, MarkerClusterer } from 'react-kakao-maps-sdk';
import { DropletIcon, FilterIcon, LocateIcon, PlusIcon } from '@/components/icons';
import { Chip } from '@/components/ui';
import { api, errorMessage } from '@/features/api/client';
import { AccountMenu } from '@/features/auth/AccountMenu';
import type { ToiletPin } from '@/features/toilets/types';
import { useI18n } from '@/i18n/I18nProvider';
import { getPosition, PIN, PLACE_PIN, SEOUL_CITY_HALL, useKakao } from './kakao';
import { PlaceSearch } from './PlaceSearch';
import type { PlaceSearchResult } from './search';
import { ToiletSheet } from './ToiletSheet';
import { useMapSearch } from './useMapSearch';
import { useSearchCamera } from './useSearchCamera';
import {
  filterQuery,
  hasActiveFilters,
  NO_FILTERS,
  useToilets,
  type MapFilters,
} from './useToilets';
import { toiletName } from '@/features/toilets/format';

type LatLng = { lat: number; lng: number };

// Match the map-desktop variant in app/globals.css, including on wide touch screens.
const desktopQuery = '(min-width: 40rem) and (min-height: 27rem) and (pointer: fine)';

function subscribeToDesktopLayout(onChange: () => void) {
  const media = window.matchMedia(desktopQuery);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

const isDesktopLayout = () => window.matchMedia(desktopQuery).matches;
const isDesktopOnServer = () => false;
const noTargets: LatLng[] = [];

// The home screen: a full-screen map with filters on top, the "nearest bidet" action at the
// bottom, and a sheet that slides up when a pin is tapped.
export function MapScreen() {
  const { t, locale } = useI18n();
  const isDesktop = useSyncExternalStore(
    subscribeToDesktopLayout,
    isDesktopLayout,
    isDesktopOnServer,
  );
  const [sdkLoading, sdkError] = useKakao();
  const [map, setMap] = useState<kakao.maps.Map | null>(null);
  const [bbox, setBbox] = useState<string | null>(null);
  const [filters, setFilters] = useState<MapFilters>(NO_FILTERS);
  const [version, setVersion] = useState(0);
  const [selected, setSelected] = useState<ToiletPin | null>(null);
  const [sheetFocusVersion, setSheetFocusVersion] = useState(0);
  const [myLocation, setMyLocation] = useState<LatLng | null>(null);
  const [finding, setFinding] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filtersCloseImmediately, setFiltersCloseImmediately] = useState(false);
  const [searchResultsOpen, setSearchResultsOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const searchControlsRef = useRef<HTMLDivElement>(null);
  const sheetContainerRef = useRef<HTMLDivElement>(null);
  const keepPinInView = useRef(false);
  const keepSearchPinsInView = useRef(false);
  const cameraRequest = useRef(0);
  const openingLocationRequest = useRef<ReturnType<typeof getPosition>>(undefined);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const filterCloseAnimationFrame = useRef<number>(undefined);

  const search = useMapSearch(filterQuery(filters), version, myLocation);
  const searchActive = search.stage !== 'idle';
  const { place, placeMarkers, toiletMarkers } = search;
  const { toilets, failed, settled } = useToilets(searchActive ? null : bbox, filters, version);
  const latest = selected && !searchActive && toilets.find((toilet) => toilet.id === selected.id);
  const current = selected && latest ? { ...selected, ...latest } : selected;

  // The open toilet may be outside the loaded pins (e.g. picked with "Nearest bidet"), so also
  // reload it on its own. This runs when a toilet is picked and again when the user comes back
  // to this page, because Next.js re-runs effects when it shows a kept-alive page again.
  const selectedId = selected?.id;
  useEffect(() => {
    if (!selectedId) return;
    const controller = new AbortController();
    api<{ toilet: ToiletPin }>(`/api/toilets/${selectedId}`, { signal: controller.signal })
      .then(({ toilet }) =>
        setSelected((prev) => (prev?.id === toilet.id ? { ...prev, ...toilet } : prev)),
      )
      // Keep showing what we have if it fails; a hidden toilet answers 404
      .catch(() => {});
    return () => controller.abort();
  }, [selectedId]);

  const showToast = useCallback((text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4500);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const moveTo = useCallback(
    (target: LatLng, level: number) => {
      if (!map) return;
      keepPinInView.current = false;
      keepSearchPinsInView.current = false;
      map.setLevel(level);
      map.panTo(new kakao.maps.LatLng(target.lat, target.lng));
    },
    [map],
  );

  const requestSheetFocus = useCallback(() => {
    setSheetFocusVersion((version) => version + 1);
  }, []);

  const closeSelection = useCallback(() => {
    keepPinInView.current = false;
    setSelected(null);
  }, []);

  const select = useCallback(
    (toilet: ToiletPin, level?: number, searched = false) => {
      cameraRequest.current += 1;
      keepPinInView.current = !searched;
      keepSearchPinsInView.current = searched;
      setSelected(toilet);
      setFiltersOpen(false);
      setSearchResultsOpen(false);
      requestSheetFocus();
      if (level !== undefined) map?.setLevel(level, { animate: false });
    },
    [map, requestSheetFocus],
  );

  const pinLat = current?.lat;
  const pinLng = current?.lng;
  const resultTargets = useMemo(() => {
    if (search.nearbyLoading) return noTargets;
    return [...(place ? [place] : placeMarkers), ...toiletMarkers.map(({ toilet }) => toilet)];
  }, [place, placeMarkers, search.nearbyLoading, toiletMarkers]);
  const selectedTargets = useMemo(
    () =>
      searchActive && pinLat !== undefined && pinLng !== undefined
        ? [...(place ? [place] : []), { lat: pinLat, lng: pinLng }]
        : null,
    [pinLat, pinLng, place, searchActive],
  );
  useSearchCamera(
    map,
    screenRef,
    selectedTargets ?? resultTargets,
    keepSearchPinsInView,
    searchResultsOpen,
    sheetFocusVersion,
  );
  useLayoutEffect(() => {
    if (!map) return;
    const node = map.getNode();
    const searchControls = searchControlsRef.current;
    const sheet = sheetContainerRef.current;
    const pin =
      pinLat !== undefined && pinLng !== undefined ? new kakao.maps.LatLng(pinLat, pinLng) : null;
    let { clientWidth: width, clientHeight: height } = node;

    const updateLayout = () => {
      const { clientWidth, clientHeight } = node;
      if (clientWidth !== width || clientHeight !== height) {
        width = clientWidth;
        height = clientHeight;
        map.relayout();
      }
      if (!keepPinInView.current || searchResultsOpen || !pin || !searchControls || !sheet) return;

      const mapTop = node.getBoundingClientRect().top;
      const top = searchControls.getBoundingClientRect().bottom - mapTop;
      const bottom = sheet.getBoundingClientRect().top - mapTop;
      // Center the tip in the gap. On short screens, leave room for the pin above its tip.
      const tipY = Math.min(
        bottom - 4,
        Math.max((top + bottom) / 2, top + PIN.selected.options.offset.y + 4),
      );
      const projection = map.getProjection();
      const point = projection.containerPointFromCoords(pin);
      if (Math.abs(point.x - width / 2) < 1 && Math.abs(point.y - tipY) < 1) return;

      const center = new kakao.maps.Point(point.x, point.y + height / 2 - tipY);
      map.setCenter(projection.coordsFromContainerPoint(center));
    };

    updateLayout();
    const observer = new ResizeObserver(updateLayout);
    observer.observe(node);
    if (searchControls) observer.observe(searchControls);
    if (sheet) observer.observe(sheet);
    return () => observer.disconnect();
  }, [map, pinLat, pinLng, searchResultsOpen, sheetFocusVersion]);

  useEffect(() => {
    if (!map) return;
    const node = map.getNode();
    const stopSearchFraming = () => {
      keepSearchPinsInView.current = false;
      cameraRequest.current += 1;
    };
    const handlePinch = (event: TouchEvent) => {
      if (event.touches.length > 1) stopSearchFraming();
    };
    node.addEventListener('wheel', stopSearchFraming, { capture: true, passive: true });
    node.addEventListener('touchstart', handlePinch, { capture: true, passive: true });
    node.addEventListener('dblclick', stopSearchFraming, true);
    return () => {
      node.removeEventListener('wheel', stopSearchFraming, true);
      node.removeEventListener('touchstart', handlePinch, true);
      node.removeEventListener('dblclick', stopSearchFraming, true);
    };
  }, [map]);

  const locate = useCallback(async () => {
    const position = await (openingLocationRequest.current ?? getPosition());
    if (position) setMyLocation(position);
    else showToast(t('map.locationOff'));
    return position;
  }, [showToast, t]);
  const canRequestLocation =
    map !== null &&
    window.isSecureContext &&
    typeof navigator.geolocation?.getCurrentPosition === 'function';

  // Request location when the map first opens. The browser handles any permission prompt.
  useEffect(() => {
    if (!map || !canRequestLocation) return;
    let cancelled = false;
    const requestId = cameraRequest.current;
    const request = (openingLocationRequest.current ??= getPosition());
    request.then((position) => {
      if (openingLocationRequest.current === request) openingLocationRequest.current = undefined;
      if (cancelled || !position) return;
      setMyLocation(position);
      if (requestId !== cameraRequest.current) return;
      map.setLevel(4);
      map.panTo(new kakao.maps.LatLng(position.lat, position.lng));
    });
    return () => {
      cancelled = true;
    };
  }, [canRequestLocation, map]);

  async function showMyLocation() {
    const requestId = ++cameraRequest.current;
    const position = await locate();
    if (position && requestId === cameraRequest.current) moveTo(position, 4);
  }

  async function findNearest() {
    const requestId = ++cameraRequest.current;
    setFinding(true);
    try {
      const position = await locate();
      if (!position || requestId !== cameraRequest.current) return;
      const query = filterQuery(filters);
      const data = await api<{ toilets: ToiletPin[] }>(
        `/api/toilets/nearest?lat=${position.lat}&lng=${position.lng}&limit=1${query ? `&${query}` : ''}`,
      );
      if (requestId !== cameraRequest.current) return;
      const nearest = data.toilets[0];
      if (!nearest) {
        showToast(t('map.nearestNone'));
        return;
      }
      search.search('');
      select(nearest, 3);
    } catch (err) {
      if (requestId === cameraRequest.current) showToast(errorMessage(t, err));
    } finally {
      setFinding(false);
    }
  }

  function updateFilters(update: (current: MapFilters) => MapFilters) {
    if (place) {
      closeSelection();
      keepSearchPinsInView.current = true;
    }
    setFilters(update);
  }

  const toggle = (key: 'open24h' | 'free' | 'wheelchair' | 'verified') =>
    updateFilters((f) => ({ ...f, [key]: !f[key] }));
  const toggleGender = (gender: 'male' | 'female') =>
    updateFilters((f) => ({ ...f, gender: f.gender === gender ? null : gender }));

  function startSearch(query: string, immediate?: boolean) {
    cameraRequest.current += 1;
    if (query.trim() || searchActive) closeSelection();
    keepSearchPinsInView.current = Boolean(query.trim());
    search.search(query, immediate);
  }

  function selectPlace(result: PlaceSearchResult) {
    cameraRequest.current += 1;
    closeSelection();
    keepSearchPinsInView.current = true;
    search.selectPlace(result);
    handleSearchPanelOpenRequest();
    setSearchResultsOpen(true);
  }

  function backToPlaces() {
    closeSelection();
    keepSearchPinsInView.current = true;
    search.back();
  }

  const handleSearchPanelOpenRequest = useCallback(() => {
    if (searchActive && selected) {
      closeSelection();
      keepSearchPinsInView.current = true;
    }
    if (!filtersOpen) return;
    setFiltersCloseImmediately(true);
    setFiltersOpen(false);
    if (filterCloseAnimationFrame.current !== undefined) {
      cancelAnimationFrame(filterCloseAnimationFrame.current);
    }
    filterCloseAnimationFrame.current = requestAnimationFrame(() => {
      filterCloseAnimationFrame.current = undefined;
      setFiltersCloseImmediately(false);
    });
  }, [closeSelection, filtersOpen, searchActive, selected]);
  const toggleFilterMenu = useCallback(() => {
    const willOpen = !filtersOpen;
    if (willOpen) setSearchResultsOpen(false);
    setFiltersOpen(willOpen);
  }, [filtersOpen]);
  useEffect(() => {
    return () => {
      if (filterCloseAnimationFrame.current !== undefined) {
        cancelAnimationFrame(filterCloseAnimationFrame.current);
      }
    };
  }, []);

  if (sdkError) {
    return (
      <div className="flex h-dvh items-center justify-center p-8 text-center">
        <p className="max-w-xs">{t('map.loadError')}</p>
      </div>
    );
  }

  const status = searchActive
    ? null
    : failed
      ? t('map.fetchError')
      : settled && toilets.length === 0 && !selected
        ? hasActiveFilters(filters)
          ? t('map.emptyFiltered')
          : t('map.empty')
        : null;

  return (
    <div ref={screenRef} className="map-screen relative h-dvh w-full overflow-hidden">
      {sdkLoading ? (
        <div className="bg-foam h-full w-full animate-pulse" />
      ) : (
        <Map
          className="any-pointer-coarse:touch-none"
          center={SEOUL_CITY_HALL}
          level={7}
          style={{ width: '100%', height: '100%' }}
          onCreate={setMap}
          onIdle={(target) => {
            const bounds = target.getBounds();
            const sw = bounds.getSouthWest();
            const ne = bounds.getNorthEast();
            setBbox(
              [sw.getLng(), sw.getLat(), ne.getLng(), ne.getLat()]
                .map((n) => n.toFixed(4))
                .join(','),
            );
          }}
          onClick={closeSelection}
          onDragStart={() => {
            keepPinInView.current = false;
            keepSearchPinsInView.current = false;
            cameraRequest.current += 1;
          }}
        >
          {!searchActive && (
            <MarkerClusterer averageCenter minLevel={8}>
              {toilets
                .filter((toilet) => toilet.id !== selected?.id)
                .map((toilet) => (
                  <MapMarker
                    key={toilet.id}
                    position={{ lat: toilet.lat, lng: toilet.lng }}
                    title={toiletName(toilet, locale)}
                    image={toilet.status === 'pending' ? PIN.unverified : PIN.verified}
                    onClick={() => select(toilet)}
                  />
                ))}
            </MarkerClusterer>
          )}

          {(place ? [place] : placeMarkers).map((result) => (
            <MapMarker
              key={result.id}
              position={result}
              title={result.label}
              image={place ? PLACE_PIN.selected : PLACE_PIN.result}
              zIndex={place ? 8 : 6}
              clickable
              onClick={() => selectPlace(result)}
            />
          ))}

          {/* Draw toilets above the blue halo so coincident toilet pins stay clickable. */}
          {toiletMarkers.map(({ toilet }) =>
            toilet.id === selectedId ? null : (
              <MapMarker
                key={toilet.id}
                position={toilet}
                title={toiletName(toilet, locale)}
                image={toilet.status === 'pending' ? PIN.unverified : PIN.verified}
                zIndex={9}
                clickable
                onClick={() => select(toilet, undefined, true)}
              />
            ),
          )}

          {/* The picked toilet is drawn on its own so it never disappears into a cluster */}
          {current && (
            <MapMarker
              position={{ lat: current.lat, lng: current.lng }}
              title={toiletName(current, locale)}
              image={PIN.selected}
              zIndex={10}
              clickable={searchActive ? true : undefined}
              onClick={() => select(current, undefined, searchActive)}
            />
          )}

          {myLocation && (
            <CustomOverlayMap position={myLocation} zIndex={5}>
              <div className="h-4 w-4 rounded-full border-2 border-white bg-blue-500 shadow-[0_0_0_6px_rgba(59,130,246,0.25)]" />
            </CustomOverlayMap>
          )}
        </Map>
      )}

      {/* Top: brand, place search, account menu, filters. Empty areas let touches through. */}
      <div className="map-short:grid map-short:grid-cols-[auto_minmax(0,1fr)_auto] map-short:gap-2 map-short:space-y-0 pointer-events-none absolute inset-x-0 top-0 z-20 space-y-2.5 px-3 pt-[calc(0.75rem+env(safe-area-inset-top))]">
        <div className="map-short:contents flex items-center justify-between">
          <h1
            data-search-camera-obstacle
            className="map-short:col-start-1 map-short:row-start-1 map-short:w-11 map-short:justify-center map-short:px-0 shadow-float text-ink bg-surface pointer-events-auto flex h-11 items-center gap-1.5 rounded-full pr-4 pl-3 text-[17px] font-bold tracking-tight"
          >
            <DropletIcon className="text-water" fill="currentColor" strokeWidth={0} />
            <span className="map-short:sr-only">{t('common.appName')}</span>
          </h1>
          <div
            data-search-camera-obstacle
            className="map-short:col-start-3 map-short:row-start-1 pointer-events-auto"
          >
            <AccountMenu />
          </div>
        </div>

        <div
          ref={searchControlsRef}
          data-search-camera-obstacle="top"
          className="map-desktop:flex-col map-desktop:items-stretch map-short:col-start-2 map-short:row-start-1 pointer-events-none relative mx-auto flex w-full max-w-xl items-start gap-2"
        >
          <button
            type="button"
            aria-label={t('filters.label')}
            aria-expanded={filtersOpen}
            aria-controls="map-filters"
            onClick={toggleFilterMenu}
            className={`map-desktop:hidden shadow-float text-ink bg-surface hover:bg-foam pointer-events-auto flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors ${filtersOpen ? 'text-water' : ''}`}
          >
            <FilterIcon />
          </button>

          <div
            id="map-filters"
            data-search-camera-obstacle="top"
            role="group"
            aria-label={t('filters.label')}
            inert={!isDesktop && !filtersOpen}
            className={`no-scrollbar map-desktop:pointer-events-auto map-desktop:visible map-desktop:static map-desktop:translate-x-0 map-desktop:flex-wrap map-desktop:justify-start map-desktop:overflow-visible map-desktop:opacity-100 map-desktop:transition-none map-desktop:[&>button]:grow absolute inset-x-0 top-[calc(2.75rem+0.5rem)] flex gap-2 overflow-x-auto transition-[translate,opacity,visibility] ${filtersCloseImmediately ? 'duration-0' : 'duration-200'} ease-in-out motion-reduce:transition-none ${filtersOpen ? 'pointer-events-auto visible translate-x-0 opacity-100' : 'pointer-events-none invisible -translate-x-3 opacity-0'}`}
          >
            <Chip shadow={false} pressed={filters.open24h} onToggle={() => toggle('open24h')}>
              {t('filters.open24h')}
            </Chip>
            <Chip shadow={false} pressed={filters.free} onToggle={() => toggle('free')}>
              {t('filters.free')}
            </Chip>
            <Chip shadow={false} pressed={filters.wheelchair} onToggle={() => toggle('wheelchair')}>
              {t('filters.wheelchair')}
            </Chip>
            <Chip
              shadow={false}
              pressed={filters.gender === 'female'}
              onToggle={() => toggleGender('female')}
            >
              {t('filters.female')}
            </Chip>
            <Chip
              shadow={false}
              pressed={filters.gender === 'male'}
              onToggle={() => toggleGender('male')}
            >
              {t('filters.male')}
            </Chip>
            <Chip shadow={false} pressed={filters.verified} onToggle={() => toggle('verified')}>
              {t('filters.verified')}
            </Chip>
          </div>

          <PlaceSearch
            disabled={sdkLoading || !map}
            mapSearch={{ ...search, search: startSearch, selectPlace, back: backToPlaces }}
            onSelectToilet={(toilet) => select(toilet, undefined, true)}
            onEscape={current ? requestSheetFocus : undefined}
            onResultsOpenChange={setSearchResultsOpen}
            onResultsOpenRequest={handleSearchPanelOpenRequest}
            resultsForcedClosed={!searchResultsOpen || (!isDesktop && filtersOpen)}
            className="pointer-events-auto relative z-10 min-w-0 flex-1"
          />
        </div>

        {(toast ?? status) && (
          <p
            role="status"
            className={`map-short:col-span-full shadow-float mx-auto w-fit max-w-[calc(100%-1.5rem)] rounded-2xl bg-[#0f2a2e] px-4 py-2 text-center text-sm text-white ${
              // On mobile, reserve room for the filter chips when results aren't open.
              searchResultsOpen
                ? ''
                : 'map-desktop:translate-y-0 map-short:translate-y-0 translate-y-[3.15rem]'
            }`}
          >
            {toast ?? status}
          </p>
        )}
      </div>

      {/* Bottom: map actions, then the sheet for the picked toilet */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex flex-col gap-3">
        <div
          className={`flex items-end justify-between px-3 ${selected ? '' : 'pb-[calc(2rem+env(safe-area-inset-bottom))]'}`}
        >
          {/* Spacer keeps the main action centered */}
          <span className="w-11" />
          {!selected && (
            <button
              type="button"
              data-search-camera-obstacle="bottom"
              onClick={findNearest}
              disabled={finding || !map}
              className="shadow-float bg-action text-on-action hover:bg-action-deep pointer-events-auto flex min-h-12 items-center gap-2 rounded-full pr-6 pl-5 text-base font-semibold disabled:opacity-70"
            >
              <DropletIcon fill="currentColor" strokeWidth={0} />
              {finding ? t('map.finding') : t('map.nearest')}
            </button>
          )}
          <div
            data-search-camera-obstacle
            className={`pointer-events-auto flex flex-col gap-2.5 ${selected ? 'sm:fixed sm:right-3 sm:bottom-8' : ''}`}
          >
            <Link
              href={`/${locale}/add`}
              aria-label={t('nav.addToilet')}
              title={t('nav.addToilet')}
              className="shadow-float text-ink bg-surface flex h-11 w-11 items-center justify-center rounded-full"
            >
              <PlusIcon />
            </Link>
            <button
              type="button"
              onClick={showMyLocation}
              aria-label={t('map.locate')}
              title={t('map.locate')}
              className="shadow-float text-ink bg-surface flex h-11 w-11 items-center justify-center rounded-full"
            >
              <LocateIcon />
            </button>
          </div>
        </div>

        {current && (
          <div ref={sheetContainerRef} data-search-camera-sheet className="flow-root">
            <ToiletSheet
              key={current.id}
              toilet={current}
              focusVersion={sheetFocusVersion}
              onClose={closeSelection}
              onChanged={(status) => {
                // Refresh the pins; a toilet that was just hidden also leaves the screen
                setVersion((v) => v + 1);
                setSelected((current) => (current ? { ...current, status } : current));
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
