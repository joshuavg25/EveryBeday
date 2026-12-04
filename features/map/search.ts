import { api } from '@/features/api/client';
import { SEOUL_BOUNDS } from '@/features/toilets/schemas';
import type { ToiletPin } from '@/features/toilets/types';

type Coordinates = { lat: number; lng: number };
export type PlaceSearchResult = Coordinates & { id: string; label: string; address: string };
export type ServiceResults = { available: boolean; results: PlaceSearchResult[] };

// The location picker shows these matches in its scrollable panel.
export const SEARCH_PAGE_SIZE = 15;
const LOCATION_TIMEOUT_MS = 5000;

export function validCoordinate(value: string) {
  if (!value.trim()) return null;
  const coordinate = Number(value);
  return Number.isFinite(coordinate) ? coordinate : null;
}

export function searchPlaces(
  query: string,
  options: kakao.maps.services.PlacesSearchOptions = {},
  signal?: AbortSignal,
): Promise<ServiceResults> {
  return new Promise((resolve) => {
    const unavailable = () => finish({ available: false, results: [] });
    const timer = signal && setTimeout(unavailable, LOCATION_TIMEOUT_MS);
    function finish(result: ServiceResults) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', unavailable);
      resolve(result);
    }

    if (signal?.aborted) return unavailable();
    signal?.addEventListener('abort', unavailable, { once: true });
    try {
      new kakao.maps.services.Places().keywordSearch(
        query,
        (items, status) => {
          if (status !== kakao.maps.services.Status.OK) {
            finish({ available: status !== kakao.maps.services.Status.ERROR, results: [] });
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
          finish({ available: true, results });
        },
        { size: SEARCH_PAGE_SIZE, ...options },
      );
    } catch {
      unavailable();
    }
  });
}

const { minLat, minLng, maxLat, maxLng } = SEOUL_BOUNDS;
const seoulRect = [minLng, minLat, maxLng, maxLat].join(',');
const normalize = (name: string) =>
  name.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');

// Resolve common English station names through the same Kakao index as the Korean names.
const stationAliases = new Map([
  ['hongik station', '홍대입구역'],
  ['hongik university station', '홍대입구역'],
  ['hongdae station', '홍대입구역'],
  ['gangnam station', '강남역'],
]);

const pickerTransitAliases = new Map([
  ...stationAliases,
  ['seoul station', '서울역'],
  ['busan station', '부산역'],
  ['incheon international airport', '인천국제공항'],
]);
const pickerTransitNames = new Set(pickerTransitAliases.values());

export function getPickerTransitDestination(query: string) {
  const name = normalize(query);
  return pickerTransitAliases.get(name) ?? (pickerTransitNames.has(name) ? name : undefined);
}

async function searchPickerPlaces(
  query: string,
  destination: string | undefined,
  options: kakao.maps.services.PlacesSearchOptions,
  signal: AbortSignal,
): Promise<ServiceResults> {
  const places = await searchPlaces(
    destination ?? query,
    destination?.endsWith('역') ? { ...options, category_group_code: 'SW8' } : options,
    signal,
  );
  if (!destination) return places;

  return {
    ...places,
    results: places.results.filter(({ label }) => {
      const name = normalize(label);
      return (
        name === destination ||
        name.startsWith(`${destination} `) ||
        name.startsWith(`${destination}(`)
      );
    }),
  };
}

export function searchSeoulPlaces(
  query: string,
  destination: string | undefined,
  signal: AbortSignal,
) {
  return searchPickerPlaces(query, destination, { rect: seoulRect }, signal);
}

export function isWithinSeoulBounds({ lat, lng }: Coordinates) {
  return lat >= minLat && lat <= maxLat && lng >= minLng && lng <= maxLng;
}

export async function hasPlaceOutsideSeoul(
  query: string,
  destination: string | undefined,
  signal: AbortSignal,
) {
  // Only used to explain an empty Seoul search. These matches never reach the result list.
  const { results } = await searchPickerPlaces(query, destination, {}, signal);
  return results.length > 0 && results.every((result) => !isWithinSeoulBounds(result));
}

function isInSeoul(place: PlaceSearchResult) {
  // The rectangle also covers parts of neighboring cities.
  return isWithinSeoulBounds(place) && /^서울(?:특별시)?\s/.test(place.address);
}

type ToiletSearchResponse = {
  results: { toilet: ToiletPin; address: string | null; distanceM: number | null }[];
};

export type ToiletSearchSummary = {
  nearby: boolean;
  distanceFrom: 'user' | 'place' | null;
  canSortByPlace: boolean;
};

export async function searchMapToilets(
  query: string,
  filters: string,
  userLocation: Coordinates | null,
  signal: AbortSignal,
  preferPlace = false,
): Promise<ToiletSearchResponse & ToiletSearchSummary> {
  const normalizedQuery = normalize(query);
  const alias = stationAliases.get(normalizedQuery);
  const isStation = normalizedQuery.endsWith(' station') || normalizedQuery.endsWith('역');
  const options: kakao.maps.services.PlacesSearchOptions = { rect: seoulRect };
  if (isStation) options.category_group_code = 'SW8';
  const places = await searchPlaces(alias ?? query, options, signal);
  signal.throwIfAborted();

  const keyword = alias ?? normalizedQuery;
  const matches = places.results.filter(isInSeoul);
  const exactPlace = matches.find(({ label, address }) => {
    const name = normalize(label);
    return (
      name === keyword ||
      normalize(address) === keyword ||
      (isStation && name.startsWith(`${keyword} `))
    );
  });
  const center = exactPlace ?? matches[0];
  const placeOrigin = preferPlace ? center : undefined;
  const distanceFrom = placeOrigin ? 'place' : userLocation ? 'user' : null;
  const fetchToilets = (sortOrigin?: Coordinates | null, searchCenter?: Coordinates) => {
    const params = new URLSearchParams(filters);
    params.set('q', query);
    if (sortOrigin) {
      params.set('sortLat', String(sortOrigin.lat));
      params.set('sortLng', String(sortOrigin.lng));
    }
    if (searchCenter) {
      params.set('lat', String(searchCenter.lat));
      params.set('lng', String(searchCenter.lng));
    }
    return api<ToiletSearchResponse>(`/api/toilets/search?${params}`, { signal });
  };

  // Fuzzy place matches can also be catalog name or address searches. Keep those text matches
  // when available. Otherwise use Kakao's first relevant location as the single search center.
  if (!center || (!exactPlace && !alias)) {
    const direct = await fetchToilets(placeOrigin ?? userLocation);
    if (direct.results.length) {
      return { ...direct, nearby: false, distanceFrom, canSortByPlace: Boolean(center) };
    }
  }

  if (!center) {
    if (!places.available) throw new Error('Location search unavailable');
    return { results: [], nearby: false, distanceFrom, canSortByPlace: false };
  }

  return {
    ...(await fetchToilets(placeOrigin ? null : userLocation, center)),
    nearby: true,
    distanceFrom: distanceFrom ?? 'place',
    canSortByPlace: true,
  };
}
