import { createRecoverableRuntimeLoader } from '@/services/runtime/createRecoverableRuntimeLoader';
import { useEffect } from 'react';
import { loadDailyRecordWriteService } from '@/application/ports/dailyRecordPort';
import { loadDailyRecordOutbox } from '@/services/storage/sync/dailyRecordOutboxLoader';
import { dailyRecordWriteLogger } from '@/services/repositories/repositoryLoggers';
import { loadIndexedDbErrorLogService } from '@/services/utils/errorServiceSinks';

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

export const useWarmDailyRecordSavePath = () => {
  useEffect(() => {
    let ready = false;
    let pending = false;
    const warm = async () => {
      if (ready || pending) return;
      pending = true;
      ready = await warmDailyRecordSavePath();
      pending = false;
    };
    void warm();
    window.addEventListener('online', warm);
    return () => window.removeEventListener('online', warm);
  }, []);
};
