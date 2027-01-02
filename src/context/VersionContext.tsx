import React, {
  createContext,
  useContext,
  useState,
  useCallback,
  useMemo,
  ReactNode,
  useEffect,
  useRef,
  useSyncExternalStore,
} from 'react';
import { CURRENT_SCHEMA_VERSION } from '@/constants/version';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import { scheduleWhenIdle } from '@/shared/runtime/deferredIdleSchedule';
import {
  getAvailableBuildUpdate,
  subscribeAvailableBuildUpdate,
  type AvailableBuildUpdate,
} from '@/shared/runtime/appBuildUpdateSignal';
import { applyAvailableAppUpdate } from '@/services/config/clientBootstrapRecovery';
import { createScopedLogger } from '@/services/utils/loggerScope';
import {
  assessRemoteRuntimeContract,
  fetchRemoteRuntimeContract,
  type RemoteRuntimeContract,
} from '@/services/config/runtimeContractClient';

type VersionUpdateReason =
  'current' | 'new_build_available' | 'runtime_contract_mismatch' | 'schema_ahead_of_client';

// Passive interval raised to 30 min because useVersionCheck already probes /version.json
// every 5 min on idle, while mount/focus/visibility/online still revalidate the contract.
const RUNTIME_CONTRACT_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const RUNTIME_CONTRACT_PASSIVE_RECHECK_COOLDOWN_MS = 60 * 1000;
const APPLY_UPDATE_RESET_MS = 1_500;

export interface VersionContextType {
  isOutdated: boolean;
  appVersion: number;
  remoteVersion: number | null;
  updateReason: VersionUpdateReason;
  runtimeContract: RemoteRuntimeContract | null;
  availableBuildUpdate: AvailableBuildUpdate | null;
  isApplyingBuildUpdate: boolean;
  checkVersion: (remoteVersion: number) => void;
  checkRuntimeContract: () => Promise<void>;
  dismissBuildUpdate: () => void;
  applyBuildUpdate: () => Promise<void>;
  forceUpdate: () => void;
}

const buildUpdateDismissKey = (update: AvailableBuildUpdate | null): string | null =>
  update ? `${update.serverVersion ?? 'unknown'}:${update.reason}` : null;

export const VersionContext = createContext<VersionContextType | undefined>(undefined);
const versionLogger = createScopedLogger('VersionContext');

