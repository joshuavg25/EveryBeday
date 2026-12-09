'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  distanceBetween,
  SEARCH_DEBOUNCE_MS,
  searchMapPlaces,
  searchNearbyToilets,
  type Coordinates,
  type DistanceOrigin,
  type PlaceSearchResult,
  type ServiceResults,
  type ToiletSearchResult,
} from './search';

type PlaceStage = { stage: 'places'; query: string; response: ServiceResults | null };
type SearchSession =
  | { stage: 'idle'; query: string }
  | PlaceStage
  | { stage: 'nearby'; previous: PlaceStage; place: PlaceSearchResult };

type NearbyResponse = {
  place: PlaceSearchResult;
  filters: string;
  version: number;
  results: ToiletSearchResult[] | null;
};

const emptyPlaces: PlaceSearchResult[] = [];
const emptyToilets: ToiletSearchResult[] = [];

export function useMapSearch(filters: string, version: number, userLocation: Coordinates | null) {
  const [session, setSession] = useState<SearchSession>({ stage: 'idle', query: '' });
  const [nearby, setNearby] = useState<NearbyResponse | null>(null);
  const [sort, setSort] = useState<DistanceOrigin>('place');
  const pendingSearch = useRef<AbortController>(null);
  const debounceTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const place = session.stage === 'nearby' ? session.place : null;
  const placeStage = session.stage === 'nearby' ? session.previous : session;
  const placeMarkers =
    placeStage.stage === 'places' ? (placeStage.response?.results ?? emptyPlaces) : emptyPlaces;
  const nearbyResponse =
    place && nearby?.place === place && nearby.filters === filters && nearby.version === version
      ? nearby
      : null;
  const toiletMarkers = nearbyResponse?.results ?? emptyToilets;
  const origin = userLocation ? sort : 'place';

  useEffect(
    () => () => {
      clearTimeout(debounceTimer.current);
      pendingSearch.current?.abort();
    },
    [],
  );

  useEffect(() => {
    if (!place) return;
    const controller = new AbortController();
    const { signal } = controller;
    searchNearbyToilets(place, filters, signal)
      .then(({ results }) => {
        if (!signal.aborted) setNearby({ place, filters, version, results });
      })
      .catch(() => {
        if (!signal.aborted) setNearby({ place, filters, version, results: null });
      });
    return () => controller.abort();
  }, [filters, place, version]);

  function search(query: string, immediate = false) {
    clearTimeout(debounceTimer.current);
    pendingSearch.current?.abort();
    const trimmed = query.trim();
    if (!trimmed) {
      setSession({ stage: 'idle', query });
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    pendingSearch.current = controller;
    const request: PlaceStage = { stage: 'places', query, response: null };
    setSession(request);
    const run = async () => {
      const response = await searchMapPlaces(trimmed, signal);
      if (!signal.aborted) {
        setSession((current) => (current === request ? { ...request, response } : current));
      }
    };
    if (immediate) void run();
    else debounceTimer.current = setTimeout(run, SEARCH_DEBOUNCE_MS);
  }

  function selectPlace(selected: PlaceSearchResult) {
    if (session.stage !== 'places' || !placeMarkers.includes(selected)) return;
    setNearby(null);
    setSort('place');
    setSession({ stage: 'nearby', previous: session, place: selected });
  }

  function back() {
    if (session.stage === 'nearby') setSession(session.previous);
  }

  const places = useMemo(() => {
    if (!userLocation) return placeMarkers.map((place) => ({ place, distanceM: null }));
    return placeMarkers
      .map((place) => ({ place, distanceM: distanceBetween(userLocation, place) }))
      .sort((a, b) => a.distanceM - b.distanceM);
  }, [placeMarkers, userLocation]);

  const toilets = useMemo(() => {
    if (origin === 'place' || !userLocation) return toiletMarkers;
    return toiletMarkers
      .map((result) => ({ ...result, distanceM: distanceBetween(userLocation, result.toilet) }))
      .sort((a, b) => a.distanceM - b.distanceM);
  }, [origin, toiletMarkers, userLocation]);

  return {
    stage: session.stage,
    query: place?.label ?? placeStage.query,
    loading: place
      ? nearbyResponse === null
      : placeStage.stage === 'places' && placeStage.response === null,
    failed: place
      ? nearbyResponse?.results === null
      : placeStage.stage === 'places' && placeStage.response?.available === false,
    place,
    placeMarkers,
    toiletMarkers,
    places,
    toilets,
    origin,
    canSortByUser: Boolean(userLocation),
    search,
    selectPlace,
    back,
    setSort,
  };
}
