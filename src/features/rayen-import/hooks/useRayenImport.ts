import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { useAuth } from '@/context/AuthContext';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import { resolveRayenPolicyBlockMessage, useRayenImportMode } from './useRayenImportMode';
import { INITIAL_RAYEN_IMPORT_STATE, visibleErrorTechnicalDetail } from './rayenImportState';
import { INITIAL_RAYEN_SYNC_EXECUTION_STATE } from './rayenSyncExecutionState';
import type { RayenImportEngineValue } from './useRayenImportEngine';

const loadEngine = () => import('./RayenImportEngineHost');
// Only fetch the module. Mounting it and reading patient data require an explicit action.
const preloadEngine = () => void loadEngine().catch(() => undefined);

class EngineHostErrorBoundary extends React.Component<
  { onError: (error: unknown) => void; children?: React.ReactNode },
  { hasError: boolean }
> {
  override state = { hasError: false };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  override componentDidCatch(error: unknown): void {
    this.props.onError(error);
  }

  override render(): React.ReactNode {
    return this.state.hasError ? null : this.props.children;
  }
}

type EngineWaiter = {
  resolve: (engine: RayenImportEngineValue) => void;
  reject: (error: unknown) => void;
};

export type UseRayenImportReturn = RayenImportEngineValue & {
  engineHost?: React.ReactNode;
  preloadEngine?: () => void;
  engineLoadFailed?: boolean;
};

/**
 * Lightweight toolbar coordinator for Rayen import.
 * Pointer or keyboard intent can preload code. Only sync, staffing review,
 * recovery or day bootstrap activates the engine.
 */
