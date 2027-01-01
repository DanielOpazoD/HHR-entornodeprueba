import { useSyncExternalStore } from 'react';
import { useAuth } from '@/context/AuthContext';
import {
  isActiveFeatureEnabledForRole,
  type ActiveFeatureKey,
  type ActiveFeaturesPolicy,
} from '@/shared/access/activeFeaturesPolicy';
import {
  getActiveFeaturesPolicySnapshot,
  subscribeActiveFeaturesPolicyStore,
} from '@/services/storage/activeFeaturesStore';

export const useActiveFeaturesPolicy = (): ActiveFeaturesPolicy =>
  useSyncExternalStore(
    subscribeActiveFeaturesPolicyStore,
    getActiveFeaturesPolicySnapshot,
    getActiveFeaturesPolicySnapshot
  );

export const useActiveFeature = (featureKey: ActiveFeatureKey): boolean => {
  const { role } = useAuth();
  const policy = useActiveFeaturesPolicy();
  return isActiveFeatureEnabledForRole(policy, featureKey, role);
};
