import { useSyncExternalStore } from 'react';
import { createLocalStorageSyncStore } from '@/utils/localStorageStore';

const moaStore = createLocalStorageSyncStore<boolean>('hhr_moa_visible_v1', {
  fallback: false,
  parse: raw => raw === 'true',
  serialize: String,
});

export const setMoaVisible = (visible: boolean): void => moaStore.set(visible);

export const useMoaVisibility = (): boolean =>
  useSyncExternalStore(moaStore.subscribe, moaStore.getSnapshot, moaStore.getServerSnapshot);

export const hideMoaAndRestoreFocus = (): void => {
  setMoaVisible(false);
  document.querySelector<HTMLButtonElement>('[data-moa-toggle]')?.focus();
};
