import {
  doc,
  runTransaction,
  Timestamp,
  type DocumentData,
  type DocumentReference,
} from 'firebase/firestore';
import { COLLECTIONS, getActiveHospitalId, HOSPITAL_COLLECTIONS } from '@/constants/firestorePaths';
import { createOperationalError } from '@/services/observability/operationalError';
import { recordOperationalErrorTelemetry } from '@/services/observability/operationalTelemetryOutcomeRecorder';
import { defaultFirestoreServiceRuntime } from '@/services/storage/firestore/firestoreServiceRuntime';
import type { FirestoreServiceRuntimePort } from '@/services/storage/firestore/firestoreServiceRuntime';
import { ConcurrencyError } from '@/services/storage/syncErrorCatalog';

export { ConcurrencyError } from '@/services/storage/syncErrorCatalog';

const getRemoteLastUpdatedIso = (data: Record<string, unknown>): string | undefined => {
  const value = data.lastUpdated;
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }

  return typeof value === 'string' ? value : undefined;
};

/** Returns the snapshot of the final transaction attempt. Staffing and reclassifications
 * require an exact version. Plain fields may reconcile with the stored day or confirm a
 * previous commit without advancing its timestamp. History belongs to the server.
 */
export const updateRecordPartiallyAtomically = async (
  docRef: DocumentReference,
  partialData: DocumentData,
  expectedLastUpdated: string | undefined,
  conflictMessage: string,
  contextLabel: string,
  {
    resolvePlainPatch,
    assertCanCommit,
  }: {
    historyPolicy?: 'snapshot' | 'skip';
    resolvePlainPatch?: (
      stored: DocumentData,
      sameVersion: boolean
    ) => false | 'unchanged' | DocumentData;
    /** Runs in each attempt right before it writes; a throw aborts the write. */
    assertCanCommit?: () => void;
  } = {},
  runtime: FirestoreServiceRuntimePort = defaultFirestoreServiceRuntime
): Promise<DocumentData> => {
  const db = runtime.getDb();
  const refuse = (context: Record<string, unknown>): never => {
    recordOperationalErrorTelemetry(
      'firestore',
      'atomic_partial_update_concurrency',
      createOperationalError({
        code: 'firestore_concurrency_conflict',
        message: conflictMessage,
        severity: 'warning',
        userSafeMessage: conflictMessage,
        context: { contextLabel, ...context },
      }),
      {
        code: 'firestore_concurrency_conflict',
        message: conflictMessage,
        severity: 'warning',
        userSafeMessage: conflictMessage,
      }
    );
    throw new ConcurrencyError(conflictMessage);
  };

  // runTransaction resolves with the value of the attempt that committed.
  return runTransaction(db, async transaction => {
    const snap = await transaction.get(docRef);

    // A partial mutation can never reconstruct a deleted daily record safely. Reclassification
    // payloads only carry movement arrays, so creating from them would omit beds and metadata.
    if (!snap.exists()) {
      if (!resolvePlainPatch) return refuse({ reason: 'missing_remote_record' });
      // Never follow a missing snapshot with an unguarded update of a newly created day.
      throw Object.assign(new Error('El censo aún no existe en el servidor.'), {
        code: 'not-found',
      });
    }

    const data = snap.data() as DocumentData;
    const remoteLastUpdated = getRemoteLastUpdatedIso(data);
    const remoteVersionMs = Date.parse(remoteLastUpdated || '');
    const expectedVersionMs = Date.parse(expectedLastUpdated || '');
    const sameVersion =
      Number.isFinite(remoteVersionMs) &&
      Number.isFinite(expectedVersionMs) &&
      remoteVersionMs === expectedVersionMs;
    const payload = resolvePlainPatch
      ? resolvePlainPatch(data, sameVersion)
      : sameVersion && partialData;
    if (payload === 'unchanged' && !Number.isFinite(remoteVersionMs))
      return refuse({ reason: 'invalid_remote_version' });
    if (!payload) {
      return refuse(
        expectedLastUpdated
          ? { reason: 'base_version_mismatch', remoteLastUpdated, expectedLastUpdated }
          : { reason: 'missing_base_version' }
      );
    }
    assertCanCommit?.();
    if (payload !== 'unchanged') transaction.update(docRef, payload);
    return data;
  });
};

export const createDeletedRecordRef = (
  date: string,
  runtime: FirestoreServiceRuntimePort = defaultFirestoreServiceRuntime
): DocumentReference =>
  doc(
    runtime.getDb(),
    COLLECTIONS.HOSPITALS,
    getActiveHospitalId(),
    HOSPITAL_COLLECTIONS.DELETED_RECORDS,
    `${date}_trash_${Date.now()}`
  );
