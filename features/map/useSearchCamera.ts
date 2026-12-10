'use client';

import { useLayoutEffect, type RefObject } from 'react';
import type { Coordinates } from './search';

type Rect = { left: number; top: number; right: number; bottom: number };
type Obstacle = Rect & { edge?: 'top' | 'bottom' };
const closestSearchLevel = 3;

function searchCameraArea(view: Rect, overlays: Obstacle[], span: { x: number; y: number }) {
  const pad = { left: 28, top: 56, right: 28, bottom: 12 };
  const bounds = {
    left: view.left + pad.left,
    top: view.top + pad.top,
    right: view.right - pad.right,
    bottom: view.bottom - pad.bottom,
  };
  const obstacles = overlays
    .map((rect) => ({
      edge: rect.edge,
      left: Math.max(bounds.left, rect.left - pad.right),
      top: Math.max(bounds.top, rect.top - pad.bottom),
      right: Math.min(bounds.right, rect.right + pad.left),
      bottom: Math.min(bounds.bottom, rect.bottom + pad.top),
    }))
    .filter((rect) => rect.left < rect.right && rect.top < rect.bottom)
    .sort((a, b) => a.top - b.top);

  // Center the pins in the band between the top controls and the bottom panel or action.
  // Keep equal clearance on both sides when corner controls extend into that band.
  const center = (bounds.left + bounds.right) / 2;
  let bandTop = bounds.top;
  let bandBottom = bounds.bottom;
  for (const obstacle of obstacles) {
    if (obstacle.edge === 'top') bandTop = Math.max(bandTop, obstacle.bottom);
    if (obstacle.edge === 'bottom') bandBottom = Math.min(bandBottom, obstacle.top);
  }
  let halfWidth = (bounds.right - bounds.left) / 2;
  for (const obstacle of obstacles) {
    if (obstacle.bottom <= bandTop || obstacle.top >= bandBottom) continue;
    halfWidth = Math.min(halfWidth, Math.max(obstacle.left - center, center - obstacle.right));
  }
  if (halfWidth >= 4 && bandBottom - bandTop >= 8) {
    return {
      left: center - halfWidth,
      top: bandTop,
      right: center + halfWidth,
      bottom: bandBottom,
    };
  }

  // A short landscape viewport or an open keyboard can leave too little room in the band.
  const edges = [
    ...new Set([bounds.left, bounds.right, ...obstacles.flatMap((r) => [r.left, r.right])]),
  ].sort((a, b) => a - b);

  const best: { rect: Rect | null; scale: number; area: number } = {
    rect: null,
    scale: 0,
    area: 0,
  };
  function consider(left: number, top: number, right: number, bottom: number) {
    const width = right - left;
    const height = bottom - top;
    if (width < 8 || height < 8) return;
    const scale = Math.min(width / Math.max(1, span.x), height / Math.max(1, span.y));
    const area = width * height;
    if (scale > best.scale || (scale === best.scale && area > best.area)) {
      best.rect = { left, top, right, bottom };
      best.scale = scale;
      best.area = area;
    }
  }

  for (const left of edges) {
    for (const right of edges) {
      if (right <= left) continue;
      let top = bounds.top;
      for (const obstacle of obstacles) {
        if (obstacle.left >= right || obstacle.right <= left) continue;
        consider(left, top, right, obstacle.top);
        top = Math.max(top, obstacle.bottom);
      }
      consider(left, top, right, bounds.bottom);
    }
  }
  return best.rect;
}

export function useSearchCamera(
  map: kakao.maps.Map | null,
  screenRef: RefObject<HTMLDivElement | null>,
  targets: readonly Coordinates[],
  enabled: RefObject<boolean>,
  panelOpen: boolean,
  selectionVersion: number,
) {
  useLayoutEffect(() => {
    const screen = screenRef.current;
    if (!map || !screen) return;
    const node = map.getNode();
    const viewport = window.visualViewport;
    const sheet = screen.querySelector('[data-search-camera-sheet]');
    let frame = 0;
    let lastFrame = '';

    const update = () => {
      const mapRect = node.getBoundingClientRect();
      const viewportLeft = viewport?.offsetLeft ?? 0;
      const viewportTop = viewport?.offsetTop ?? 0;
      const view = {
        left: Math.max(0, viewportLeft - mapRect.left),
        top: Math.max(0, viewportTop - mapRect.top),
        right: Math.min(
          mapRect.width,
          viewportLeft + (viewport?.width ?? window.innerWidth) - mapRect.left,
        ),
        bottom: Math.min(
          mapRect.height,
          viewportTop + (viewport?.height ?? window.innerHeight) - mapRect.top,
        ),
      };
      screen.style.setProperty('--map-visible-height', `${Math.max(0, view.bottom - view.top)}px`);
      if (!enabled.current || !targets.length) return;

      const overlays = Array.from(
        screen.querySelectorAll<HTMLElement>('[data-search-camera-obstacle]'),
      )
        .filter(
          (element) =>
            getComputedStyle(element).visibility === 'visible' && element.getClientRects().length,
        )
        .map((element) => {
          const rect = element.getBoundingClientRect();
          // The sheet wrapper gives its final top edge while the sheet animates in.
          const top =
            sheet && element.parentElement === sheet ? sheet.getBoundingClientRect().top : rect.top;
          const edge = element.dataset.searchCameraObstacle;
          return {
            edge: edge === 'top' || edge === 'bottom' ? edge : undefined,
            left: rect.left - mapRect.left,
            top: top - mapRect.top,
            right: rect.right - mapRect.left,
            bottom: top + rect.height - mapRect.top,
          };
        }) satisfies Obstacle[];

      const bounds = new kakao.maps.LatLngBounds();
      for (const { lat, lng } of targets) bounds.extend(new kakao.maps.LatLng(lat, lng));
      const sw = bounds.getSouthWest();
      const ne = bounds.getNorthEast();
      let projection = map.getProjection();
      const a = projection.containerPointFromCoords(sw);
      const b = projection.containerPointFromCoords(ne);
      const area = searchCameraArea(view, overlays, {
        x: Math.abs(b.x - a.x),
        y: Math.abs(b.y - a.y),
      });
      if (!area) return;

      const width = node.clientWidth;
      const height = node.clientHeight;
      const padding = [area.top, width - area.right, height - area.bottom, area.left].map((size) =>
        Math.max(0, Math.ceil(size)),
      );
      const signature = [width, height, ...padding].join(',');
      if (signature === lastFrame) return;
      lastFrame = signature;

      const sameLocation = sw.getLat() === ne.getLat() && sw.getLng() === ne.getLng();
      if (!sameLocation) map.setBounds(bounds, padding[0], padding[1], padding[2], padding[3]);
      if (sameLocation || map.getLevel() < closestSearchLevel) {
        map.setLevel(closestSearchLevel, { animate: false });
      }

      // Center the projected bounds in the measured usable area after applying the zoom limit.
      projection = map.getProjection();
      const start = projection.containerPointFromCoords(sw);
      const end = projection.containerPointFromCoords(ne);
      const offsetX = (start.x + end.x + width - area.left - area.right) / 2;
      const offsetY = (start.y + end.y + height - area.top - area.bottom) / 2;
      if (Math.abs(offsetX - width / 2) >= 1 || Math.abs(offsetY - height / 2) >= 1) {
        map.setCenter(projection.coordsFromContainerPoint(new kakao.maps.Point(offsetX, offsetY)));
      }
    };

    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(node);
    if (sheet) observer.observe(sheet);
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
    };
  }, [enabled, map, panelOpen, screenRef, selectionVersion, targets]);
}
