import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { sessionEpochGuard } from '@/services/session/sessionStorageTransition';
import { scheduleWhenIdle } from '@/shared/runtime/deferredIdleSchedule';
import { markChunkLoadUpdateSuspected } from '@/shared/runtime/appBuildUpdateSignal';
import { recordOperationalOutcome } from '@/services/observability/operationalTelemetryOutcomeRecorder';
import { isChunkLoadError } from '@/utils/chunkLoadError';

const shouldCheckArchiveStatus = (currentDateString: string, currentModule: string): boolean =>
  Boolean(currentDateString) && (currentModule === 'CENSUS' || currentModule === 'NURSING_HANDOFF');

const loadBackupStorageUseCases = () =>
  import('@/application/backup-export/backupExportStorageUseCases');
const loadBackupLookupOutcomePresenter = () =>
  import('@/hooks/controllers/backupStorageOutcomeController').then(
    module => module.presentBackupLookupOutcome
  );

interface UseBackupArchiveStatusParams {
  currentDateString: string;
  currentModule: string;
  selectedShift: 'day' | 'night';
  canVerifyArchiveStatus: boolean;
  warning: (title: string, message?: string) => void;
  error: (title: string, message?: string) => void;
}

export const useBackupArchiveStatus = ({
  currentDateString,
  currentModule,
  selectedShift,
  canVerifyArchiveStatus,
  warning,
  error,
}: UseBackupArchiveStatusParams) => {
  const epoch = useSessionEpoch();
  const pendingLookup = useRef<symbol | null>(null);
  const shift = currentModule === 'NURSING_HANDOFF' ? selectedShift : undefined;
  const archiveStatusKey = `${epoch}|${currentDateString}|${currentModule}|${shift ?? ''}|${canVerifyArchiveStatus ? '1' : '0'}`;
  const [archivedKey, setArchivedKey] = useState<string | null>(null);
  const isArchived = archivedKey === archiveStatusKey;
  const setIsArchived = useCallback(
    (nextIsArchived: boolean) => {
      // A completed write supersedes any earlier background lookup.
      pendingLookup.current = null;
      setArchivedKey(nextIsArchived ? archiveStatusKey : null);
    },
    [archiveStatusKey]
  );

  useLayoutEffect(() => {
    if (!canVerifyArchiveStatus || !shouldCheckArchiveStatus(currentDateString, currentModule)) {
      return;
    }

    const backupType = currentModule === 'CENSUS' ? 'census' : 'handoff';
    const lookup = Symbol();
    pendingLookup.current = lookup;
    const sameSession = sessionEpochGuard(epoch);
    const stale = () => pendingLookup.current !== lookup || !sameSession();

    const waitForVisibility = () => {
      if (document.visibilityState !== 'hidden') return false;
      document.addEventListener('visibilitychange', runLookup, { once: true });
      return true;
    };
    const runLookup = async () => {
      if (stale() || waitForVisibility()) return;
      try {
        const { executeLookupBackupArchiveStatus } = await loadBackupStorageUseCases();
        if (stale() || waitForVisibility()) return;
        const outcome = await executeLookupBackupArchiveStatus({
          backupType,
          date: currentDateString,
          shift,
        });
        if (stale()) return;

        recordOperationalOutcome('backup', 'lookup_archive_status', outcome, {
          date: currentDateString,
          context: { backupType, shift },
        });
        setArchivedKey(outcome.data.lookup.exists ? archiveStatusKey : null);
        if (outcome.status === 'success') return;
        const presentBackupLookupOutcome = await loadBackupLookupOutcomePresenter();
        if (stale()) return;
        const notice = presentBackupLookupOutcome(outcome);
        // Background archive verification is opportunistic. Timeouts should stay silent and rely on
        // telemetry instead of interrupting the user when the main data flow is already healthy.
        if (notice?.channel === 'warning' && notice.state !== 'retrying') {
          warning(notice.title || 'Respaldo', notice.message);
        } else if (notice?.channel === 'error') {
          error(notice.title || 'Respaldo', notice.message);
        }
      } catch (caughtError) {
        if (stale()) return;
        if (isChunkLoadError(caughtError)) {
          markChunkLoadUpdateSuspected();
          return;
        }
        error('Verificación de respaldo fallida', 'No se pudo consultar el respaldo remoto.');
      }
    };

    const cancel = scheduleWhenIdle(() => void runLookup(), 400, 150);
    return () => {
      pendingLookup.current = null;
      cancel();
      document.removeEventListener('visibilitychange', runLookup);
    };
  }, [
    epoch,
    archiveStatusKey,
    canVerifyArchiveStatus,
    currentDateString,
    currentModule,
    error,
    shift,
    warning,
  ]);

  return {
    isArchived,
    setIsArchived,
  };
};
