'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  distanceBetween,
  SEARCH_DEBOUNCE_MS,
  searchMapPlaces,
  searchMapToilets,
  searchNearbyToilets,
  type Coordinates,
  type DistanceOrigin,
  type PlaceSearchResult,
  type ServiceResults,
  type ToiletKeywordResults,
  type ToiletSearchResult,
} from './search';

type SearchRequest = { query: string };
type SearchSession =
  | { stage: 'idle'; query: string }
  | { stage: 'results'; request: SearchRequest }
  | { stage: 'nearby'; request: SearchRequest; place: PlaceSearchResult };

type KeywordResponse = {
  request: SearchRequest;
  filters: string;
  version: number;
  data: ToiletKeywordResults | null;
};

type NearbyResponse = {
  place: PlaceSearchResult;
  filters: string;
  version: number;
  results: ToiletSearchResult[] | null;
};

const emptyPlaces: PlaceSearchResult[] = [];
const emptyToilets: ToiletSearchResult[] = [];
const emptyMatches: ToiletKeywordResults['results'] = [];

export function useMapSearch(filters: string, version: number, userLocation: Coordinates | null) {
  const [session, setSession] = useState<SearchSession>({ stage: 'idle', query: '' });
  const [readyRequest, setReadyRequest] = useState<SearchRequest | null>(null);
  const [placeResponse, setPlaceResponse] = useState<{
    request: SearchRequest;
    data: ServiceResults;
  } | null>(null);
  const [keywordResponse, setKeywordResponse] = useState<KeywordResponse | null>(null);
  const [placeAttempt, setPlaceAttempt] = useState(0);
  const [toiletAttempt, setToiletAttempt] = useState(0);
  const [nearby, setNearby] = useState<NearbyResponse | null>(null);
  const [sort, setSort] = useState<DistanceOrigin>('place');
  const debounceTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const request = session.stage === 'idle' ? null : session.request;
  const ready = readyRequest === request ? readyRequest : null;
  const place = session.stage === 'nearby' ? session.place : null;
  const placeData = placeResponse?.request === request ? placeResponse.data : null;
  const placeMarkers = placeData?.results ?? emptyPlaces;
  const keyword =
    keywordResponse?.request === request &&
    keywordResponse.filters === filters &&
    keywordResponse.version === version
      ? keywordResponse
      : null;
  const matchingToilets = keyword?.data?.results ?? emptyMatches;
  const nearbyResponse =
    place && nearby?.place === place && nearby.filters === filters && nearby.version === version
      ? nearby
      : null;
  const nearbyToilets = nearbyResponse?.results ?? emptyToilets;
  const origin = userLocation ? sort : 'place';

  useEffect(() => () => clearTimeout(debounceTimer.current), []);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const { signal } = controller;
    searchMapPlaces(ready.query.trim(), signal)
      .then((data) => {
        if (!signal.aborted) setPlaceResponse({ request: ready, data });
      })
      .catch(() => {
        if (!signal.aborted) {
          setPlaceResponse({ request: ready, data: { available: false, results: [] } });
        }
      });
    return () => controller.abort();
  }, [placeAttempt, ready]);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const { signal } = controller;
    searchMapToilets(ready.query.trim(), filters, signal)
      .then((data) => {
        if (!signal.aborted) setKeywordResponse({ request: ready, filters, version, data });
      })
      .catch(() => {
        if (!signal.aborted) setKeywordResponse({ request: ready, filters, version, data: null });
      });
    return () => controller.abort();
  }, [filters, ready, toiletAttempt, version]);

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
    if (!query.trim()) {
      setSession({ stage: 'idle', query });
      setReadyRequest(null);
      setPlaceResponse(null);
      setKeywordResponse(null);
      setNearby(null);
      return;
    }

    const next = { query };
    setSession({ stage: 'results', request: next });
    if (immediate) setReadyRequest(next);
    else debounceTimer.current = setTimeout(() => setReadyRequest(next), SEARCH_DEBOUNCE_MS);
  }

  function selectPlace(selected: PlaceSearchResult) {
    if (session.stage !== 'results' || !placeMarkers.includes(selected)) return;
    setNearby(null);
    setSort('place');
    setSession({ stage: 'nearby', request: session.request, place: selected });
  }

  function back() {
    if (session.stage === 'nearby') setSession({ stage: 'results', request: session.request });
  }

  function retryFailed() {
    if (placeData?.available === false) {
      setPlaceResponse(null);
      setPlaceAttempt((attempt) => attempt + 1);
    }
    if (keyword?.data === null) {
      setKeywordResponse(null);
      setToiletAttempt((attempt) => attempt + 1);
    }
  }

  const places = useMemo(() => {
    if (!userLocation) return placeMarkers.map((place) => ({ place, distanceM: null }));
    return placeMarkers
      .map((place) => ({ place, distanceM: distanceBetween(userLocation, place) }))
      .sort((a, b) => a.distanceM - b.distanceM);
  }, [placeMarkers, userLocation]);

  const toilets = useMemo(() => {
    if (origin === 'place' || !userLocation) return nearbyToilets;
    return nearbyToilets
      .map((result) => ({ ...result, distanceM: distanceBetween(userLocation, result.toilet) }))
      .sort((a, b) => a.distanceM - b.distanceM);
  }, [nearbyToilets, origin, userLocation]);

  const toiletMatches = useMemo(() => {
    if (!userLocation) return matchingToilets;
    return matchingToilets
      .map((result) => ({ ...result, distanceM: distanceBetween(userLocation, result.toilet) }))
      .sort((a, b) => a.distanceM - b.distanceM);
  }, [matchingToilets, userLocation]);

  return {
    stage: session.stage,
    query: place?.label ?? (session.stage === 'idle' ? session.query : session.request.query),
    debouncing: request !== null && !ready,
    nearbyLoading: place !== null && nearbyResponse === null,
    nearbyFailed: nearbyResponse?.results === null,
    placesLoading: request !== null && !placeData,
    placesFailed: placeData?.available === false,
    placesLimited: placeData?.limited === true,
    toiletsLoading: request !== null && !keyword,
    toiletsFailed: keyword?.data === null,
    toiletsLimited: keyword?.data?.limited === true,
    place,
    placeMarkers,
    toiletMarkers: place ? nearbyToilets : matchingToilets,
    places,
    toilets,
    toiletMatches,
    origin,
    canSortByUser: Boolean(userLocation),
    search,
    retryFailed,
    selectPlace,
    back,
    setSort,
  };
}
