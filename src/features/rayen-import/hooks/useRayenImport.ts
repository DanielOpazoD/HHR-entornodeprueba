import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import { resolveRayenPolicyBlockMessage, useRayenImportMode } from './useRayenImportMode';
import { INITIAL_RAYEN_IMPORT_STATE, visibleErrorTechnicalDetail } from './rayenImportState';
import { INITIAL_RAYEN_SYNC_EXECUTION_STATE } from './rayenSyncExecutionState';
import type { RayenImportEngineValue } from './useRayenImportEngine';

const LazyRayenImportEngineHost = lazyWithRetry(() =>
  import('./RayenImportEngineHost').then(module => ({
    default: module.RayenImportEngineHost,
  }))
);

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
};

/**
 * Lightweight toolbar coordinator for Rayen import.
 * Subscribes to global import policy and auth role on mount without pulling the
 * heavy capture/diff/clinicalFill engine until the first interactive sync, staffing
 * review, recovery retry, or day-bootstrap auto-start occurs.
 */
export const useRayenImport = (selectedCensusDate?: string): UseRayenImportReturn => {
  const { policy, mode, status: policyStatus } = useRayenImportMode();
  const { role } = useAuth();
  const isAdmin = isAdminAppRole(role);

  const [engineActivated, setEngineActivated] = useState(false);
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

  const handleEngineError = useCallback((error: unknown) => {
    setEngineActivated(false);
    setEngineLoadError('Recarga la página y vuelve a sincronizar.');
    const pending = waitersRef.current.splice(0);
    for (const waiter of pending) waiter.reject(error);
  }, []);

  useEffect(() => {
    const waiters = waitersRef.current;
    return () => {
      const pending = waiters.splice(0);
      for (const waiter of pending) {
        waiter.reject(new Error('Rayen import toolbar unmounted before engine loaded.'));
      }
    };
  }, []);

  const ensureEngine = useCallback((): Promise<RayenImportEngineValue> => {
    if (engineRef.current) return Promise.resolve(engineRef.current);
    setEngineLoadError(null);
    setEngineActivated(true);
    return new Promise<RayenImportEngineValue>((resolve, reject) => {
      waitersRef.current.push({ resolve, reject });
    });
  }, []);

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

  const retryClinicalFill = useCallback<RayenImportEngineValue['retryClinicalFill']>(
    async (...args) => {
      try {
        const engine = await ensureEngine();
        await engine.retryClinicalFill(...args);
      } catch {
        // Error surfaced through engineLoadError state.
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
    if (!engineActivated) return null;
    return React.createElement(
      EngineHostErrorBoundary,
      { onError: handleEngineError },
      React.createElement(
        React.Suspense,
        { fallback: null },
        React.createElement(LazyRayenImportEngineHost, {
          selectedDate: selectedCensusDate,
          policy,
          policyStatus,
          onEngineReady: handleEngineReady,
        })
      )
    );
  }, [
    engineActivated,
    handleEngineError,
    handleEngineReady,
    policy,
    policyStatus,
    selectedCensusDate,
  ]);

  return useMemo<UseRayenImportReturn>(() => {
    if (engineValue) {
      return { ...engineValue, engineHost };
    }
    const idleState = engineLoadError
      ? { ...INITIAL_RAYEN_IMPORT_STATE, error: engineLoadError }
      : INITIAL_RAYEN_IMPORT_STATE;
    return {
      mode,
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
      retryClinicalFill,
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
    retryClinicalFill,
    previewSnapshot,
    confirm,
    cancel,
    confirmStaffingProposal,
    dismissStaffingProposal,
  ]);
};
