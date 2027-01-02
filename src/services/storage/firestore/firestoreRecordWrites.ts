import { deleteDoc, setDoc, Timestamp } from 'firebase/firestore';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { withRetry } from '@/services/utils/networkUtils';
import {
  createDeletedRecordRef,
  getRecordDocRef,
  sanitizeForFirestore,
} from '@/services/storage/firestore/firestoreShared';
import { isClinicalEventsOnlyDailyRecordPatch } from '@/services/repositories/dailyRecordClinicalDomainService';
import { getValueAtPath } from '@/services/repositories/conflictResolutionUtils';
import { isMovementReclassificationPatch } from '@/domain/movements/movementReclassificationConcurrencyPolicy';
import {
  ConcurrencyError,
  isFieldChangedElsewhereError,
} from '@/services/storage/syncErrorCatalog';
import {
  isPermissionDeniedError,
  logFirestoreWriteError,
  logFirestoreWriteRetry,
  tryRefreshCurrentUserRoleClaim,
  unlessSessionChanged,
} from '@/services/storage/firestore/firestoreRecordWriteUtilities';
import {
  patchDailyRecordWithClinicalAuthorityCallable,
  saveDailyRecordWithClinicalAuthorityCallable,
  shouldRetryDailyRecordAuthorityError,
  type DailyRecordAuthorityCallableResponse,
} from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';
import {
  canRequestAuthorityPatchDelta,
  reconstructAuthorityFullSaveResponse,
  reconstructAuthorityPatchResponse,
} from '@/services/storage/firestore/dailyRecordAuthorityDeltaReconstructor';
import {
  assertDailyRecordClinicalAuthority,
  extractClinicalAuthorityPatch,
  isDailyRecordBedTreePath,
  STAFFING_PATH,
  shouldRouteClinicalAuthorityPatch,
  type DailyRecordPartialWriteOptions,
  type DailyRecordSaveWriteOptions,
} from '@/services/storage/firestore/firestoreDailyRecordAuthorityRouting';
import {
  buildAuthorityPatchSyncContract,
  prepareFirestorePartialData,
  stripInheritedAuthorityRepair,
} from '@/services/storage/firestore/firestoreRecordWritePatchPolicy';

export { ConcurrencyError } from '@/services/storage/syncErrorCatalog';

export const deleteRecordFromFirestore = async (date: string): Promise<void> => {
  try {
    const docRef = getRecordDocRef(date);
    await withRetry(() => deleteDoc(docRef), {
      onRetry: (err: unknown, attempt: number) =>
        logFirestoreWriteRetry('delete', date, attempt, err),
    });
  } catch (error) {
    logFirestoreWriteError('delete', date, error);
    throw error;
  }
};

export const moveRecordToTrash = async (record: DailyRecord): Promise<void> => {
  try {
    const trashRef = createDeletedRecordRef(record.date);
    await withRetry(() =>
      setDoc(trashRef, {
        ...(sanitizeForFirestore(record) as Record<string, unknown>),
        deletedAt: Timestamp.now(),
        originalDate: record.date,
      })
    );
  } catch (error) {
    logFirestoreWriteError('moveToTrash', record.date, error);
    throw error;
  }
};

/** A whole-day save always goes through the authority callable: the server owns the daily record. */
export const saveRecordToFirestore = async (
  record: DailyRecord,
  expectedLastUpdated?: string,
  options: DailyRecordSaveWriteOptions = {}
) => {
  try {
    assertDailyRecordClinicalAuthority(record);
    const response = await withRetry(
      () =>
        saveDailyRecordWithClinicalAuthorityCallable(
          {
            date: record.date,
            record,
            expectedLastUpdated,
            mode: 'enforced',
            origin: options.origin ?? 'direct_save',
            syncContract: options.syncContract,
            responseMode: 'compact',
          },
          options.assertCanPublish
        ),
      {
        onRetry: (err: unknown, attempt: number) =>
          logFirestoreWriteRetry('save', record.date, attempt, err),
        shouldRetry: unlessSessionChanged(options, shouldRetryDailyRecordAuthorityError),
      }
    );
    return reconstructAuthorityFullSaveResponse(response, record);
  } catch (error) {
    logFirestoreWriteError('save', record.date, error);
    throw error;
  }
};

const stripCompanionDateTimestamp = (patch: Record<string, unknown>): Record<string, unknown> => {
  const keys = Object.keys(patch);
  if (keys.length <= 1 || !Object.prototype.hasOwnProperty.call(patch, 'dateTimestamp')) {
    return patch;
  }
  const rest = { ...patch };
  delete rest.dateTimestamp;
  return rest;
};

/**
 * Every partial daily-record write routes through `patchDailyRecordWithClinicalAuthoritySantiago`,
 * which owns validation, clinical-field preservation, SAVE-02 plain-field / movement-list
 * reconciliation, staffing/reclassification CAS, and history snapshots in a single server RTT.
 */
