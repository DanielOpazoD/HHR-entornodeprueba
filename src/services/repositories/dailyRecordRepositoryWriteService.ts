import { getForDate } from './dailyRecordRepositoryReadService';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { getRecordForDateStrict } from '@/services/storage/indexeddb/indexedDbRecordService';
import {
  saveRecordToFirestore,
  updateRecordPartial as updateRecordPartialToFirestore,
} from '@/services/storage/firestore/firestoreRecordWrites';
import { getRecordFromFirestore } from '@/services/storage/firestore/firestoreRecordQueries';
import { isFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import {
  createPartialUpdateDailyRecordCommand,
  createSaveDailyRecordCommand,
  type PartialUpdateDailyRecordOptions,
  type SaveDailyRecordOptions,
} from '@/services/repositories/contracts/dailyRecordCommands';
import {
  buildDailyRecordSyncContract,
  resolveRecordBaseRevision,
} from '@/services/storage/sync/syncTaskContractPolicy';
import {
  prepareDailyRecordForPersistence,
  preparePatchedRecordPersistence,
} from '@/services/repositories/dailyRecordPersistencePreparation';
import { runRemoteSaveIntegrityCheck } from '@/services/repositories/dailyRecordRemoteWriteController';
import { syncPatientsToMasterInBackground } from '@/services/repositories/dailyRecordMasterSyncController';
import {
  resolveBlockingFieldShrinkages,
  type FieldShrinkage,
} from '@/services/repositories/dailyRecordFieldShrinkageGuard';
import { buildBlockedWriteResult } from '@/services/repositories/dailyRecordWriteState';
import { persistLocalAndAttemptRemoteSync } from '@/services/repositories/dailyRecordRemotePersistenceController';
import { buildGranularPatchStaleVersionRetryHooks } from '@/services/repositories/dailyRecordStaleVersionRebase';
import { dailyRecordWriteLogger } from '@/services/repositories/repositoryLoggers';
import { DataRegressionError, VersionMismatchError } from '@/utils/integrityGuard';
import { AdmissionDatePolicyViolationError } from '@/domain/clinical-episode/admissionDatePolicy';
import {
  isMovementField,
  isMovementReclassificationPatch,
} from '@/domain/movements/movementReclassificationConcurrencyPolicy';
import { isDailyRecordBedTreePath } from '@/services/storage/firestore/firestoreDailyRecordAuthorityRouting';
import { runWithDailyRecordWriteLock } from '@/services/repositories/dailyRecordWriteCoordinator';
import { assertDailyRecordRepositoryWriteAccepted } from '@/services/repositories/contracts/dailyRecordResults';
import {
  buildGuardedDailyRecordPatchPolicy,
  buildGuardedDailyRecordRemoteWriteOptions,
  canRebaseManualSpecialtyIntent,
} from '@/services/repositories/dailyRecordGuardedCommandPolicy';
import { adoptAuthoritativeRecord } from '@/services/repositories/dailyRecordRepositoryAdoptionService';
import { ConcurrencyError } from '@/services/storage/syncErrorCatalog';
import { isValidRemoteAuthorityRecord } from '@/services/repositories/dailyRecordRemotePersistenceState';
import {
  assertAuthoringSessionCurrent,
  isAuthoringSessionCurrent,
} from '@/services/session/authoringSession';

export const buildMissingBasePartialUpdateResult = (date: string) =>
  buildBlockedWriteResult(date, 'No se encontró un registro local válido para aplicar el cambio.');

export const buildFieldShrinkageBlockedPartialUpdateResult = (
  date: string,
  shrinkages: FieldShrinkage[]
) => {
  const firstShrinkage = shrinkages[0];
  if (!firstShrinkage) {
    return buildBlockedWriteResult(
      date,
      'Se bloqueó una reducción sospechosa de texto clínico. Recarga antes de reintentar para evitar pérdida de información.'
    );
  }
  const error = new DataRegressionError(
    `Se bloqueó una reducción sospechosa de texto clínico (${firstShrinkage.prevLength} -> ${firstShrinkage.nextLength} caracteres). Recarga antes de reintentar para evitar pérdida de información.`,
    firstShrinkage.nextLength,
    firstShrinkage.prevLength
  );
  return buildBlockedWriteResult(date, error.message, error);
};

const resolvePartialUpdateBaseRecord = async (
  date: string,
  options: PartialUpdateDailyRecordOptions
): Promise<DailyRecord | null> => {
  if (options.baseRecord?.date === date) {
    if (options.specialtyIntent?.kind === 'manual') {
      const localRecord = await getRecordForDateStrict(date)
        .catch(() => getRecordForDateStrict(date))
        .catch(() => null);
      if (
        isValidRemoteAuthorityRecord(localRecord, date) &&
        (resolveRecordBaseRevision(localRecord) ?? -1) >
          (resolveRecordBaseRevision(options.baseRecord) ?? -1) &&
        canRebaseManualSpecialtyIntent(options.specialtyIntent, options.baseRecord, localRecord)
      ) {
        return localRecord;
      }
    }
    return options.baseRecord;
  }

  return getForDate(date);
};

const saveDetailedWithinLock = async (
  record: DailyRecord,
  expectedLastUpdated: string | undefined,
  options: SaveDailyRecordOptions
) => {
  const command = createSaveDailyRecordCommand(record, expectedLastUpdated ?? record.lastUpdated);
  let validatedRecord: DailyRecord = command.record;
  try {
    const currentLocalRecord = await getRecordForDateStrict(command.date);
    validatedRecord = prepareDailyRecordForPersistence(
      command.record,
      command.date,
      currentLocalRecord
    );
    await runRemoteSaveIntegrityCheck(command.date, validatedRecord);
  } catch (err) {
    if (
      err instanceof DataRegressionError ||
      err instanceof VersionMismatchError ||
      err instanceof AdmissionDatePolicyViolationError
    ) {
      return buildBlockedWriteResult(command.date, err.message, err);
    }
    throw err;
  }

  const syncContract = buildDailyRecordSyncContract(validatedRecord, {
    expectedVersion: command.expectedLastUpdated,
    changedPaths: ['*'],
  });
  const { result, next } = await persistLocalAndAttemptRemoteSync({
    change: {
      date: command.date,
      record: validatedRecord,
      changedPaths: ['*'],
      expectedVersion: command.expectedLastUpdated,
    },
    authoringSession: options.authoringSession,
    remote: {
      remoteWrite: () =>
        saveRecordToFirestore(validatedRecord, command.expectedLastUpdated, {
          syncContract,
          origin: options.writeOrigin,
          assertCanPublish: () => assertAuthoringSessionCurrent(options.authoringSession),
        }),
      readRemoteConfirmedRecord: () => getRecordFromFirestore(command.date, { source: 'server' }),
      onRemoteFailure: err =>
        dailyRecordWriteLogger.warn(`Firestore sync failed for ${command.date}`, err),
    },
    policy: {
      requireConfirmedRecord: options.requireConfirmedRecord,
      allowConflictAutoMerge: !options.rayenStructuralWriteGuard,
      remoteAuthorityFirst: Boolean(options.rayenStructuralWriteGuard),
    },
  });
  if (next === 'continue' && isAuthoringSessionCurrent(options.authoringSession)) {
    syncPatientsToMasterInBackground(validatedRecord);
  }
  return result;
};

export const saveDetailed = (
  record: DailyRecord,
  expectedLastUpdated: string | undefined,
  options: SaveDailyRecordOptions
) =>
  runWithDailyRecordWriteLock(record.date, options.dailyRecordWriteLease, () =>
    saveDetailedWithinLock(record, expectedLastUpdated, options)
  );

export const save = async (...args: Parameters<typeof saveDetailed>): Promise<void> =>
  assertDailyRecordRepositoryWriteAccepted(await saveDetailed(...args));

const updatePartialDetailedWithinLock = async (
  date: string,
  partialData: DailyRecordPatch,
  options: PartialUpdateDailyRecordOptions
) => {
  const readServerRecord = () => getRecordFromFirestore(date, { source: 'server' });
  const command = createPartialUpdateDailyRecordCommand(date, partialData);
  let current = await resolvePartialUpdateBaseRecord(command.date, options);

  if (!current) {
    dailyRecordWriteLogger.warn(`No record found for ${command.date}; partial update aborted`);
    return buildMissingBasePartialUpdateResult(command.date);
  }

  if (options.specialtyIntent?.kind === 'manual') {
    if (!isFirestoreEnabled()) {
      throw new Error('La autoridad remota no está disponible para esta escritura clínica.');
    }
    const observedRecord = current;
    if (resolveRecordBaseRevision(current) === undefined) {
      const remoteRecord = await readServerRecord();
      if (!isValidRemoteAuthorityRecord(remoteRecord, command.date)) {
        throw new Error('No se pudo verificar la versión remota del censo. Vuelve a intentarlo.');
      }
      current = remoteRecord;
    }
    if (!canRebaseManualSpecialtyIntent(options.specialtyIntent, observedRecord, current)) {
      throw new ConcurrencyError(
        'El paciente o su especialidad cambió. Revisa el censo antes de volver a elegir.',
        'semantic_conflict'
      );
    }
  }

  let validatedRecord: DailyRecord;
  let mergedPatches: DailyRecordPatch;
  try {
    ({ record: validatedRecord, mergedPatches } = preparePatchedRecordPersistence(
      current,
      command.date,
      command.patch
    ));
  } catch (err) {
    if (err instanceof AdmissionDatePolicyViolationError) {
      return buildBlockedWriteResult(command.date, err.message, err);
    }
    throw err;
  }
  const semanticChangedPaths = Object.keys(command.patch);
  const syncContract = buildDailyRecordSyncContract(validatedRecord, {
    expectedVersion: current.lastUpdated,
    changedPaths: semanticChangedPaths,
  });
  const guardedCommandPolicy = buildGuardedDailyRecordPatchPolicy({
    patch: command.patch,
    mergedPatches,
    baseRecord: current,
    options,
    readRemoteRecord: readServerRecord,
    mutationId: syncContract.mutationId,
  });
  const isReclassification = isMovementReclassificationPatch(command.patch);
  const isAtomicBedMovement =
    semanticChangedPaths.some(isMovementField) &&
    semanticChangedPaths.some(isDailyRecordBedTreePath);
  const remoteWriteOptions = buildGuardedDailyRecordRemoteWriteOptions({
    options,
    policy: guardedCommandPolicy,
    syncContract,
    isReclassification,
    baseRecord: current,
  });
  remoteWriteOptions.allowDeltaResponse = true;

  const suspiciousShrinkages = await resolveBlockingFieldShrinkages(
    command.date,
    current,
    mergedPatches
  );
  if (suspiciousShrinkages.length > 0) {
    return buildFieldShrinkageBlockedPartialUpdateResult(command.date, suspiciousShrinkages);
  }

  const { result } = await persistLocalAndAttemptRemoteSync({
    change: {
      date: command.date,
      record: validatedRecord,
      changedPaths: semanticChangedPaths,
      expectedVersion: current.lastUpdated,
    },
    authoringSession: options.authoringSession,
    remote: {
      remoteWrite: () =>
        updateRecordPartialToFirestore(
          command.date,
          guardedCommandPolicy.remoteAuthorityPatch,
          current.lastUpdated,
          remoteWriteOptions
        ),
      readRemoteConfirmedRecord: readServerRecord,
      onRemoteFailure: err =>
        dailyRecordWriteLogger.warn(`Firestore partial update failed for ${command.date}`, err),
    },
    adoption: {
      resolveAlreadyAppliedRemoteRecord: guardedCommandPolicy.resolveAlreadyAppliedRemoteRecord,
      adoptRemoteAuthorityRecord: authoritativeRecord =>
        adoptAuthoritativeRecord(
          authoritativeRecord,
          guardedCommandPolicy.buildLocalAdoptionPatch(authoritativeRecord),
          { isCurrent: () => isAuthoringSessionCurrent(options.authoringSession) }
        ),
    },
    staleVersion: buildGranularPatchStaleVersionRetryHooks({
      date: command.date,
      options,
      policy: guardedCommandPolicy,
      isReclassification,
      semanticChangedPaths,
      baseRecord: current,
      syncContract,
    }),
    policy: {
      requireConfirmedRecord: guardedCommandPolicy.requireConfirmedRecord,
      allowConflictAutoMerge:
        !isReclassification &&
        !isAtomicBedMovement &&
        !options.specialtyIntent &&
        !options.requireAtomicCas &&
        !guardedCommandPolicy.requireAtomicCas,
      remoteAuthorityFirst: guardedCommandPolicy.remoteAuthorityFirst,
    },
  });
  return result;
};

export const updatePartialDetailed = (
  date: string,
  partialData: DailyRecordPatch,
  options: PartialUpdateDailyRecordOptions
) =>
  runWithDailyRecordWriteLock(date, options.dailyRecordWriteLease, () =>
    updatePartialDetailedWithinLock(date, partialData, options)
  );
export const updatePartial = async (
  ...args: Parameters<typeof updatePartialDetailed>
): Promise<void> => assertDailyRecordRepositoryWriteAccepted(await updatePartialDetailed(...args));
