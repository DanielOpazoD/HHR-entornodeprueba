import { useCallback, useEffect, useState } from 'react';
import { getTabOwnerKey } from '@/services/session/authoringSession';
import { onSessionChange } from '@/services/session/sessionStorageTransition';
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
 * workstations can export and dismiss them cleanly instead of losing visibility.
 */
export const useLegacySyncQueueRecovery = (): LegacySyncQueueRecoveryState => {
  const [tasks, setTasks] = useState<SyncTask[]>([]);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      const ownerKey = getTabOwnerKey();
      if (!ownerKey) {
        if (active) setTasks([]);
        return;
      }
      void listOwnedLegacyDailyRecordTasks(ownerKey)
        .then(found => {
          if (active) setTasks(found);
        })
        .catch(() => {
          // empty-on-failure-allow optional-capability: legacy recovery probe is non-blocking when IndexedDB is unavailable.
          if (active) setTasks([]);
        });
    };

    refresh();
    const unsubscribeSession = onSessionChange(refresh);
    const handleVisibility = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        refresh();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }
    return () => {
      active = false;
      unsubscribeSession();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, []);

  const downloadBackup = useCallback(() => {
    if (!tasks.length) return;
    triggerJsonDownload({
      exportedAt: new Date().toISOString(),
      pendingLegacyEdits: tasks.map(({ id, key, timestamp, status, payload }) => ({
        id,
        key,
        timestamp,
        status,
        payload,
      })),
    });
  }, [tasks]);

  const dismiss = useCallback(async () => {
    const ownerKey = getTabOwnerKey();
    if (!ownerKey) return;
    await dismissOwnedLegacyDailyRecordTasks(ownerKey);
    setTasks([]);
  }, []);

  return { count: tasks.length, downloadBackup, dismiss };
};
