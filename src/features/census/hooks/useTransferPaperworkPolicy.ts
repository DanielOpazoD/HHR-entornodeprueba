import { useContext, useEffect, useState } from 'react';
import { AuthContext } from '@/context/AuthContext';
import { getActiveHospitalId } from '@/constants/firestorePaths';
import {
  EMPTY_TRANSFER_PAPERWORK_POLICY,
  saveTransferPaperworkPolicy,
  subscribeTransferPaperworkPolicy,
  type TransferPaperworkPolicySnapshot,
} from '@/features/census/services/transfer-paperwork/policyStore';
import { useLatestRef } from '@/hooks/useLatestRef';
import type { TransferPaperworkConfiguration } from '@/features/census/services/transfer-paperwork/configuration';

interface PolicyState extends TransferPaperworkPolicySnapshot {
  scope: string;
  status: 'loading' | 'ready' | 'error';
  error?: string;
}

export const useTransferPaperworkPolicy = (enabled = true) => {
  const auth = useContext(AuthContext);
  const authorized = auth?.isAuthorizedSession === true;
  const role = auth?.role;
  const uid = auth?.authorizedUser?.uid ?? auth?.currentUser?.uid;
  const hospitalId = getActiveHospitalId();
  const scope = JSON.stringify([enabled, hospitalId, authorized, role, uid]);
  const scopeRef = useLatestRef(scope);
  const [viewScope, setViewScope] = useState(scope);
  const [current, setCurrent] = useState<PolicyState>();
  if (viewScope !== scope) {
    setViewScope(scope);
    setCurrent(undefined);
  }
  const state: PolicyState =
    current?.scope === scope
      ? current
      : { ...EMPTY_TRANSFER_PAPERWORK_POLICY, scope, status: enabled ? 'loading' : 'ready' };

  useEffect(() => {
    if (!enabled || !authorized || !uid) return;
    return subscribeTransferPaperworkPolicy(
      hospitalId,
      { authorized, role, uid },
      snapshot => {
        if (scopeRef.current === scope) {
          setCurrent({ ...snapshot, scope, status: 'ready' });
        }
      },
      () => {
        if (scopeRef.current === scope) {
          setCurrent(previous => ({
            ...(previous?.scope === scope ? previous : EMPTY_TRANSFER_PAPERWORK_POLICY),
            scope,
            status: 'error',
            error: 'No se pudo confirmar la configuración institucional de los formularios.',
          }));
        }
      }
    );
  }, [enabled, hospitalId, authorized, role, uid, scope, scopeRef]);

  const save = async (
    policy: TransferPaperworkConfiguration,
    expectedRevision: number
  ): Promise<number> => {
    if (!enabled) throw new Error('La configuración de formularios está deshabilitada.');
    const snapshot = await saveTransferPaperworkPolicy(
      hospitalId,
      { authorized, role, uid },
      policy,
      expectedRevision
    );
    if (scopeRef.current === scope) {
      setCurrent(previous =>
        previous?.scope === scope && previous.revision > snapshot.revision
          ? previous
          : { ...snapshot, scope, status: 'ready' }
      );
    }
    return snapshot.revision;
  };

  return {
    policy: state.policy,
    revision: state.revision,
    status: state.status,
    error: state.error,
    save,
  };
};
