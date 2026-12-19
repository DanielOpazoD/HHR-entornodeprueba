import { DailyRecord } from '@/types/domain/dailyRecord';
import { localPersistence } from '@/services/storage/localpersistence/localPersistenceService';
import { buildMonthRecordPrefix } from '@/utils/dateCoreUtils';
import { recordOperationalErrorTelemetry } from '@/services/observability/operationalTelemetryOutcomeRecorder';
import { hasLocalRecordOverride } from '@/shared/runtime/localRuntimeOverrides';
import { ensureDbReady, hospitalDB as db, isDatabaseInFallbackMode } from './indexedDbCore';
import { runWithIndexedDbConnectionRecovery } from './indexedDbCoreSupport';
import {
  dispatchDailyRecordStoreChanged,
  hasDailyRecordPatientData,
} from './indexedDbRecordEvents';
import { deleteDailyRecordWithSyncTasks } from '@/services/storage/sync/dexieSyncQueueQuarantine';
import {
  admitsPointRead,
  inspectIndexedDbAdmission,
  syncLocalRecordOverrideMirror,
  type LocalRecordBase,
} from './indexedDbRecordAdmission';

export {
  admitLocalRecords,
  inspectLocalRecordAdmission,
  type LocalRecordAdmission,
  type LocalRecordAdmissionCandidate,
  type LocalRecordAdmissionResult,
  type LocalRecordBase,
} from './indexedDbRecordAdmission';

export type LocalRecordWriteStore = 'indexeddb' | 'fallback' | 'e2e' | 'none';
export interface LocalRecordWriteResult {
  ok: boolean;
  operation: 'save' | 'save_many' | 'delete';
  store: LocalRecordWriteStore;
  dates: string[];
  error?: unknown;
  userSafeMessage?: string;
  retainedRecord?: DailyRecord;
  records?: DailyRecord[];
  superseded?: { stored: DailyRecord | null };
}

const resolveActiveWriteStore = (): Exclude<LocalRecordWriteStore, 'none'> => {
  if (!isDatabaseInFallbackMode()) {
    return 'indexeddb';
  }

  return hasLocalRecordOverride() ? 'e2e' : 'fallback';
};

const buildLocalWriteFailure = (
  operation: LocalRecordWriteResult['operation'],
  dates: string[],
  error: unknown,
  userSafeMessage: string
): LocalRecordWriteResult => ({
  ok: false,
  operation,
  store: 'none',
  dates,
  error,
  userSafeMessage,
});

/** Process each local day as it arrives. A failed cursor rejects the entire scan. */
export const visitLocalRecords = async (visit: (record: DailyRecord) => void): Promise<void> => {
  await ensureDbReady();
  if (isDatabaseInFallbackMode()) {
    Object.values(await localPersistence.records.getAll()).forEach(visit);
    return;
  }
  await db.dailyRecords.toCollection().each(visit);
};

export const getAllRecords = async (): Promise<Record<string, DailyRecord>> => {
  try {
    await ensureDbReady();
    if (isDatabaseInFallbackMode()) {
      return localPersistence.records.getAll();
    }
    const result: Record<string, DailyRecord> = {};
    for (const record of await db.dailyRecords.toArray()) result[record.date] = record;
    return result;
  } catch (error) {
    recordOperationalErrorTelemetry('indexeddb', 'indexeddb_get_all_records', error, {
      code: 'indexeddb_get_all_records_failed',
      message: 'No fue posible obtener todos los registros locales.',
      severity: 'warning',
      userSafeMessage: 'No fue posible recuperar todos los registros locales.',
    });
    throw error;
  }
};

export const visitRecordsForMonth = async (
  year: number,
  month: number,
  visit: (record: DailyRecord) => void,
  throughDate?: string
): Promise<void> => {
  try {
    await ensureDbReady();
    if (isDatabaseInFallbackMode()) {
      const records = await localPersistence.records.getRecordsForMonth(year, month);
      for (const record of records) {
        if (!throughDate || record.date <= throughDate) visit(record);
      }
      return;
    }
    const prefix = buildMonthRecordPrefix(year, month);
    const dates = db.dailyRecords.where('date');
    const range =
      throughDate && throughDate < prefix + '-31'
        ? dates.between(prefix, throughDate, true, true)
        : dates.startsWith(prefix);
    await range.each(visit);
  } catch (error) {
    recordOperationalErrorTelemetry('indexeddb', 'indexeddb_get_records_for_month', error, {
      code: 'indexeddb_get_records_for_month_failed',
      message: `No fue posible obtener registros del mes ${year}-${month}.`,
      severity: 'warning',
      userSafeMessage: 'No fue posible recuperar registros del mes solicitado.',
      context: { year, month },
    });
    throw error;
  }
};

