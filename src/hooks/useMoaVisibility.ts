import { useSyncExternalStore } from 'react';
import { createLocalStorageSyncStore } from '@/utils/localStorageStore';

const moaStore = createLocalStorageSyncStore<boolean>('hhr_moa_visible_v1', {
  fallback: false,
  parse: raw => raw === 'true',
  serialize: String,
});

const MOA_SCENE_KEY = 'hhr_moa_scene_v1';

/** The figure Moa is showing, so that nothing but a click on Moa ever changes it. */
export const readMoaScene = (): string | null => {
  try {
    return localStorage.getItem(MOA_SCENE_KEY);
  } catch {
    return null;
  }
};

export const rememberMoaScene = (sceneId: string | null): void => {
  try {
    if (sceneId) localStorage.setItem(MOA_SCENE_KEY, sceneId);
    else localStorage.removeItem(MOA_SCENE_KEY);
  } catch {
    // Decoration only: without storage Moa simply draws a new figure next time.
  }
};

export const setMoaVisible = (visible: boolean): void => {
  // Bringing Moa out always draws a fresh random figure.
  if (visible) rememberMoaScene(null);
  moaStore.set(visible);
};

export const useMoaVisibility = (): boolean =>
  useSyncExternalStore(moaStore.subscribe, moaStore.getSnapshot, moaStore.getServerSnapshot);

export const hideMoaAndRestoreFocus = (): void => {
  setMoaVisible(false);
  document.querySelector<HTMLButtonElement>('[data-moa-toggle]')?.focus();
};
