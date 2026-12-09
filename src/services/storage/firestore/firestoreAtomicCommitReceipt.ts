import { getDocFromServer, type DocumentData, type DocumentReference } from 'firebase/firestore';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { docToRecord } from '@/services/storage/firestore/firestoreShared';
import {
  projectFirestoreUpdate,
  UnsupportedFirestoreUpdateProjectionError,
} from '@/services/storage/firestore/firestoreUpdateProjection';
import { createOperationalError } from '@/services/observability/operationalError';
import { recordOperationalErrorTelemetry } from '@/services/observability/operationalTelemetryOutcomeRecorder';
import type { DailyRecordAuthorityCallableResponse } from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';

export interface DirectFirestoreWriteReceipt {
  recordState: NonNullable<DailyRecordAuthorityCallableResponse['recordState']>;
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

const buildAtomicPartialCommitReceipt = (
  date: string,
  baseData: DocumentData,
  payload: DocumentData
): DirectFirestoreWriteReceipt | void => {
  try {
    const committedAt = payload.lastUpdated;
    const record = docToRecord(projectFirestoreUpdate(baseData, payload), date);
    if (
      !isTimestampLike(committedAt) ||
      record.date !== date ||
      record.lastUpdated !== committedAt.toDate().toISOString()
    ) {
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
  if (isTimestampLike(payload.lastUpdated)) {
    return buildAtomicPartialCommitReceipt(date, baseData, payload);
  }
  try {
    // Validate every non-timestamp field before spending a server readback.
    projectFirestoreUpdate(baseData, { ...payload, lastUpdated: null });
  } catch (error) {
    if (error instanceof UnsupportedFirestoreUpdateProjectionError) {
      reportCommittedRecordUnavailable(date, 'unsupported_payload', error.path);
    } else {
      reportCommittedRecordUnavailable(date, 'conversion_failed');
    }
    return;
  }

  let serverData: DocumentData | undefined;
  try {
    const serverSnap = await getDocFromServer(docRef);
    serverData = serverSnap.exists() ? serverSnap.data() : undefined;
  } catch {
    reportCommittedRecordUnavailable(date, 'conversion_failed');
    return;
  }

  const committedAt = serverData?.lastUpdated;
  const previousLastUpdatedIso = toIsoLastUpdated(baseData.lastUpdated);
  if (
    !serverData ||
    !isTimestampLike(committedAt) ||
    (previousLastUpdatedIso && committedAt.toDate().toISOString() === previousLastUpdatedIso)
  ) {
    reportCommittedRecordUnavailable(date, 'version_mismatch');
    return;
  }

  const resolvedPayload: DocumentData = { ...payload, lastUpdated: committedAt };
  try {
    const projected = projectFirestoreUpdate(baseData, resolvedPayload);
    if (!isSameFirestoreProjectedValue(projected, serverData)) {
      reportCommittedRecordUnavailable(date, 'version_mismatch');
      return;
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
