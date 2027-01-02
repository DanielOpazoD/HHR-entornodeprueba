import { useCallback, useEffect, useState } from 'react';
import {
  guardAuthoringSession,
  isAuthoringSessionCurrent,
  type AuthoringSession,
} from '@/services/session/authoringSession';
import { onSessionChange } from '@/services/session/sessionStorageTransition';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import {
  dismissOwnedLegacyDailyRecordTasks,
  listOwnedLegacyDailyRecordTasks,
} from '@/services/storage/sync/cudyrArchiveOutbox';
import type { SyncTask } from '@/services/storage/syncQueueTypes';

export interface LegacySyncQueueRecoveryState {
  count: number;
  downloadBackup: () => void;
  dismiss: () => Promise<void>;
}

interface LegacyRecoverySnapshot {
  session: AuthoringSession | null;
  tasks: SyncTask[];
}

const EMPTY_SNAPSHOT: LegacyRecoverySnapshot = { session: null, tasks: [] };

const triggerJsonDownload = (payload: unknown): void => {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'respaldo-ediciones-previas.json';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};

/**
 * Surfaces any pre-F4 legacy `UPDATE_DAILY_RECORD` rows owned by the active user so upgrading
 * workstations can export and dismiss them cleanly without ever crossing session boundaries.
 */
export const useLegacySyncQueueRecovery = (): LegacySyncQueueRecoveryState => {
  const [snapshot, setSnapshot] = useState<LegacyRecoverySnapshot>(EMPTY_SNAPSHOT);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      const guard = guardAuthoringSession();
      const { ownerKey } = guard.session;
      if (!ownerKey || !guard.isCurrent()) {
        if (active) setSnapshot(EMPTY_SNAPSHOT);
        return;
      }
      void listOwnedLegacyDailyRecordTasks(ownerKey)
        .then(found => {
          if (!active) return;
          if (!guard.isCurrent()) {
            setSnapshot(EMPTY_SNAPSHOT);
            return;
          }
          setSnapshot(found.length > 0 ? { session: guard.session, tasks: found } : EMPTY_SNAPSHOT);
        })
        .catch(() => {
          // empty-on-failure-allow optional-capability: legacy recovery probe is non-blocking when IndexedDB is unavailable.
          if (active) setSnapshot(EMPTY_SNAPSHOT);
        });
    };

    refresh();
    const unsubscribeSession = onSessionChange(refresh);
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === SESSION_OWNER_KEY) {
        refresh();
      }
    };
    const handleVisibility = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        refresh();
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', handleStorage);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }
    return () => {
      active = false;
      unsubscribeSession();
      if (typeof window !== 'undefined') {
        window.removeEventListener('storage', handleStorage);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, []);

  const isSnapshotCurrent =
    snapshot.session !== null && isAuthoringSessionCurrent(snapshot.session);

  const downloadBackup = useCallback(() => {
    if (!snapshot.session || !snapshot.tasks.length) return;
    if (!isAuthoringSessionCurrent(snapshot.session)) {
      setSnapshot(EMPTY_SNAPSHOT);
      return;
    }
    triggerJsonDownload({
      exportedAt: new Date().toISOString(),
      pendingLegacyEdits: snapshot.tasks.map(({ id, key, timestamp, status, payload }) => ({
        id,
        key,
        timestamp,
        status,
        payload,
      })),
    });
  }, [snapshot]);

  const dismiss = useCallback(async () => {
    if (!snapshot.session?.ownerKey || !isAuthoringSessionCurrent(snapshot.session)) {
      setSnapshot(EMPTY_SNAPSHOT);
      return;
    }
    await dismissOwnedLegacyDailyRecordTasks(snapshot.session.ownerKey);
    setSnapshot(EMPTY_SNAPSHOT);
  }, [snapshot]);

  return { count: isSnapshotCurrent ? snapshot.tasks.length : 0, downloadBackup, dismiss };
};
