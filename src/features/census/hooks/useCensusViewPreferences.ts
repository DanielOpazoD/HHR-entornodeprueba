import { createContext, useContext, useSyncExternalStore } from 'react';
import { createLocalStorageSyncStore } from '@/utils/localStorageStore';

/**
 * View choice of this computer for the census table (2026-11-04, the owner's request): nursing
 * uses the Eloísa chart alerts to report scales, so the census can read them in place of the
 * clinical columns. Hiding Braden and Downton is global, in the table configuration.
 */
export interface CensusViewPreferences {
  alertsView: boolean;
}

const DEFAULTS: CensusViewPreferences = { alertsView: false };
const preferencesStore = createLocalStorageSyncStore<CensusViewPreferences>('hhr_census_view_v1', {
  fallback: DEFAULTS,
  parse: raw => {
    const stored = JSON.parse(raw ?? 'null');
    return { alertsView: stored?.alertsView === true };
  },
  serialize: value => JSON.stringify(value),
});

export const setCensusViewPreference = (change: Partial<CensusViewPreferences>): void => {
  preferencesStore.set({ ...preferencesStore.getSnapshot(), ...change });
};

export const useCensusViewPreferences = (): CensusViewPreferences =>
  useSyncExternalStore(
    preferencesStore.subscribe,
    preferencesStore.getSnapshot,
    preferencesStore.getServerSnapshot
  );

/**
 * An admin can hide Braden and Downton for everyone (Configuración › Visual). `CensusTable`
 * provides that choice from the shared table configuration; without it the scales show.
 */
export const NursingScalesVisibleContext = createContext(true);

export const useNursingScalesVisible = (): boolean => useContext(NursingScalesVisibleContext);

/** An admin can turn off the colours of vital signs out of range; without a provider they show. */
export const VitalColorsVisibleContext = createContext(true);

export const useVitalColorsVisible = (): boolean => useContext(VitalColorsVisibleContext);