export const updateRecordPartial = async (
  date: string,
  partialData: DailyRecordPatch,
  expectedLastUpdated?: string,
  options: DailyRecordPartialWriteOptions = {}
): Promise<DailyRecordAuthorityCallableResponse | void> => {
  try {
    // Clinical-event dot-notation patches are written as they come, never re-flattened.
    const clinicalEventsOnlyPatch = isClinicalEventsOnlyDailyRecordPatch(partialData);
    const intentionalBedClear = options.intentionalBedClear;
    const requestDeltaResponse =
      Boolean(options.allowDeltaResponse) &&
      canRequestAuthorityPatchDelta(options.baseRecord, options.syncContract, expectedLastUpdated);
    // A clean, confirmed census can commit its stamp and receive the new version in one trip.
    // Send only this run. Other events are merged from the transaction's own snapshot.
    const { rayenSync, rayenSyncHistory } = partialData;
    const checkpoint =
      requestDeltaResponse &&
      options.requireAtomicCas &&
      options.returnCommittedRecord &&
      options.historyPolicy === 'skip' &&
      !intentionalBedClear &&
      !options.specialtyIntent &&
      options.baseRecord?.date === date &&
      Number.isSafeInteger(options.baseRecord.dateTimestamp) &&
      'dateTimestamp' in partialData &&
      partialData.dateTimestamp === options.baseRecord.dateTimestamp &&
      Object.keys(partialData).length === 3 &&
      rayenSync?.status === 'applied' &&
      // Reconciliation keeps the existing run and must send the entire merged history.
      rayenSync.runId !== options.baseRecord.rayenSync?.runId &&
      rayenSyncHistory?.find(
        event =>
          event.id === rayenSync.runId && event.status === 'applied' && event.sourceDate === date
      );
    const flatData = checkpoint
      ? { rayenSync, rayenSyncHistory: [checkpoint] }
      : prepareFirestorePartialData({
          partialData,
          clinicalEventsOnlyPatch,
          intentionalBedClear,
          clinicalCribCreate: Boolean(options.clinicalCribCreate),
        });
    const rawSanitizedPatch = sanitizeForFirestore(flatData) as Record<string, unknown>;
    const sanitizedPatch =
      checkpoint || intentionalBedClear || clinicalEventsOnlyPatch
        ? rawSanitizedPatch
        : stripInheritedAuthorityRepair(rawSanitizedPatch, options.syncContract?.changedPaths);
    const clinical = !checkpoint && shouldRouteClinicalAuthorityPatch(sanitizedPatch);
    const callablePatch = checkpoint
      ? sanitizedPatch
      : clinical
        ? extractClinicalAuthorityPatch(sanitizedPatch)
        : stripCompanionDateTimestamp(sanitizedPatch);
    const changedPaths = Object.keys(callablePatch);
    const hasBedPath = changedPaths.some(isDailyRecordBedTreePath);
    const staffing = changedPaths.some(path => STAFFING_PATH.test(path));
    const reclassification = isMovementReclassificationPatch(callablePatch as DailyRecordPatch);
    const exactCas =
      Boolean(options.requireAtomicCas) || staffing || reclassification || Boolean(checkpoint);
    const baseValues =
      !hasBedPath &&
      !exactCas &&
      !intentionalBedClear &&
      !options.specialtyIntent &&
      options.baseRecord
        ? Object.fromEntries(
            changedPaths.map(path => [
              path,
              sanitizeForFirestore(getValueAtPath(options.baseRecord, path)),
            ])
          )
        : undefined;
    const onRetry = (error: unknown, attempt: number) =>
      logFirestoreWriteRetry('partialUpdate', date, attempt, error);
    const persist = async () => {
      options.assertCanPublish?.();
      try {
        const authorityResponse = await withRetry(
          () =>
            patchDailyRecordWithClinicalAuthorityCallable(
              {
                date,
                patch: callablePatch,
                expectedLastUpdated,
                mode: 'enforced',
                origin: 'direct_partial_update',
                ...(exactCas ? { exactCas: true } : {}),
                ...(baseValues ? { baseValues } : {}),
                ...(options.historyPolicy ? { historyPolicy: options.historyPolicy } : {}),
                ...(requestDeltaResponse ? { responseMode: 'delta' as const } : {}),
                intentionalBedClear,
                specialtyIntent: options.specialtyIntent,
                syncContract: buildAuthorityPatchSyncContract(options.syncContract, callablePatch),
              },
              options.assertCanPublish
            ),
          {
            ...(options.replayAfterServerRead ? { maxRetries: 0 } : {}),
            onRetry,
            shouldRetry: unlessSessionChanged(options, shouldRetryDailyRecordAuthorityError),
          }
        );
        return requestDeltaResponse
          ? reconstructAuthorityPatchResponse(authorityResponse, options.baseRecord)
          : authorityResponse;
      } catch (error) {
        if (error instanceof ConcurrencyError && !isFieldChangedElsewhereError(error)) {
          if (staffing) {
            throw new ConcurrencyError(
              'El censo cambió. Este cambio de dotación no se guardó. Recarga el censo y revisa la dotación antes de volver a guardar.',
              error.reason ?? 'version_mismatch'
            );
          }
          if (reclassification) {
            throw new ConcurrencyError(
              'El egreso fue modificado por otro usuario. Recarga el censo antes de reclasificarlo.',
              error.reason ?? 'version_mismatch'
            );
          }
        }
        throw error;
      }
    };
    // A protected specialty decision already uses the authority callable. Its
    // rejection must never be retried after a role refresh without user re-confirmation.
    if (options.specialtyIntent) return await persist();
    try {
      return await persist();
    } catch (error) {
      // A stale role claim: refreshed once, then the same write once more.
      const refreshed =
        isPermissionDeniedError(error) && (await tryRefreshCurrentUserRoleClaim(date));
      options.assertCanPublish?.();
      if (!refreshed) throw error;
      return await persist();
    }
  } catch (error) {
    logFirestoreWriteError('partialUpdate', date, error);
    throw error;
  }
};
