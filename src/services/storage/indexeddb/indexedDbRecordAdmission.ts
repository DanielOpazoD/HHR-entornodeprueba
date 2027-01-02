import type { DailyRecord } from '@/types/domain/dailyRecord';
import { localPersistence } from '@/services/storage/localpersistence/localPersistenceService';
import { recordOperationalErrorTelemetry } from '@/services/observability/operationalTelemetryOutcomeRecorder';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import { mirrorLocalRecordOverride } from '@/shared/runtime/localRuntimeOverrides';
import { arePatchValuesDeepEqual } from '@/utils/patchValueEquality';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { ensureDbReady, hospitalDB as db, isDatabaseInFallbackMode } from './indexedDbCore';
import { runWithIndexedDbConnectionRecovery } from './indexedDbCoreSupport';
import {
  dispatchDailyRecordStoreChanged,
  hasDailyRecordPatientData,
} from './indexedDbRecordEvents';

class IndexedDbAdmissionSupersededError extends Error {
  constructor() {
    super('La sesión o la observación cambió durante la admisión.');
    this.name = 'IndexedDbAdmissionSupersededError';
  }
}

const isIndexedDbAdmissionSupersededError = (error: unknown): boolean => {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth += 1) {
    if (current instanceof IndexedDbAdmissionSupersededError) return true;
    const record = current as { inner?: unknown; cause?: unknown };
    const next = record.inner ?? record.cause;
    if (!next || next === current) break;
    current = next;
  }
  return false;
};

const publishAdmissionEffects = (occurrences: number): void => {
  if (occurrences > 0)
    recordOperationalTelemetry({
      category: 'indexeddb',
      operation: 'indexeddb_save_records',
      status: 'degraded',
      context: {
        reason: 'unheld_newer_local_replaced',
        count: occurrences,
      },
    });
};

export type LocalRecordBase = { kind: 'stored'; record: DailyRecord | null } | { kind: 'unknown' };

export type LocalRecordAdmission =
  | { status: 'admitted'; record: DailyRecord | null }
  | { status: 'superseded'; stored: DailyRecord | null };

export type LocalRecordAdmissionCandidate = {
  record: DailyRecord;
  expectedBase?: LocalRecordBase;
  remoteRecord?: DailyRecord | null;
  serverConfirmed?: boolean;
  skipStoredRead?: boolean;
  isCurrent?: () => boolean;
};

export type LocalRecordAdmissionResult = {
  date: string;
} & (
  { status: 'admitted'; record: DailyRecord } | { status: 'superseded'; record: DailyRecord | null }
);

export const syncLocalRecordOverrideMirror = (record: DailyRecord): void => {
  mirrorLocalRecordOverride(record, value => localPersistence.records.save(value));
};

export const admitsPointRead = (
  base: LocalRecordBase,
  stored: DailyRecord | null,
  candidate: DailyRecord | null
): boolean =>
  base.kind === 'unknown'
    ? stored === null
    : arePatchValuesDeepEqual(stored, base.record) ||
      (candidate !== null && arePatchValuesDeepEqual(stored, candidate));

const decideLocalAdmission = (
  stored: DailyRecord | null,
  expectedBase?: LocalRecordBase,
  candidate: DailyRecord | null = null
): LocalRecordAdmission =>
  expectedBase && !admitsPointRead(expectedBase, stored, candidate)
    ? { status: 'superseded', stored }
    : { status: 'admitted', record: stored };

export const inspectIndexedDbAdmission = async (
  date: string,
  expectedBase?: LocalRecordBase,
  candidate: DailyRecord | null = null
): Promise<LocalRecordAdmission> => {
  const stored = (await db.dailyRecords.get(date)) ?? null;
  return decideLocalAdmission(stored, expectedBase, candidate);
};

export const inspectLocalRecordAdmission = async (
  date: string,
  expectedBase: LocalRecordBase,
  candidate: DailyRecord | null
): Promise<LocalRecordAdmission> => {
  await ensureDbReady();
  if (isDatabaseInFallbackMode()) {
    const stored = localPersistence.records.getForDate(date);
    return admitsPointRead(expectedBase, stored, candidate)
      ? { status: 'admitted', record: stored }
      : { status: 'superseded', stored };
  }
  return db.transaction('r', db.dailyRecords, () =>
    inspectIndexedDbAdmission(date, expectedBase, candidate)
  );
};