export const getRecordsForMonth = async (
  year: number,
  month: number,
  throughDate?: string
): Promise<DailyRecord[]> => {
  try {
    await ensureDbReady();
    if (isDatabaseInFallbackMode()) {
      const records = await localPersistence.records.getRecordsForMonth(year, month);
      return throughDate ? records.filter(r => r.date <= throughDate) : records;
    }
    const prefix = buildMonthRecordPrefix(year, month);
    const dates = db.dailyRecords.where('date');
    const range =
      throughDate && throughDate < prefix + '-31'
        ? dates.between(prefix, throughDate, true, true)
        : dates.startsWith(prefix);
    return await range.reverse().toArray();
  } catch (error) {
    recordOperationalErrorTelemetry('indexeddb', 'indexeddb_get_records_for_month', error, {
      code: 'indexeddb_get_records_for_month_failed',
      message: `No fue posible obtener registros del mes ${year}-${month}.`,
      severity: 'warning',
      userSafeMessage: 'No fue posible recuperar registros del mes solicitado.',
      context: { year, month },
    });
    throw error;
  }
};

/** One indexed read for the dates reported by a batch save, even if far apart. */
export const getRecordsForDates = async (dates: string[]): Promise<DailyRecord[]> => {
  await ensureDbReady();
  if (!isDatabaseInFallbackMode()) return db.dailyRecords.where('date').anyOf(dates).toArray();
  const records = localPersistence.records.getAll();
  return dates.flatMap(date => records[date] ?? []);
};

export const getRecordsRange = async (
  startDate: string,
  endDate: string
): Promise<DailyRecord[]> => {
  try {
    await ensureDbReady();
    if (isDatabaseInFallbackMode()) {
      return localPersistence.records.getRecordsRange(startDate, endDate);
    }

    return await db.dailyRecords.where('date').between(startDate, endDate, true, true).toArray();
  } catch (error) {
    recordOperationalErrorTelemetry('indexeddb', 'indexeddb_get_records_range', error, {
      code: 'indexeddb_get_records_range_failed',
      message: 'No fue posible obtener registros en el rango solicitado.',
      severity: 'warning',
      userSafeMessage: 'No fue posible recuperar registros del rango solicitado.',
      context: { startDate, endDate },
    });
    throw error;
  }
};

/** The local day, or null when there is none; a failed read throws instead of looking empty. */
export const getRecordForDateStrict = async (date: string): Promise<DailyRecord | null> => {
  try {
    await ensureDbReady();
    if (isDatabaseInFallbackMode()) return localPersistence.records.getForDate(date);
    return (await db.dailyRecords.get(date)) || null;
  } catch (error) {
    recordOperationalErrorTelemetry('indexeddb', 'indexeddb_get_record_for_date', error, {
      code: 'indexeddb_get_record_for_date_failed',
      message: `No fue posible obtener el registro del dia ${date}.`,
      severity: 'warning',
      userSafeMessage: 'No fue posible recuperar el registro solicitado.',
      context: { date },
    });
    throw error;
  }
};

export const captureLocalRecordBase = async (date: string): Promise<LocalRecordBase> => {
  try {
    return { kind: 'stored', record: await getRecordForDateStrict(date) };
  } catch {
    return { kind: 'unknown' };
  }
};

