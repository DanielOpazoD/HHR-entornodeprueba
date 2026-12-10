import {
  doc,
  runTransaction,
  Timestamp,
  updateDoc,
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

/**
 * Applies a dot-notation partial update in the same transaction that verifies the caller's base
 * version. Without `acceptsOtherVersion` any other version is refused, as mutations whose
 * invariant spans more than one field need (for example, moving one egreso classification to
 * another). `acceptsOtherVersion` decides, from the stored document, whether a patch may still
 * commit over a version other than its base; returning a `DocumentData` object substitutes the
 * reconciled payload to write in this attempt.
 *
 * Historical snapshots are owned by the server-side authority callables (slim snapshots post-commit);
 * direct client partial updates do not duplicate full day documents into `history/`.
 *
 * Resolves with the document data the committing attempt read. update() carries an updateTime
 * precondition on that read and no trigger writes daily records, so the committed document is
 * exactly that data with the written payload applied (see firestoreUpdateProjection).
 */
export const updateRecordPartiallyAtomically = async (
  docRef: DocumentReference,
  partialData: DocumentData,
  expectedLastUpdated: string | undefined,
  conflictMessage: string,
  contextLabel: string,
  {
    acceptsOtherVersion,
    assertCanCommit,
  }: {
    historyPolicy?: 'snapshot' | 'skip';
    acceptsOtherVersion?: (stored: DocumentData) => boolean | DocumentData;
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
  const baseData = await runTransaction(db, async transaction => {
    const snap = await transaction.get(docRef);

    // A partial mutation can never reconstruct a deleted daily record safely. Reclassification
    // payloads only carry movement arrays, so creating from them would omit beds and metadata.
    if (!snap.exists()) {
      if (!acceptsOtherVersion) return refuse({ reason: 'missing_remote_record' });
      return null;
    }

    const data = snap.data() as DocumentData;
    const remoteLastUpdated = getRemoteLastUpdatedIso(data);
    const remoteVersionMs = Date.parse(remoteLastUpdated || '');
    const expectedVersionMs = Date.parse(expectedLastUpdated || '');
    const sameVersion =
      Number.isFinite(remoteVersionMs) &&
      Number.isFinite(expectedVersionMs) &&
      remoteVersionMs === expectedVersionMs;
    let payloadToCommit = partialData;
    if (!sameVersion) {
      const verdict = acceptsOtherVersion?.(data);
      if (!verdict) {
        refuse(
          expectedLastUpdated
            ? { reason: 'base_version_mismatch', remoteLastUpdated, expectedLastUpdated }
            : { reason: 'missing_base_version' }
        );
      }
      if (verdict && typeof verdict === 'object') {
        payloadToCommit = verdict;
      }
    }

    assertCanCommit?.();
    // The returned base is exact only while this stays a precondition-carrying update().
    transaction.update(docRef, payloadToCommit);
    return data;
  });
  if (baseData) return baseData;
  // A day not stored yet: the server refuses the update, as rules or not-found, and the caller
  // recovers from that answer as from any plain update.
  assertCanCommit?.();
  await updateDoc(docRef, partialData);
  return {};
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

export const asFirestoreUpdatePayload = (payload: Record<string, unknown>): DocumentData => payload;
