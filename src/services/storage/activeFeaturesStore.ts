/**
 * Lightweight synchronous localStorage-backed store for hospital active-feature stages.
 * Keeps zero Firebase imports so App bootstrap and Census startup pay zero bundle or I/O cost.
 */
import {
  ACTIVE_FEATURES_POLICY_SCHEMA_VERSION,
  DEFAULT_ACTIVE_FEATURES_POLICY,
  areActiveFeatureStagesEqual,
  normalizeActiveFeaturesPolicy,
  type ActiveFeaturesPolicy,
} from '@/shared/access/activeFeaturesPolicy';

export const ACTIVE_FEATURES_STORAGE_KEY = 'hhr:active-features:v1';

const listeners = new Set<() => void>();

const readStoredPolicy = (): ActiveFeaturesPolicy => {
  if (typeof window === 'undefined' || !window.localStorage) {
    return DEFAULT_ACTIVE_FEATURES_POLICY;
  }
  try {
    const raw = window.localStorage.getItem(ACTIVE_FEATURES_STORAGE_KEY);
    if (!raw) return DEFAULT_ACTIVE_FEATURES_POLICY;
    return normalizeActiveFeaturesPolicy(JSON.parse(raw));
  } catch {
    return DEFAULT_ACTIVE_FEATURES_POLICY;
  }
};

let currentPolicy: ActiveFeaturesPolicy = readStoredPolicy();

const writeStoredPolicy = (policy: ActiveFeaturesPolicy): void => {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(
      ACTIVE_FEATURES_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: ACTIVE_FEATURES_POLICY_SCHEMA_VERSION,
        revision: policy.revision,
        features: policy.features,
      })
    );
  } catch {
    // Ignore restricted storage contexts (private mode / quota).
  }
};

const notifyListeners = (): void => {
  listeners.forEach(listener => listener());
};

export const getActiveFeaturesPolicySnapshot = (): ActiveFeaturesPolicy => currentPolicy;

export const applyActiveFeaturesPolicySnapshot = (
  next: ActiveFeaturesPolicy,
  options: { persist?: boolean } = {}
): ActiveFeaturesPolicy => {
  const normalized = normalizeActiveFeaturesPolicy(next);
  const unchanged =
    normalized.revision === currentPolicy.revision &&
    areActiveFeatureStagesEqual(normalized.features, currentPolicy.features);
  if (unchanged) return currentPolicy;
  currentPolicy = normalized;
  if (options.persist !== false) {
    writeStoredPolicy(normalized);
  }
  notifyListeners();
  return currentPolicy;
};

export const subscribeActiveFeaturesPolicyStore = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Re-reads localStorage or installs an explicit policy snapshot in tests. */
export const resetActiveFeaturesPolicyStoreForTests = (
  next?: ActiveFeaturesPolicy
): ActiveFeaturesPolicy => {
  currentPolicy = next ? normalizeActiveFeaturesPolicy(next) : readStoredPolicy();
  notifyListeners();
  return currentPolicy;
};
