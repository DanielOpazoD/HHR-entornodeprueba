import { useEffect } from 'react';
import type { AuthContextType } from '@/context/AuthContext';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import { scheduleWhenIdle } from '@/shared/runtime/deferredIdleSchedule';
import {
  pushEloisaExtensionPolicyToBridge,
  readLocalAdminPilotPreference,
  subscribeToEloisaExtensionPolicy,
} from '@/services/storage/eloisaExtensionPolicyService';

/**
 * Keeps the local Eloísa Chrome extension synchronized with the hospital's Firestore policy
 * whenever an authorized HHR session is open (deferred to idle so census first paint stays untouched).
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
      unsubscribe = subscribeToEloisaExtensionPolicy(policy => {
        if (disposed) return;
        pushEloisaExtensionPolicyToBridge(policy, {
          isAdmin,
          adminPilotAllOn: isAdmin && readLocalAdminPilotPreference(),
        });
      });
    }, 1500);

    return () => {
      disposed = true;
      cancelIdle();
      unsubscribe();
    };
  }, [uid, isAdmin]);
}
