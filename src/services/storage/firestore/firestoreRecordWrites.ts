import {
  deleteDoc,
  serverTimestamp,
  setDoc,
  Timestamp,
  type DocumentData,
} from 'firebase/firestore';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { withRetry } from '@/services/utils/networkUtils';
import { DataRegressionError } from '@/utils/integrityGuard';
import {
  docToRecord,
  getRecordDocRef,
  sanitizeForFirestore,
} from '@/services/storage/firestore/firestoreShared';
import { isClinicalEventsOnlyDailyRecordPatch } from '@/services/repositories/dailyRecordClinicalDomainService';
import {
  getValueAtPath,
  hasSameComparableValue,
  hasSameValuesAtPaths,
} from '@/services/repositories/conflictResolutionUtils';
import { reconcileMovementListThreeWay } from '@/services/repositories/conflictResolutionMovementMergePolicy';
import {
  findActiveMovementLineageConflicts,
  isMovementField,
} from '@/domain/movements/movementReclassificationConcurrencyPolicy';
import {
  ConcurrencyError,
  createDeletedRecordRef,
  updateRecordPartiallyAtomically,
} from '@/services/storage/firestore/firestoreWriteSupport';
import {
  createDirectFirestoreWriteReceipt,
  resolveAtomicPartialCommitReceipt,
  type DirectFirestoreWriteReceipt,
} from '@/services/storage/firestore/firestoreAtomicCommitReceipt';
import {
  createFieldChangedElsewhereError,
  createSavedByQueueRouteError,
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
  extractDailyRecordBedTreePatch,
  extractClinicalAuthorityPatch,
  isDailyRecordBedTreePath,
  STAFFING_PATH,
  shouldRouteClinicalAuthorityPatch,
  type DailyRecordPartialWriteOptions,
  type DailyRecordSaveWriteOptions,
} from '@/services/storage/firestore/firestoreDailyRecordAuthorityRouting';
import { stripInheritedAuthorityRepair } from '@/services/storage/firestore/firestoreInheritedRepairSeparation';
import {
  extractForcedMovementAuthorityPatch,
  isForcedMovementAuthorityPatch,
} from '@/shared/runtime/localRuntimeOverrides';
import {
  buildAuthorityPatchSyncContract,
  prepareFirestorePartialData,
} from '@/services/storage/firestore/firestoreRecordWritePatchPolicy';

export { ConcurrencyError } from '@/services/storage/firestore/firestoreWriteSupport';
export {
  createDirectFirestoreWriteReceipt,
  type DirectFirestoreWriteReceipt,
} from '@/services/storage/firestore/firestoreAtomicCommitReceipt';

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

// Waiting ~7 s never fixed these (measured); the SDK's `unknown` and other codes do recover.
const PERMANENT_WRITE_ERROR_CODES = new Set(['not-found', 'invalid-argument', 'permission-denied']);

const shouldRetryWrite = (error: unknown): boolean =>
  !(error instanceof ConcurrencyError) &&
  !(error instanceof DataRegressionError) &&
  !PERMANENT_WRITE_ERROR_CODES.has(String((error as { code?: unknown })?.code));

/** A whole-day save always goes through the authority callable: the server owns the bed tree. */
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

