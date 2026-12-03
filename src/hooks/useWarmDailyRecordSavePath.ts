import { createRecoverableRuntimeLoader } from '@/services/runtime/createRecoverableRuntimeLoader';
import { useEffect, useRef } from 'react';
import { loadDailyRecordWriteService } from '@/application/ports/dailyRecordPort';
import { loadDailyRecordOutbox } from '@/services/storage/sync/dailyRecordOutboxLoader';
import { dailyRecordWriteLogger } from '@/services/repositories/repositoryLoggers';
import { loadIndexedDbErrorLogService } from '@/services/utils/errorServiceSinks';
import { scheduleWhenIdle } from '@/shared/runtime/deferredIdleSchedule';

const SAVE_PATH_WARM_IDLE_TIMEOUT_MS = 600;

export const loadDailyRecordSavePersistence = createRecoverableRuntimeLoader(
  'save-controller',
  () => import('@/hooks/controllers/dailyRecordSavePersistenceController')
);

// Use the save path's loaders, including its transitive static imports, before editing.
export const warmDailyRecordSavePath = async (): Promise<boolean> => {
  try {
    await Promise.all([
      loadDailyRecordSavePersistence(),
      loadDailyRecordWriteService(),
      loadDailyRecordOutbox(),
      loadIndexedDbErrorLogService(),
    ]);
    return true;
  } catch {
    dailyRecordWriteLogger.warn('Daily record save path preload failed; retrying when online.');
    return false;
  }
};

export interface UseWarmDailyRecordSavePathOptions {
  /** Wait until initial census data has painted before prewarming write chunks. Defaults to true. */
  ready?: boolean;
}

export const useWarmDailyRecordSavePath = (options: UseWarmDailyRecordSavePathOptions = {}) => {
  const ready = options.ready ?? true;
  const readyRef = useRef(false);
  const pendingRef = useRef(false);

  useEffect(() => {
    if (!ready) return undefined;
    let active = true;
    const warm = async () => {
      if (!active || readyRef.current || pendingRef.current) return;
      pendingRef.current = true;
      readyRef.current = await warmDailyRecordSavePath();
      pendingRef.current = false;
    };
    const cancelIdle = scheduleWhenIdle(() => {
      void warm();
    }, SAVE_PATH_WARM_IDLE_TIMEOUT_MS);
    window.addEventListener('online', warm);
    return () => {
      active = false;
      cancelIdle();
      window.removeEventListener('online', warm);
    };
  }, [ready]);
};
