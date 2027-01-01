import { useEffect } from 'react';
import type { AuthContextType } from '@/context/AuthContext';
import { scheduleWhenIdle } from '@/shared/runtime/deferredIdleSchedule';
import { isE2ELocalOnlySyncForced } from '@/shared/runtime/e2eRuntime';

/**
 * Lazily subscribes to the hospital's `settings/activeFeatures` policy once the session is
 * authenticated and the main thread is idle, keeping Census first paint and startup bundles clean.
 */
export function useActiveFeaturesSync(auth: AuthContextType): void {
  const uid = auth.isAuthorizedSession ? auth.authorizedUser?.uid : undefined;
  const isFirebaseConnected = auth.isFirebaseConnected === true;

  useEffect(() => {
    if (!uid || !isFirebaseConnected || isE2ELocalOnlySyncForced()) return;
    let unsubscribe = () => {};
    let disposed = false;

    const cancelIdle = scheduleWhenIdle(() => {
      if (disposed) return;
      void import('@/services/storage/activeFeaturesPolicyService')
        .then(mod => {
          if (disposed) return;
          unsubscribe = mod.subscribeToActiveFeaturesPolicy();
        })
        .catch(() => {
          /* Non-blocking: local cached snapshot remains active until next load. */
        });
    }, 1500);

    return () => {
      disposed = true;
      cancelIdle();
      unsubscribe();
    };
  }, [uid, isFirebaseConnected]);
}
