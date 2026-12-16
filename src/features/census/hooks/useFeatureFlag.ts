import { useCallback, useSyncExternalStore } from 'react';
import { featureFlags, type FeatureFlag } from '@/features/census/services/featureFlags';

export const useFeatureFlag = (flag: FeatureFlag): boolean => {
  const subscribe = useCallback(
    (notify: () => void) => featureFlags.subscribe(flag, notify),
    [flag]
  );
  return useSyncExternalStore(subscribe, () => featureFlags.isEnabled(flag));
};
