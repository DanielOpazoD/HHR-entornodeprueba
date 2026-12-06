export const FEATURE_FLAGS = {
  SPECIALTY_RULES_MEMORY: false,
  SPECIALTY_JEV_CONSULTATION: false,
} as const;

export type FeatureFlag = keyof typeof FEATURE_FLAGS;

const STORAGE_KEY = 'hhr_feature_flags';
type FlagOverrides = Partial<Record<FeatureFlag, boolean>>;

const hasLocalStorage = (): boolean =>
  typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';

// Keep overrides in localStorage so bootstrap checks never wake IndexedDB/Dexie before auth.
const readOverrides = (): FlagOverrides => {
  if (!hasLocalStorage()) return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as FlagOverrides) : {};
  } catch {
    // empty-on-failure-allow optional-capability: localStorage unavailable or malformed; fall back to default feature flags.
    return {};
  }
};

const writeOverrides = (overrides: FlagOverrides): void => {
  if (!hasLocalStorage()) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    // Ignore storage errors (e.g. private browsing / quota).
  }
};

const createFeatureFlagsService = () => {
  let overrides: FlagOverrides = readOverrides();
  const envOverrides: FlagOverrides = {};
  const listeners = new Map<FeatureFlag, Set<(enabled: boolean) => void>>();

  // Public pilot flag set only for hhr-pruebas; the Jev client verifies the project independently.
  if (
    import.meta.env.MODE !== 'test' &&
    import.meta.env.VITE_HHR_SPECIALTY_JEV_PILOT === 'enabled'
  ) {
    envOverrides.SPECIALTY_JEV_CONSULTATION = true;
    delete overrides.SPECIALTY_JEV_CONSULTATION;
  }

  const getDefault = (flag: FeatureFlag): boolean => envOverrides[flag] ?? FEATURE_FLAGS[flag];
  const isEnabled = (flag: FeatureFlag): boolean => overrides[flag] ?? getDefault(flag);
  const notify = (flag: FeatureFlag, enabled: boolean): void => {
    listeners.get(flag)?.forEach(listener => listener(enabled));
  };
  const setOverride = (flag: FeatureFlag, value: boolean): void => {
    overrides[flag] = value;
    writeOverrides(overrides);
    notify(flag, value);
  };

  return {
    isEnabled,
    enable: (flag: FeatureFlag): void => setOverride(flag, true),
    disable: (flag: FeatureFlag): void => setOverride(flag, false),
    toggle: (flag: FeatureFlag): boolean => {
      const next = !isEnabled(flag);
      setOverride(flag, next);
      return next;
    },
    reset: (flag: FeatureFlag): void => {
      delete overrides[flag];
      writeOverrides(overrides);
      notify(flag, getDefault(flag));
    },
    resetAll: (): void => {
      overrides = {};
      writeOverrides(overrides);
      (Object.keys(FEATURE_FLAGS) as FeatureFlag[]).forEach(flag => notify(flag, getDefault(flag)));
    },
    getAll: (): Record<FeatureFlag, boolean> => {
      const result = {} as Record<FeatureFlag, boolean>;
      for (const flag of Object.keys(FEATURE_FLAGS) as FeatureFlag[]) {
        result[flag] = isEnabled(flag);
      }
      return result;
    },
    subscribe: (flag: FeatureFlag, callback: (enabled: boolean) => void): (() => void) => {
      let flagListeners = listeners.get(flag);
      if (!flagListeners) {
        flagListeners = new Set();
        listeners.set(flag, flagListeners);
      }
      flagListeners.add(callback);
      return () => {
        flagListeners.delete(callback);
      };
    },
  };
};

export const featureFlags = createFeatureFlagsService();

export const isFeatureEnabled = (flag: FeatureFlag): boolean => featureFlags.isEnabled(flag);