export const useRayenImport = (selectedCensusDate?: string): UseRayenImportReturn => {
  const { policy, mode, status: policyStatus } = useRayenImportMode();
  const { role } = useAuth();
  const isAdmin = isAdminAppRole(role);

  const [host, setHost] = useState<typeof import('./RayenImportEngineHost') | null>(null);
  const [engineValue, setEngineValue] = useState<RayenImportEngineValue | null>(null);
  const [engineLoadError, setEngineLoadError] = useState<string | null>(null);
  const engineRef = useRef<RayenImportEngineValue | null>(null);
  const waitersRef = useRef<EngineWaiter[]>([]);

  const handleEngineReady = useCallback((value: RayenImportEngineValue) => {
    engineRef.current = value;
    setEngineValue(value);
    setEngineLoadError(null);
    const pending = waitersRef.current.splice(0);
    for (const waiter of pending) waiter.resolve(value);
  }, []);

  const rejectPending = useCallback((error: unknown) => {
    for (const waiter of waitersRef.current.splice(0)) waiter.reject(error);
  }, []);

  const handleEngineError = useCallback(
    (error: unknown) => {
      engineRef.current = null;
      setEngineValue(null);
      setHost(null);
      setEngineLoadError(
        'Revisa la conexión y vuelve a intentarlo. Si el problema continúa, guarda los cambios y recarga la página.'
      );
      rejectPending(error);
    },
    [rejectPending]
  );

  useLayoutEffect(
    () => () => rejectPending(new Error('The requested census is no longer open.')),
    [selectedCensusDate, rejectPending]
  );

  const ensureEngine = useCallback(async (): Promise<RayenImportEngineValue> => {
    if (engineRef.current) return engineRef.current;
    const session = guardAuthoringSession();
    const engine = await new Promise<RayenImportEngineValue>((resolve, reject) => {
      const waiter = { resolve, reject };
      const waiters = waitersRef.current;
      if (waiters.push(waiter) > 1) return;
      setEngineLoadError(null);
      // A headless host must settle the callers even if the chunk fails. A visual
      // Suspense fallback cannot signal readiness or release the census edit guard.
      void loadEngine().then(
        module => {
          if (waiters[0] !== waiter) return;
          if (!session.isCurrent()) return rejectPending(new Error('Session changed.'));
          setHost(module);
        },
        error => {
          if (waiters[0] !== waiter) return;
          if (!session.isCurrent()) return rejectPending(error);
          handleEngineError(error);
        }
      );
    });
    session.check();
    return engine;
  }, [handleEngineError, rejectPending]);

  const triggerImport = useCallback<RayenImportEngineValue['triggerImport']>(
    async (health, ...rest) => {
      // Avoid downloading the heavy sync engine when preflight already proved Eloísa is disconnected.
      if (!engineRef.current && !health.canSync) {
        setEngineLoadError(null);
        return 'blocked';
      }
      try {
        const engine = await ensureEngine();
        return await engine.triggerImport(health, ...rest);
      } catch {
        return 'blocked';
      }
    },
    [ensureEngine]
  );

  const refreshStaffingProposal = useCallback<RayenImportEngineValue['refreshStaffingProposal']>(
    async (...args) => {
      try {
        const engine = await ensureEngine();
        return await engine.refreshStaffingProposal(...args);
      } catch {
        return null;
      }
    },
    [ensureEngine]
  );

  const previewSnapshot = useCallback<RayenImportEngineValue['previewSnapshot']>(
    async (...args) => {
      const engine = await ensureEngine();
      return await engine.previewSnapshot(...args);
    },
    [ensureEngine]
  );

  const confirm = useCallback<RayenImportEngineValue['confirm']>(async (...args) => {
    if (!engineRef.current) return;
    return await engineRef.current.confirm(...args);
  }, []);

  const cancel = useCallback<RayenImportEngineValue['cancel']>(() => {
    engineRef.current?.cancel();
  }, []);

  const confirmStaffingProposal = useCallback<RayenImportEngineValue['confirmStaffingProposal']>(
    async (...args) => {
      if (!engineRef.current) return false;
      return await engineRef.current.confirmStaffingProposal(...args);
    },
    []
  );

  const dismissStaffingProposal = useCallback<
    RayenImportEngineValue['dismissStaffingProposal']
  >(() => {
    engineRef.current?.dismissStaffingProposal();
  }, []);

  const engineHost = useMemo<React.ReactNode>(() => {
    if (!host) return null;
    return React.createElement(
      EngineHostErrorBoundary,
      { onError: handleEngineError },
      React.createElement(host.RayenImportEngineHost, {
        selectedDate: selectedCensusDate,
        policy,
        policyStatus,
        onEngineReady: handleEngineReady,
      })
    );
  }, [host, handleEngineError, handleEngineReady, policy, policyStatus, selectedCensusDate]);

  return useMemo<UseRayenImportReturn>(() => {
    if (engineValue) {
      return { ...engineValue, engineHost };
    }
    const idleState = engineLoadError
      ? { ...INITIAL_RAYEN_IMPORT_STATE, error: engineLoadError }
      : INITIAL_RAYEN_IMPORT_STATE;
    return {
      mode,
      preloadEngine,
      engineLoadFailed: Boolean(engineLoadError),
      policyStatus,
      policyBlockReason: resolveRayenPolicyBlockMessage(policyStatus),
      execution: INITIAL_RAYEN_SYNC_EXECUTION_STATE,
      diff: idleState.diff,
      isPreviewOpen: false,
      result: idleState.result,
      error: idleState.error,
      errorTechnicalDetail: visibleErrorTechnicalDetail(idleState, isAdmin),
      isAdmin,
      staffingProposal: null,
      isStaffingProposalBusy: false,
      staffingProposalError: null,
      refreshStaffingProposal,
      triggerImport,
      previewSnapshot,
      confirm,
      cancel,
      confirmStaffingProposal,
      dismissStaffingProposal,
      engineHost,
    };
  }, [
    engineValue,
    engineHost,
    engineLoadError,
    mode,
    policyStatus,
    isAdmin,
    refreshStaffingProposal,
    triggerImport,
    previewSnapshot,
    confirm,
    cancel,
    confirmStaffingProposal,
    dismissStaffingProposal,
  ]);
};
