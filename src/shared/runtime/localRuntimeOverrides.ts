import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  isE2EDailyRecordAuthorityCallableForced,
  isE2ELocalOnlySyncForced,
  isE2ERuntimeEnabled,
} from '@/shared/runtime/e2eRuntime';

const MOVEMENT_LIST_PATHS = new Set(['discharges', 'transfers', 'cma']);

export const hasLocalRecordOverride = (): boolean =>
  isE2ERuntimeEnabled() && typeof window !== 'undefined' && Boolean(window.__HHR_E2E_OVERRIDE__);

export const readLocalRecordOverride = (date: string): DailyRecord | null => {
  if (!hasLocalRecordOverride()) return null;
  return window.__HHR_E2E_OVERRIDE__?.[date] || null;
};

export const readLocalStorageFallbackRecord = (date: string): DailyRecord | null => {
  if (!hasLocalRecordOverride()) return null;
  try {
    const records = JSON.parse(
      window.localStorage.getItem('hanga_roa_hospital_data') ?? '{}'
    ) as Record<string, DailyRecord> | null;
    return records?.[date] || null;
  } catch {
    throw new Error('No se pudo leer el dato local de hanga_roa_hospital_data');
  }
};

export const mirrorLocalRecordOverride = (
  record: DailyRecord,
  persistLocal: (value: DailyRecord) => void
): void => {
  if (!isE2ERuntimeEnabled() || !hasLocalRecordOverride()) return;
  persistLocal(record);
  if (window.__HHR_E2E_OVERRIDE__) {
    window.__HHR_E2E_OVERRIDE__[record.date] = record;
  }
};

export const isLocalOnlySyncForced = (): boolean => isE2ELocalOnlySyncForced();

export const isRemoteTableConfigDisabled = (): boolean => {
  if (!isE2ERuntimeEnabled() || typeof window === 'undefined') return false;
  return Boolean(
    window.__HHR_E2E_OVERRIDE__ || window.localStorage?.getItem('hhr_e2e_bootstrap_user')
  );
};

export const isForcedMovementAuthorityPatch = (patch: Record<string, unknown>): boolean => {
  const paths = Object.keys(patch).filter(path => path !== 'dateTimestamp');
  return (
    isE2EDailyRecordAuthorityCallableForced() &&
    paths.length > 0 &&
    paths.every(path => MOVEMENT_LIST_PATHS.has(path))
  );
};

export const extractForcedMovementAuthorityPatch = (
  patch: Record<string, unknown>
): Record<string, unknown> =>
  Object.fromEntries(Object.entries(patch).filter(([path]) => path !== 'dateTimestamp'));

export const runSyncTaskOverride = async <T>(task: T): Promise<boolean> => {
  if (!isE2ERuntimeEnabled() || typeof window === 'undefined') return false;
  const handler = (
    window as Window & {
      __HHR_E2E_RUN_SYNC_TASK__?: (task: T) => Promise<void>;
    }
  ).__HHR_E2E_RUN_SYNC_TASK__;
  if (!handler) return false;
  await handler(task);
  return true;
};
