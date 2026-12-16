import { getDocFromServer, type DocumentData, type DocumentReference } from 'firebase/firestore';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { docToRecord } from '@/services/storage/firestore/firestoreShared';
import {
  projectFirestoreUpdate,
  UnsupportedFirestoreUpdateProjectionError,
} from '@/services/storage/firestore/firestoreUpdateProjection';
import { createOperationalError } from '@/services/observability/operationalError';
import { recordOperationalErrorTelemetry } from '@/services/observability/operationalTelemetryOutcomeRecorder';

export interface DirectFirestoreWriteReceipt {
  recordState: {
    lastUpdated: string;
    meta: Record<string, unknown>;
    record: DailyRecord;
  };
}

/** Builds a receipt for the exact record submitted by a completed direct Firestore transaction. */
export const createDirectFirestoreWriteReceipt = (
  record: DailyRecord,
  committedAt: Date
): DirectFirestoreWriteReceipt => {
  const lastUpdated = committedAt.toISOString();
  return {
    recordState: {
      lastUpdated,
      meta: {},
      record: { ...record, lastUpdated },
    },
  };
};

const COMMITTED_RECORD_UNAVAILABLE = {
  code: 'firestore_committed_record_unavailable',
  message: 'No se pudo armar el registro confirmado del parche atómico; se usará la relectura.',
  severity: 'warning',
} as const;

const reportCommittedRecordUnavailable = (
  date: string,
  reason: 'unsupported_payload' | 'conversion_failed' | 'version_mismatch',
  path?: string
) =>
  recordOperationalErrorTelemetry(
    'firestore',
    'atomic_partial_committed_record',
    createOperationalError(COMMITTED_RECORD_UNAVAILABLE),
    COMMITTED_RECORD_UNAVAILABLE,
    { date, context: { reason, ...(path ? { path } : {}) } }
  );

const isTimestampLike = (
  value: unknown
): value is { seconds: number; nanoseconds: number; toDate: () => Date } =>
  value !== null &&
  typeof value === 'object' &&
  typeof (value as { seconds?: unknown }).seconds === 'number' &&
  typeof (value as { nanoseconds?: unknown }).nanoseconds === 'number' &&
  typeof (value as { toDate?: unknown }).toDate === 'function';

const isPlainFirestoreMap = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const isSameFirestoreProjectedValue = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (isTimestampLike(left) && isTimestampLike(right)) {
    return left.seconds === right.seconds && left.nanoseconds === right.nanoseconds;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) => isSameFirestoreProjectedValue(item, right[index]))
    );
  }
  if (isPlainFirestoreMap(left) && isPlainFirestoreMap(right)) {
    const leftEntries = Object.entries(left).filter(([, value]) => value !== undefined);
    const rightEntries = Object.entries(right).filter(([, value]) => value !== undefined);
    return (
      leftEntries.length === rightEntries.length &&
      leftEntries.every(
        ([key, value]) =>
          Object.prototype.hasOwnProperty.call(right, key) &&
          isSameFirestoreProjectedValue(value, right[key])
      )
    );
  }
  return false;
};

const toIsoLastUpdated = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value;
  return isTimestampLike(value) ? value.toDate().toISOString() : undefined;
};

/**
 * Receipt for an atomic partial update: its payload projected onto the base the committing
 * attempt read, resolved with the authoritative server `lastUpdated` timestamp when written with
 * `serverTimestamp()`. Runs after the commit and outside withRetry, where a throw would re-run a
 * committed transaction and report it as a ConcurrencyError; any doubt returns void so the caller
 * falls back to its readback.
 */
export const resolveAtomicPartialCommitReceipt = async (
  docRef: DocumentReference,
  date: string,
  baseData: DocumentData,
  payload: DocumentData
): Promise<DirectFirestoreWriteReceipt | void> => {
  try {
    // Project once. A serverTimestamp sentinel cannot be projected until the readback
    // supplies its value. The projection owns its copy, never the transaction snapshot.
    let committedAt = payload.lastUpdated;
    const projected = projectFirestoreUpdate(baseData, {
      ...payload,
      lastUpdated: isTimestampLike(committedAt) ? committedAt : null,
    });
    if (!isTimestampLike(committedAt)) {
      const snapshot = await getDocFromServer(docRef);
      const stored = snapshot.exists() ? snapshot.data() : undefined;
      committedAt = stored?.lastUpdated;
      projected.lastUpdated = committedAt;
      if (
        !isTimestampLike(committedAt) ||
        committedAt.toDate().toISOString() === toIsoLastUpdated(baseData.lastUpdated) ||
        !isSameFirestoreProjectedValue(projected, stored)
      ) {
        reportCommittedRecordUnavailable(date, 'version_mismatch');
        return;
      }
    }
    const record = docToRecord(projected, date);
    if (record.date !== date || record.lastUpdated !== committedAt.toDate().toISOString()) {
      reportCommittedRecordUnavailable(date, 'version_mismatch');
      return;
    }
    return createDirectFirestoreWriteReceipt(record, committedAt.toDate());
  } catch (error) {
    if (error instanceof UnsupportedFirestoreUpdateProjectionError) {
      reportCommittedRecordUnavailable(date, 'unsupported_payload', error.path);
    } else {
      reportCommittedRecordUnavailable(date, 'conversion_failed');
    }
  }
};
