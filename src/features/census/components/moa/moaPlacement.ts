import { useSyncExternalStore } from 'react';
import { createLocalStorageSyncStore } from '@/utils/localStorageStore';

/** Where the person left Moa on screen, in viewport pixels. `null` keeps it docked by the census summary. */
export interface MoaPlacement {
  x: number;
  y: number;
  width: number;
}
export interface MoaViewport {
  width: number;
  height: number;
}

/** Every sprite frame is 12:7. */
export const MOA_ASPECT = 12 / 7;
export const MOA_MIN_WIDTH = 66;
export const MOA_MAX_WIDTH = 420;
const VIEWPORT_MARGIN = 8;

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

export function parseMoaPlacement(raw: string | null): MoaPlacement | null {
  if (!raw) return null;
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== 'object') return null;
  const { x, y, width } = value as Record<string, unknown>;
  return finite(x) && finite(y) && finite(width) ? { x, y, width } : null;
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** Keeps Moa whole inside the window, whatever was stored or however the window was resized. */
export function fitMoaPlacement(placement: MoaPlacement, viewport: MoaViewport): MoaPlacement {
  const widest = Math.max(
    MOA_MIN_WIDTH,
    Math.min(
      MOA_MAX_WIDTH,
      viewport.width - VIEWPORT_MARGIN * 2,
      (viewport.height - VIEWPORT_MARGIN * 2) * MOA_ASPECT
    )
  );
  const width = Math.round(clamp(placement.width, MOA_MIN_WIDTH, widest));
  const height = width / MOA_ASPECT;
  return {
    width,
    x: Math.round(clamp(placement.x, 0, Math.max(viewport.width - width, 0))),
    y: Math.round(clamp(placement.y, 0, Math.max(viewport.height - height, 0))),
  };
}

const placementStore = createLocalStorageSyncStore<MoaPlacement | null>('hhr_moa_placement_v1', {
  fallback: null,
  parse: parseMoaPlacement,
  serialize: value => JSON.stringify(value),
});

export const setMoaPlacement = (placement: MoaPlacement | null): void =>
  placementStore.set(placement);

export const useMoaPlacement = (): MoaPlacement | null =>
  useSyncExternalStore(
    placementStore.subscribe,
    placementStore.getSnapshot,
    placementStore.getServerSnapshot
  );