export const updateRecordPartial = async (
  date: string,
  partialData: DailyRecordPatch,
  expectedLastUpdated?: string,
  options: DailyRecordPartialWriteOptions = {}
): Promise<DailyRecordAuthorityCallableResponse | DirectFirestoreWriteReceipt | void> => {
  try {
    const docRef = getRecordDocRef(date);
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
    const sanitizedPatch = stripInheritedAuthorityRepair(
      sanitizeForFirestore(flatData) as Record<string, unknown>,
      options.syncContract?.changedPaths
    );
    const onRetry = (error: unknown, attempt: number) =>
      logFirestoreWriteRetry('partialUpdate', date, attempt, error);
    const persist = async () => {
      options.assertCanPublish?.();
      const clinical = shouldRouteClinicalAuthorityPatch(sanitizedPatch);
      const authorityPatch = extractClinicalAuthorityPatch(sanitizedPatch);
      const beds = extractDailyRecordBedTreePatch(sanitizedPatch);
      const hasBeds = Object.keys(beds).length > 0;
      // Mixed edits stay in the day's queue. Only the clinical envelope may omit derived paths.
      if (!clinical && Object.keys(authorityPatch).length) {
        throw createSavedByQueueRouteError(
          Object.keys(beds).some(path => !Object.hasOwn(authorityPatch, path))
            ? 'La edición mezcla campos clínicos y estructurales de cama y debe guardarse por separado.'
            : 'La edición mezcla cambios clínicos con otros campos y debe guardarse por separado.'
        );
      }
      if (
        !clinical &&
        hasBeds &&
        Object.keys(sanitizedPatch).some(
          path => !isDailyRecordBedTreePath(path) && path !== 'dateTimestamp'
        )
      ) {
        throw createSavedByQueueRouteError(
          'La edición mezcla cambios de cama con otros campos y debe guardarse por separado.'
        );
      }
      let callablePatch = hasBeds ? beds : undefined;
      if (clinical) callablePatch = authorityPatch;
      if (isForcedMovementAuthorityPatch(sanitizedPatch))
        callablePatch = extractForcedMovementAuthorityPatch(sanitizedPatch);
      if (checkpoint) callablePatch = sanitizedPatch;
      if (callablePatch) {
        const authorityResponse = await withRetry(
          () =>
            patchDailyRecordWithClinicalAuthorityCallable(
              {
                date,
                patch: callablePatch,
                expectedLastUpdated,
                mode: 'enforced',
                origin: 'direct_partial_update',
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
      }

      const sanitizedData: DocumentData = { ...sanitizedPatch, lastUpdated: serverTimestamp() };
      const changedPaths = Object.keys(sanitizedPatch);
      const staffing = changedPaths.some(path => STAFFING_PATH.test(path));
      const exact = options.requireAtomicCas || staffing;
      // Fail fast offline without paying an extra full-document read on every online edit.
      if (
        !exact &&
        !options.replayAfterServerRead &&
        typeof navigator !== 'undefined' &&
        navigator.onLine === false
      ) {
        throw Object.assign(new Error('Sin conexión a internet.'), { code: 'unavailable' });
      }
      if (!exact) options.assertCanPublish?.();

      // Reconcile disjoint edits per field or movement ID only for ordinary day patches.
      const { baseRecord } = options;
      let committedPayload: DocumentData | undefined = sanitizedData;
      const resolvePlainPatch = (
        stored: DocumentData,
        sameVersion: boolean
      ): false | 'unchanged' | DocumentData => {
        // The SDK can repeat this callback. Only the final attempt decides the receipt.
        committedPayload = sanitizedData;
        if (expectedLastUpdated && !sameVersion && !baseRecord) return false;
        // Compare stored values before hydration. Defaults do not prove a field was saved.
        if (
          changedPaths.length &&
          stored.lastUpdated &&
          hasSameValuesAtPaths(stored, sanitizedPatch)
        ) {
          committedPayload = undefined;
          return 'unchanged';
        }
        if (sameVersion || !expectedLastUpdated) return sanitizedData;
        const current = docToRecord(stored, date);
        let mergedPayload: Record<string, unknown> | null = null;
        for (const path of changedPaths) {
          const storedValue = getValueAtPath(current, path);
          const baseValue = getValueAtPath(baseRecord, path);
          const incomingValue = sanitizedPatch[path];
          if (
            hasSameComparableValue(storedValue, baseValue) ||
            hasSameComparableValue(storedValue, incomingValue)
          ) {
            continue;
          }
          if (isMovementField(path)) {
            const mergedList = reconcileMovementListThreeWay(baseValue, storedValue, incomingValue);
            if (!mergedList) return false;
            mergedPayload ??= { ...sanitizedData };
            mergedPayload[path] = sanitizeForFirestore(mergedList);
            continue;
          }
          return false;
        }

        if (!mergedPayload) return sanitizedData;
        const projectedMovements = {
          discharges: (mergedPayload.discharges ??
            current.discharges ??
            []) as DailyRecord['discharges'],
          transfers: (mergedPayload.transfers ??
            current.transfers ??
            []) as DailyRecord['transfers'],
          cma: (mergedPayload.cma ?? current.cma ?? []) as DailyRecord['cma'],
        };
        if (findActiveMovementLineageConflicts(projectedMovements).length > 0) {
          return false;
        }
        committedPayload = mergedPayload;
        return committedPayload;
      };
      try {
        const committedBase = await withRetry(
          () =>
            updateRecordPartiallyAtomically(
              docRef,
              sanitizedData,
              expectedLastUpdated,
              staffing
                ? 'El censo cambió. Este cambio de dotación no se guardó. Recarga el censo y revisa la dotación antes de volver a guardar.'
                : exact
                  ? 'El egreso fue modificado por otro usuario. Recarga el censo antes de reclasificarlo.'
                  : 'El registro ha sido modificado por otro usuario. Por favor recarga la página.',
              staffing ? 'staffing update' : exact ? 'movement reclassification' : 'partial update',
              { ...(!exact && { resolvePlainPatch }), assertCanCommit: options.assertCanPublish }
            ),
          {
            ...(options.replayAfterServerRead ? { maxRetries: 0 } : {}),
            onRetry,
            shouldRetry: unlessSessionChanged(options, shouldRetryWrite),
          }
        );
        if (
          !options.returnCommittedRecord &&
          (!committedPayload || committedPayload === sanitizedData)
        )
          return;
        if (committedPayload)
          return await resolveAtomicPartialCommitReceipt(
            docRef,
            date,
            committedBase,
            committedPayload
          );
        const confirmed = docToRecord(committedBase, date);
        return createDirectFirestoreWriteReceipt(confirmed, new Date(confirmed.lastUpdated));
      } catch (error) {
        // Only a field of this edit holding another writer's value refuses it here.
        if (!exact && error instanceof ConcurrencyError) throw createFieldChangedElsewhereError();
        throw error;
      }
    };
    // A protected specialty decision already uses the authority callable. Its
    // rejection must never be retried as a legacy patch without that intent.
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
