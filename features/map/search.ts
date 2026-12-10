import { api } from '@/features/api/client';
import { SEOUL_BOUNDS } from '@/features/toilets/schemas';
import type { ToiletPin } from '@/features/toilets/types';

export type Coordinates = { lat: number; lng: number };
export type PlaceSearchResult = Coordinates & { id: string; label: string; address: string };
export type ServiceResults = {
  available: boolean;
  results: PlaceSearchResult[];
  limited?: boolean;
};

// The location picker shows these matches in its scrollable panel.
export const SEARCH_PAGE_SIZE = 15;
export const SEARCH_DEBOUNCE_MS = 300;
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
  allPages = false,
): Promise<ServiceResults> {
  return new Promise((resolve) => {
    const results: PlaceSearchResult[] = [];
    let received = 0;
    let settled = false;
    const unavailable = () => finish({ available: received > 0, results, limited: received > 0 });
    const timer = signal && setTimeout(unavailable, LOCATION_TIMEOUT_MS);
    function finish(result: ServiceResults) {
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', unavailable);
      resolve(result);
    }

    if (signal?.aborted) return unavailable();
    signal?.addEventListener('abort', unavailable, { once: true });
    try {
      new kakao.maps.services.Places().keywordSearch(
        query,
        (items, status, pagination) => {
          if (settled) return;
          if (status === kakao.maps.services.Status.ERROR) {
            unavailable();
            return;
          }
          if (status !== kakao.maps.services.Status.OK) {
            finish({ available: true, results });
            return;
          }

          received += items.length;
          for (const item of items) {
            const lat = validCoordinate(item.y);
            const lng = validCoordinate(item.x);
            if (lat === null || lng === null) continue;
            results.push({
              id: `place-${item.id}`,
              label: item.place_name,
              address: item.road_address_name || item.address_name,
              lat,
              lng,
            });
          }
          if (allPages && pagination?.hasNextPage) {
            try {
              pagination.nextPage();
            } catch {
              unavailable();
            }
            return;
          }
          finish({ available: true, results, limited: pagination?.totalCount > received });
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

export async function searchMapPlaces(query: string, signal: AbortSignal): Promise<ServiceResults> {
  const normalizedQuery = normalize(query);
  const alias = stationAliases.get(normalizedQuery);
  const places = await searchPlaces(alias ?? query, { rect: seoulRect }, signal, true);
  const seen = new Set<string>();
  return {
    ...places,
    results: places.results.filter((place) => {
      // Kakao's search rectangle includes parts of neighboring cities.
      if (!isWithinSeoulBounds(place) || !/^서울(?:특별시)?\s/.test(place.address)) return false;
      if (seen.has(place.id)) return false;
      seen.add(place.id);
      return true;
    }),
  };
}

type ToiletMatch = { toilet: ToiletPin; address: string | null };
export type ToiletSearchResult = ToiletMatch & { distanceM: number };
export type ToiletKeywordResults = {
  results: (ToiletMatch & { distanceM: number | null })[];
  limited: boolean;
};
export type DistanceOrigin = 'user' | 'place';

export function searchMapToilets(query: string, filters: string, signal: AbortSignal) {
  const params = new URLSearchParams(filters);
  params.set('q', query);
  return api<ToiletKeywordResults>(`/api/toilets/search?${params}`, { signal });
}

export function searchNearbyToilets(place: Coordinates, filters: string, signal: AbortSignal) {
  const params = new URLSearchParams(filters);
  params.set('lat', String(place.lat));
  params.set('lng', String(place.lng));
  return api<{ results: ToiletSearchResult[] }>(`/api/toilets/search?${params}`, { signal });
}

export function distanceBetween(a: Coordinates, b: Coordinates) {
  const radians = Math.PI / 180;
  const sinLat = Math.sin(((b.lat - a.lat) * radians) / 2);
  const sinLng = Math.sin(((b.lng - a.lng) * radians) / 2);
  const haversine =
    sinLat ** 2 + Math.cos(a.lat * radians) * Math.cos(b.lat * radians) * sinLng ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, haversine))));
}