export const saveRecordStrict = async (
  record: DailyRecord,
  options:
    | { preserveUnresolvedWrites?: false }
    | { preserveUnresolvedWrites: true; expectedBase?: LocalRecordBase } = {}
): Promise<LocalRecordWriteResult> => {
  try {
    return await runWithIndexedDbConnectionRecovery(
      async () => {
        const store = resolveActiveWriteStore();
        const result = {
          ok: true,
          operation: 'save',
          store,
          dates: [record.date],
        } satisfies LocalRecordWriteResult;
        if (isDatabaseInFallbackMode()) {
          const stored = localPersistence.records.getForDate(record.date);
          if (
            options.preserveUnresolvedWrites &&
            options.expectedBase &&
            !admitsPointRead(options.expectedBase, stored, record)
          ) {
            return { ...result, superseded: { stored } };
          }
          localPersistence.records.save(record);
        } else if (options.preserveUnresolvedWrites) {
          const admission = await db.transaction('rw', db.dailyRecords, db.syncQueue, async () => {
            const admission = await inspectIndexedDbAdmission(
              record.date,
              options.expectedBase,
              record
            );
            if (admission.status === 'admitted') await db.dailyRecords.put(record);
            return admission;
          });
          if (admission.status === 'retained_pending')
            return { ...result, retainedRecord: admission.record };
          if (admission.status === 'superseded')
            return { ...result, superseded: { stored: admission.stored } };
        } else {
          await db.dailyRecords.put(record);
        }
        syncLocalRecordOverrideMirror(record);
        dispatchDailyRecordStoreChanged({
          operation: 'save',
          dates: [record.date],
          hasPatientDataByDate: { [record.date]: hasDailyRecordPatientData(record) },
        });
        return result;
      },
      { ensureReady: ensureDbReady }
    );
  } catch (error) {
    recordOperationalErrorTelemetry(
      'indexeddb',
      'indexeddb_save_record',
      error,
      {
        code: 'indexeddb_save_record_failed',
        message: 'No fue posible guardar el registro local.',
        severity: 'error',
        userSafeMessage: 'No fue posible guardar el registro local.',
        context: { date: record.date },
      },
      { date: record.date }
    );
    return buildLocalWriteFailure(
      'save',
      [record.date],
      error,
      'No fue posible guardar el registro local.'
    );
  }
};

export const saveRecord = async (record: DailyRecord): Promise<void> => {
  await saveRecordStrict(record);
};

export const deleteRecordStrict = async (date: string): Promise<LocalRecordWriteResult> => {
  try {
    return await runWithIndexedDbConnectionRecovery(
      async () => {
        const store = resolveActiveWriteStore();
        if (isDatabaseInFallbackMode()) {
          localPersistence.records.deleteForDate(date);
          dispatchDailyRecordStoreChanged({ operation: 'delete', dates: [date] });
          return { ok: true, operation: 'delete', store, dates: [date] };
        }
        await deleteDailyRecordWithSyncTasks(date);
        dispatchDailyRecordStoreChanged({ operation: 'delete', dates: [date] });
        return { ok: true, operation: 'delete', store, dates: [date] };
      },
      { ensureReady: ensureDbReady }
    );
  } catch (error) {
    recordOperationalErrorTelemetry(
      'indexeddb',
      'indexeddb_delete_record',
      error,
      {
        code: 'indexeddb_delete_record_failed',
        message: 'No fue posible eliminar el registro local.',
        severity: 'warning',
        userSafeMessage: 'No fue posible eliminar el registro local.',
        context: { date },
      },
      { date }
    );
    return buildLocalWriteFailure(
      'delete',
      [date],
      error,
      'No fue posible eliminar el registro local.'
    );
  }
};

export const deleteRecord = async (date: string): Promise<void> => {
  await deleteRecordStrict(date);
};

export const getAllDates = async (): Promise<string[]> => {
  try {
    await ensureDbReady();
    if (isDatabaseInFallbackMode()) {
      return localPersistence.records.getAllDates();
    }
    const records = await db.dailyRecords.orderBy('date').reverse().keys();
    return records as string[];
  } catch (error) {
    recordOperationalErrorTelemetry('indexeddb', 'indexeddb_get_all_dates', error, {
      code: 'indexeddb_get_all_dates_failed',
      message: 'No fue posible obtener las fechas locales disponibles.',
      severity: 'warning',
      userSafeMessage: 'No fue posible recuperar las fechas locales disponibles.',
    });
    throw error;
  }
};

export const getPreviousDayRecord = async (currentDate: string): Promise<DailyRecord | null> => {
  try {
    await ensureDbReady();
    if (isDatabaseInFallbackMode()) {
      return localPersistence.records.getPreviousDayRecord(currentDate);
    }
    const record = await db.dailyRecords.where('date').below(currentDate).reverse().first();
    return record || null;
  } catch (error) {
    recordOperationalErrorTelemetry('indexeddb', 'indexeddb_get_previous_day_record', error, {
      code: 'indexeddb_get_previous_day_record_failed',
      message: 'No fue posible obtener el registro del dia previo.',
      severity: 'warning',
      userSafeMessage: 'No fue posible recuperar el registro del dia previo.',
      context: { currentDate },
    });
    throw error;
  }
};
