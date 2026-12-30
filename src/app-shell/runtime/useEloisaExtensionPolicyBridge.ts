import { useEffect } from 'react';
import type { AuthContextType } from '@/context/AuthContext';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import { scheduleWhenIdle } from '@/shared/runtime/deferredIdleSchedule';

/**
 * Keeps the local Eloísa Chrome extension synchronized with the hospital's Firestore policy
 * whenever an authorized HHR session is open (deferred to idle + dynamically imported so census
 * first paint and chunk graph stay completely unaffected).
 */
export function useEloisaExtensionPolicyBridge(auth: AuthContextType): void {
  const uid = auth.isAuthorizedSession ? auth.authorizedUser?.uid : undefined;
  const isAdmin = Boolean(uid && isAdminAppRole(auth.role));

  useEffect(() => {
    if (!uid) return;
    let unsubscribe = () => {};
    let disposed = false;

    const cancelIdle = scheduleWhenIdle(() => {
      if (disposed) return;
      void import('@/services/storage/eloisaExtensionPolicyService')
        .then(mod => {
          if (disposed) return;
          unsubscribe = mod.subscribeToEloisaExtensionPolicy(policy => {
            if (disposed) return;
            mod.pushEloisaExtensionPolicyToBridge(policy, {
              isAdmin,
              adminPilotAllOn: isAdmin && mod.readLocalAdminPilotPreference(),
            });
          });
        })
        .catch(() => {
          /* Ignore transient chunk-load issues on idle background bridge. */
        });
    }, 1500);

    return () => {
      disposed = true;
      cancelIdle();
      unsubscribe();
    };
  }, [uid, isAdmin]);
}