export const admitLocalRecords = async (
  candidates: readonly LocalRecordAdmissionCandidate[]
): Promise<LocalRecordAdmissionResult[]> => {
  const unique = [
    ...new Map(candidates.map(candidate => [candidate.record.date, candidate])).values(),
  ];
  if (!unique.length) return [];
  const session = guardAuthoringSession();
  const changed: string[] = [];
  let occurrences = 0;

  const isBatchCurrent = (): boolean =>
    session.isCurrent() && !unique.some(item => item.isCurrent && !item.isCurrent());

  const runAdmissionAttempt = async (): Promise<LocalRecordAdmissionResult[]> => {
    changed.length = 0;
    occurrences = 0;
    if (!isBatchCurrent()) {
      throw new IndexedDbAdmissionSupersededError();
    }
    if (isDatabaseInFallbackMode()) {
      return unique.map(({ record, expectedBase, remoteRecord, serverConfirmed }) => {
        const stored = localPersistence.records.getForDate(record.date);
        if (expectedBase && !admitsPointRead(expectedBase, stored, record)) {
          return { date: record.date, status: 'superseded', record: stored };
        }
        if (serverConfirmed === false && stored) {
          return { date: record.date, status: 'admitted', record: stored };
        }
        const selected = remoteRecord ? record : (stored ?? record);
        if (!arePatchValuesDeepEqual(stored, selected)) {
          localPersistence.records.save(selected);
          changed.push(record.date);
        }
        return { date: record.date, status: 'admitted', record: selected };
      });
    }
    return db.transaction('rw', db.dailyRecords, async () => {
      const storedRecords = await Promise.all(
        unique.map(candidate =>
          candidate.skipStoredRead && !candidate.expectedBase
            ? Promise.resolve(undefined)
            : db.dailyRecords.get(candidate.record.date)
        )
      );
      const decisions: LocalRecordAdmissionResult[] = [];
      const writable: DailyRecord[] = [];
      for (const [index, candidate] of unique.entries()) {
        const { record, expectedBase, remoteRecord, isCurrent, serverConfirmed } = candidate;
        const stored = storedRecords[index] ?? null;
        if (!session.isCurrent() || (isCurrent && !isCurrent())) {
          decisions.push({ date: record.date, status: 'superseded', record: stored });
          continue;
        }
        const admission = decideLocalAdmission(stored, expectedBase, record);
        if (admission.status === 'admitted') {
          if (serverConfirmed === false && stored) {
            decisions.push({ date: record.date, status: 'admitted', record: stored });
            continue;
          }
          const selected = remoteRecord ? record : (stored ?? record);
          if (!arePatchValuesDeepEqual(stored, selected)) {
            if (
              stored &&
              remoteRecord &&
              Date.parse(stored.lastUpdated) > Date.parse(remoteRecord.lastUpdated)
            ) {
              occurrences += 1;
            }
            writable.push(selected);
            changed.push(record.date);
          }
          decisions.push({ date: record.date, status: 'admitted', record: selected });
        } else {
          decisions.push({
            date: record.date,
            status: admission.status,
            record: admission.stored,
          });
        }
      }
      if (!isBatchCurrent()) {
        throw new IndexedDbAdmissionSupersededError();
      }
      if (writable.length) await db.dailyRecords.bulkPut(writable);
      return decisions;
    });
  };

  try {
    if (!isBatchCurrent()) {
      throw new IndexedDbAdmissionSupersededError();
    }
    const results = await runWithIndexedDbConnectionRecovery(() => runAdmissionAttempt(), {
      ensureReady: ensureDbReady,
      canRetry: isBatchCurrent,
    });
    for (const result of results) {
      if (result.record) syncLocalRecordOverrideMirror(result.record);
    }
    if (changed.length) {
      const changedSet = new Set(changed);
      const hasPatientDataByDate: Record<string, boolean> = {};
      for (const result of results) {
        if (result.record && changedSet.has(result.date)) {
          hasPatientDataByDate[result.date] = hasDailyRecordPatientData(result.record);
        }
      }
      dispatchDailyRecordStoreChanged({
        operation: 'save',
        dates: changed,
        hasPatientDataByDate,
      });
    }
    publishAdmissionEffects(occurrences);
    return results;
  } catch (error) {
    if (isIndexedDbAdmissionSupersededError(error)) {
      throw error;
    }
    const singleDate = unique.length === 1 ? unique[0]?.record.date : undefined;
    recordOperationalErrorTelemetry(
      'indexeddb',
      'indexeddb_save_records',
      error,
      {
        code: 'indexeddb_save_records_failed',
        message: 'No fue posible guardar registros locales en bloque.',
        severity: 'error',
        userSafeMessage: 'No fue posible guardar registros locales.',
        context: { count: unique.length },
      },
      { date: singleDate }
    );
    throw error;
  }
};
