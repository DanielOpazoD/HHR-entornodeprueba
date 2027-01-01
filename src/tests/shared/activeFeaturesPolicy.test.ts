// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_ACTIVE_FEATURES_POLICY,
  isActiveFeatureEnabledForRole,
  normalizeActiveFeaturesPolicy,
} from '@/shared/access/activeFeaturesPolicy';
import {
  ACTIVE_FEATURES_STORAGE_KEY,
  applyActiveFeaturesPolicySnapshot,
  getActiveFeaturesPolicySnapshot,
  resetActiveFeaturesPolicyStoreForTests,
} from '@/services/storage/activeFeaturesStore';

afterEach(() => {
  window.localStorage.removeItem(ACTIVE_FEATURES_STORAGE_KEY);
  resetActiveFeaturesPolicyStoreForTests(DEFAULT_ACTIVE_FEATURES_POLICY);
});

describe('activeFeaturesPolicy', () => {
  it('defaults hidden modules safely and keeps transferPaperwork active', () => {
    const policy = normalizeActiveFeaturesPolicy(null);
    expect(policy.features).toEqual({
      clinicalExplorer: 'hidden',
      documentScanner: 'hidden',
      woundCare: 'hidden',
      transferPaperwork: 'active',
    });
    expect(isActiveFeatureEnabledForRole(policy, 'clinicalExplorer', 'admin')).toBe(false);
    expect(isActiveFeatureEnabledForRole(policy, 'documentScanner', 'admin')).toBe(false);
    expect(isActiveFeatureEnabledForRole(policy, 'woundCare', 'admin')).toBe(false);
    expect(isActiveFeatureEnabledForRole(policy, 'transferPaperwork', 'nurse_hospital')).toBe(true);
  });

  it('enforces the hidden -> admin -> active promotion ladder by role', () => {
    const policy = normalizeActiveFeaturesPolicy({
      schemaVersion: 1,
      revision: 3,
      features: {
        clinicalExplorer: 'admin',
        documentScanner: 'active',
        woundCare: 'admin',
        transferPaperwork: 'hidden',
      },
    });
    expect(isActiveFeatureEnabledForRole(policy, 'clinicalExplorer', 'admin')).toBe(true);
    expect(isActiveFeatureEnabledForRole(policy, 'clinicalExplorer', 'nurse_hospital')).toBe(false);
    expect(isActiveFeatureEnabledForRole(policy, 'clinicalExplorer', 'doctor_urgency')).toBe(false);
    expect(isActiveFeatureEnabledForRole(policy, 'documentScanner', 'nurse_hospital')).toBe(true);
    expect(isActiveFeatureEnabledForRole(policy, 'woundCare', 'admin')).toBe(true);
    expect(isActiveFeatureEnabledForRole(policy, 'woundCare', 'nurse_hospital')).toBe(false);
    expect(isActiveFeatureEnabledForRole(policy, 'transferPaperwork', 'admin')).toBe(false);
  });

  it('falls back to defaults on invalid stage strings and persists validated updates', () => {
    const normalized = normalizeActiveFeaturesPolicy({
      revision: 2,
      features: {
        clinicalExplorer: 'invalid_stage',
        documentScanner: 'admin',
      },
    });
    expect(normalized.features).toEqual({
      clinicalExplorer: 'hidden',
      documentScanner: 'admin',
      woundCare: 'hidden',
      transferPaperwork: 'active',
    });

    applyActiveFeaturesPolicySnapshot(normalized);
    expect(getActiveFeaturesPolicySnapshot().revision).toBe(2);
    expect(JSON.parse(window.localStorage.getItem(ACTIVE_FEATURES_STORAGE_KEY) || '{}')).toEqual({
      schemaVersion: 1,
      revision: 2,
      features: normalized.features,
    });
  });
});