export const VersionProvider: React.FC<{
  children: ReactNode;
  deferInitialCheck?: boolean;
  enableRuntimeContractCheck?: boolean;
}> = ({ children, deferInitialCheck = false, enableRuntimeContractCheck = true }) => {
  const [isOutdated, setIsOutdated] = useState(false);
  const [remoteVersion, setRemoteVersion] = useState<number | null>(null);
  const [runtimeContract, setRuntimeContract] = useState<RemoteRuntimeContract | null>(null);
  const [updateReason, setUpdateReason] = useState<VersionUpdateReason>('current');
  const rawBuildUpdate = useSyncExternalStore(
    subscribeAvailableBuildUpdate,
    getAvailableBuildUpdate,
    () => null
  );
  const [dismissedUpdateKey, setDismissedUpdateKey] = useState<string | null>(null);
  const [isApplyingBuildUpdate, setIsApplyingBuildUpdate] = useState(false);
  const mounted = useRef(true);
  const applyingBuildUpdateRef = useRef(false);
  const applyResetTimerRef = useRef<number | null>(null);
  const schemaAhead = useRef(false);
  const checkInFlight = useRef<Promise<void> | null>(null);
  const checkController = useRef<AbortController | null>(null);
  const lastCompletedCheckAt = useRef<number>(0);

  const checkVersion = useCallback((remoteVersionValue: number) => {
    if (remoteVersionValue > CURRENT_SCHEMA_VERSION) {
      versionLogger.error('App version mismatch detected', {
        localVersion: CURRENT_SCHEMA_VERSION,
        remoteVersion: remoteVersionValue,
      });
      schemaAhead.current = true;
      setIsOutdated(true);
      setRemoteVersion(previous => Math.max(previous ?? 0, remoteVersionValue));
      setUpdateReason('schema_ahead_of_client');
    }
  }, []);

  const checkRuntimeContract = useCallback((): Promise<void> => {
    if (!mounted.current) return Promise.resolve();
    if (checkInFlight.current) return checkInFlight.current;

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    checkController.current = controller;

    return (checkInFlight.current = Promise.resolve()
      .then(async () => {
        if (!mounted.current) return;
        try {
          const contract = await fetchRemoteRuntimeContract(
            controller ? { signal: controller.signal } : undefined
          );
          if (!mounted.current || !contract) return;
          lastCompletedCheckAt.current = Date.now();

          setRuntimeContract(previous =>
            previous &&
            previous.backendRuntimeContractVersion === contract.backendRuntimeContractVersion &&
            previous.minSupportedClientRuntimeContractVersion ===
              contract.minSupportedClientRuntimeContractVersion &&
            previous.supportedSchemaVersion === contract.supportedSchemaVersion &&
            previous.legacySchemaFloorVersion === contract.legacySchemaFloorVersion
              ? previous
              : contract
          );
          const assessment = assessRemoteRuntimeContract(contract);
          if (!assessment.ok) {
            setIsOutdated(true);
            setUpdateReason(
              assessment.disposition === 'runtime_contract_mismatch'
                ? 'runtime_contract_mismatch'
                : 'schema_ahead_of_client'
            );
            if (assessment.disposition === 'schema_ahead_of_client') {
              schemaAhead.current = true;
              setRemoteVersion(previous =>
                Math.max(previous ?? 0, contract.supportedSchemaVersion)
              );
            }
            versionLogger.error('Runtime contract mismatch detected', {
              localVersion: CURRENT_SCHEMA_VERSION,
              contract,
              disposition: assessment.disposition,
            });
            return;
          }

          setIsOutdated(schemaAhead.current);
          setUpdateReason(schemaAhead.current ? 'schema_ahead_of_client' : 'current');
        } catch (error) {
          if (mounted.current) versionLogger.warn('Runtime contract check failed', error);
        }
      })
      .finally(() => {
        if (checkController.current === controller) {
          checkController.current = null;
        }
        checkInFlight.current = null;
      }));
  }, []);

  const currentUpdateKey = buildUpdateDismissKey(rawBuildUpdate);
  const availableBuildUpdate =
    rawBuildUpdate && currentUpdateKey !== dismissedUpdateKey ? rawBuildUpdate : null;

  const dismissBuildUpdate = useCallback(() => {
    const key = buildUpdateDismissKey(getAvailableBuildUpdate());
    if (key) {
      setDismissedUpdateKey(key);
    }
  }, []);

  const applyBuildUpdate = useCallback(async () => {
    if (applyingBuildUpdateRef.current) return;
    applyingBuildUpdateRef.current = true;
    setIsApplyingBuildUpdate(true);
    if (applyResetTimerRef.current !== null) {
      window.clearTimeout(applyResetTimerRef.current);
      applyResetTimerRef.current = null;
    }
    try {
      const reloaded = await applyAvailableAppUpdate();
      if (!mounted.current) return;
      if (!reloaded) {
        applyingBuildUpdateRef.current = false;
        setIsApplyingBuildUpdate(false);
        return;
      }
      // If a beforeunload confirmation lets the user cancel navigation and stay on the page,
      // recover the button and dismiss action instead of leaving the banner stuck busy.
      applyResetTimerRef.current = window.setTimeout(() => {
        applyResetTimerRef.current = null;
        applyingBuildUpdateRef.current = false;
        if (mounted.current) {
          setIsApplyingBuildUpdate(false);
        }
      }, APPLY_UPDATE_RESET_MS);
    } catch (error) {
      versionLogger.warn('Manual app update failed; falling back to reload', error);
      defaultBrowserWindowRuntime.reload();
      if (mounted.current) {
        applyingBuildUpdateRef.current = false;
        setIsApplyingBuildUpdate(false);
      }
    }
  }, []);

  const forceUpdate = useCallback(() => {
    void applyAvailableAppUpdate()
      .then(reloaded => {
        if (!reloaded) {
          defaultBrowserWindowRuntime.reload();
        }
      })
      .catch(() => {
        defaultBrowserWindowRuntime.reload();
      });
  }, []);

  useEffect(() => {
    mounted.current = true;
    if (!enableRuntimeContractCheck) {
      return () => {
        mounted.current = false;
        applyingBuildUpdateRef.current = false;
        if (applyResetTimerRef.current !== null) {
          window.clearTimeout(applyResetTimerRef.current);
          applyResetTimerRef.current = null;
        }
      };
    }
    const cancelInitialCheck = deferInitialCheck
      ? scheduleWhenIdle(() => {
          void checkRuntimeContract();
        }, 2_000)
      : (() => {
          void checkRuntimeContract();
          return () => undefined;
        })();
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void checkRuntimeContract();
    }, RUNTIME_CONTRACT_CHECK_INTERVAL_MS);

    const checkRuntimeContractOnResume = () => {
      if (
        lastCompletedCheckAt.current > 0 &&
        Date.now() - lastCompletedCheckAt.current < RUNTIME_CONTRACT_PASSIVE_RECHECK_COOLDOWN_MS
      ) {
        return;
      }
      void checkRuntimeContract();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        checkRuntimeContractOnResume();
      }
    };

    window.addEventListener('focus', checkRuntimeContractOnResume);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      mounted.current = false;
      applyingBuildUpdateRef.current = false;
      if (applyResetTimerRef.current !== null) {
        window.clearTimeout(applyResetTimerRef.current);
        applyResetTimerRef.current = null;
      }
      cancelInitialCheck();
      checkController.current?.abort();
      checkController.current = null;
      window.clearInterval(interval);
      window.removeEventListener('focus', checkRuntimeContractOnResume);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [checkRuntimeContract, deferInitialCheck, enableRuntimeContractCheck]);

  const contextValue = useMemo<VersionContextType>(
    () => ({
      isOutdated,
      appVersion: CURRENT_SCHEMA_VERSION,
      remoteVersion,
      updateReason,
      runtimeContract,
      availableBuildUpdate,
      isApplyingBuildUpdate,
      checkVersion,
      checkRuntimeContract,
      dismissBuildUpdate,
      applyBuildUpdate,
      forceUpdate,
    }),
    [
      isOutdated,
      remoteVersion,
      updateReason,
      runtimeContract,
      availableBuildUpdate,
      isApplyingBuildUpdate,
      checkVersion,
      checkRuntimeContract,
      dismissBuildUpdate,
      applyBuildUpdate,
      forceUpdate,
    ]
  );

  return <VersionContext.Provider value={contextValue}>{children}</VersionContext.Provider>;
};

export const useVersion = () => {
  const context = useContext(VersionContext);
  if (!context) {
    throw new Error('useVersion must be used within a VersionProvider');
  }
  return context;
};
