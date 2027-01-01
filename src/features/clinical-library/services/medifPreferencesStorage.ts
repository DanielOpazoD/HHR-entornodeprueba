import {
  MEDIF_PREFERENCES_STORAGE_KEY,
  defaultMedifPreferences,
  exportMedifPreferences,
  migrateMedifPreferencesJson,
  type MedifPreferences,
  type MedifPreferencesStorage,
} from '../domain/medifPreferences';

const browserStorage = (): MedifPreferencesStorage | undefined => {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
};

export const loadMedifPreferences = (
  storage: MedifPreferencesStorage | undefined = browserStorage()
): MedifPreferences => {
  try {
    const saved = storage?.getItem(MEDIF_PREFERENCES_STORAGE_KEY);
    if (!saved) return defaultMedifPreferences();
    const { preferences, migrated } = migrateMedifPreferencesJson(saved);
    if (migrated) saveMedifPreferences(preferences, storage);
    return preferences;
  } catch {
    return defaultMedifPreferences();
  }
};

/** Persist IDs only. False reports unavailable/quota-limited storage without losing session state. */
export const saveMedifPreferences = (
  preferences: MedifPreferences,
  storage: MedifPreferencesStorage | undefined = browserStorage()
): boolean => {
  try {
    if (!storage) return false;
    storage.setItem(MEDIF_PREFERENCES_STORAGE_KEY, exportMedifPreferences(preferences));
    return true;
  } catch {
    return false;
  }
};
