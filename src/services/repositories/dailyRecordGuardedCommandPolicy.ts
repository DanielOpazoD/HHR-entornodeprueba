import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { PatientData } from '@/types/domain/patient';
import type { PartialUpdateDailyRecordOptions } from '@/services/repositories/contracts/dailyRecordCommands';
import type { ClinicalCribCreateRequest } from '@/types/domain/intentionalBedClear';
import { assertAuthoringSessionCurrent } from '@/services/session/authoringSession';
import type { DailyRecordPartialWriteOptions } from '@/services/storage/firestore/firestoreDailyRecordAuthorityRouting';
import type { SyncTaskContract } from '@/services/storage/syncQueueTypes';
import type { SpecialtyManualIntent } from '@/types/domain/specialtyDecision';
import { Specialty } from '@/types/domain/patientClassification';
import { hasSameValuesAtPaths } from '@/services/repositories/conflictResolutionUtils';
import { prepareFirestorePartialData } from '@/services/storage/firestore/firestoreRecordWritePatchPolicy';
import { ConcurrencyError } from '@/services/storage/firestore/firestoreWriteSupport';
import { classifySyncError } from '@/services/storage/syncErrorCatalog';
import type { ResolveAlreadyAppliedRemoteRecord } from './dailyRecordRemotePersistenceState';

interface ManualClinicalCribCreationIntent {
  bedId: string;
  authorityPatch: Record<string, unknown>;
  request: ClinicalCribCreateRequest;
}

export interface GuardedDailyRecordPatchPolicy {
  remoteAuthorityPatch: DailyRecordPatch;
  buildLocalAdoptionPatch: (authoritativeRecord: DailyRecord) => DailyRecordPatch;
  resolveAlreadyAppliedRemoteRecord?: ResolveAlreadyAppliedRemoteRecord;
  requireConfirmedRecord: boolean;
  requireAtomicCas: boolean;
  remoteAuthorityFirst: boolean;
  clinicalCribCreate?: ClinicalCribCreateRequest;
}

export const buildGuardedDailyRecordRemoteWriteOptions = ({
  options,
  policy,
  syncContract,
  isReclassification,
  baseRecord,
}: {
  options: PartialUpdateDailyRecordOptions;
  policy: GuardedDailyRecordPatchPolicy;
  syncContract: SyncTaskContract;
  isReclassification: boolean;
  /** The record the patch was built on (see DailyRecordPartialWriteOptions.baseRecord). */
  baseRecord: DailyRecord;
}): DailyRecordPartialWriteOptions => ({
  syncContract,
  baseRecord,
  // Nothing is published once the session that wrote it has ended (the queue checks the same).
  assertCanPublish: () => assertAuthoringSessionCurrent(options.authoringSession),
  requireAtomicCas:
    isReclassification || Boolean(options.requireAtomicCas) || policy.requireAtomicCas,
  // Only confirmed writes take the committed record; plain local-first writes stay receipt-less.
  ...(policy.requireConfirmedRecord ? { returnCommittedRecord: true } : {}),
  ...(options.historyPolicy ? { historyPolicy: options.historyPolicy } : {}),
  ...(options.intentionalBedClear ? { intentionalBedClear: options.intentionalBedClear } : {}),
  ...(options.specialtyIntent ? { specialtyIntent: options.specialtyIntent } : {}),
  ...(policy.clinicalCribCreate ? { clinicalCribCreate: policy.clinicalCribCreate } : {}),
});

const normalizeIdentityValue = (value: unknown): string =>
  String(value ?? '')
    .trim()
    .toLowerCase();

const hasSamePatientAnchor = (left: PatientData | undefined, right: PatientData | undefined) =>
  Boolean(
    left &&
    right &&
    normalizeIdentityValue(left.clinicalEpisodeId) ===
      normalizeIdentityValue(right.clinicalEpisodeId) &&
    normalizeIdentityValue(left.rut) === normalizeIdentityValue(right.rut) &&
    normalizeIdentityValue(left.patientName) === normalizeIdentityValue(right.patientName) &&
    normalizeIdentityValue(left.firstSeenDate) === normalizeIdentityValue(right.firstSeenDate) &&
    normalizeIdentityValue(left.admissionDate) === normalizeIdentityValue(right.admissionDate) &&
    normalizeIdentityValue(left.admissionTime) === normalizeIdentityValue(right.admissionTime)
  );

const hasSameAuthorityPatch = (
  expectedPatch: Record<string, unknown>,
  remoteRecord: DailyRecord
): boolean => hasSameValuesAtPaths(remoteRecord, expectedPatch);

const getManualClinicalCribCreationIntent = (
  patch: DailyRecordPatch,
  baseRecord: DailyRecord,
  explicitCreate: PartialUpdateDailyRecordOptions['clinicalCribCreate']
): ManualClinicalCribCreationIntent | null => {
  if (!explicitCreate) return null;
  const path = `beds.${explicitCreate.bedId}.clinicalCrib`;
  const value = patch[path];
  if (
    baseRecord.beds[explicitCreate.bedId]?.clinicalCrib ||
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) {
    throw new ConcurrencyError(
      'La cuna cambió antes de confirmar su creación. Recargue el censo antes de intentarlo nuevamente.'
    );
  }
  return {
    bedId: explicitCreate.bedId,
    request: explicitCreate,
    authorityPatch: prepareFirestorePartialData({
      partialData: patch,
      clinicalEventsOnlyPatch: false,
      intentionalBedClear: undefined,
      clinicalCribCreate: true,
    }),
  };
};

const isManualClinicalCribCreationAlreadyApplied = (
  intent: ManualClinicalCribCreationIntent,
  baseRecord: DailyRecord,
  remoteRecord: DailyRecord | null
): remoteRecord is DailyRecord => {
  const baseBed = baseRecord.beds[intent.bedId];
  const remoteBed = remoteRecord?.beds[intent.bedId];
  return Boolean(
    remoteRecord &&
    hasSamePatientAnchor(baseBed, remoteBed) &&
    remoteBed?.clinicalCrib &&
    hasSameAuthorityPatch(intent.authorityPatch, remoteRecord)
  );
};

const isIntentionalClearAlreadyApplied = (
  options: PartialUpdateDailyRecordOptions,
  patch: DailyRecordPatch,
  record: DailyRecord | null
): record is DailyRecord => {
  const intent = options.intentionalBedClear;
  if (!intent || !record) return false;
  const remoteBed = record.beds[intent.bedId];
  if (intent.target === 'clinicalCrib') return !remoteBed?.clinicalCrib;
  return Boolean(remoteBed && !remoteBed.clinicalCrib && hasSameValuesAtPaths(record, patch));
};

const specialtyPatient = (record: DailyRecord, intent: SpecialtyManualIntent) =>
  intent.target === 'clinicalCrib'
    ? record.beds[intent.bedId]?.clinicalCrib
    : record.beds[intent.bedId];

/** Keep the server-confirmed reconciled movement lists when adopting a merged partial write. */
const withConfirmedMovementLists = (
  authoritativeRecord: DailyRecord,
  patch: DailyRecordPatch
): DailyRecordPatch => {
  const hasDischarges = Object.prototype.hasOwnProperty.call(patch, 'discharges');
  const hasTransfers = Object.prototype.hasOwnProperty.call(patch, 'transfers');
  const hasCma = Object.prototype.hasOwnProperty.call(patch, 'cma');
  if (!hasDischarges && !hasTransfers && !hasCma) return patch;
  return {
    ...patch,
    ...(hasDischarges ? { discharges: authoritativeRecord.discharges } : {}),
    ...(hasTransfers ? { transfers: authoritativeRecord.transfers } : {}),
    ...(hasCma ? { cma: authoritativeRecord.cma } : {}),
  };
};

/** Protect server-owned consequences locally without broadening the scalar remote command. */
const buildSpecialtyAdoptionPatch = (
  record: DailyRecord,
  patch: DailyRecordPatch,
  intent: SpecialtyManualIntent | undefined
): DailyRecordPatch => {
  if (!intent) return patch;
  const patient = specialtyPatient(record, intent);
  if (!patient || patient.clinicalEpisodeId !== intent.episodeId) {
    throw new ConcurrencyError(
      'La especialidad confirmada pertenece a otro episodio.',
      'semantic_conflict'
    );
  }
  const fields: Array<keyof PatientData> = ['specialty', 'specialtyAssignment'];
  if (intent.kind === 'manual') {
    fields.push('secondarySpecialty');
    if (intent.value !== Specialty.GINECOBSTETRICIA) {
      fields.push('ginecobstetriciaType', 'deliveryRoute', 'deliveryDate', 'deliveryCesareanLabor');
    }
  }
  const root = `beds.${intent.bedId}${intent.target === 'clinicalCrib' ? '.clinicalCrib' : ''}`;
  return {
    ...patch,
    ...Object.fromEntries(fields.map(field => [`${root}.${field}`, patient[field]])),
  } as DailyRecordPatch;
};

const specialtyDecisionId = (patient: PatientData): string | null => {
  const decision = patient.specialtyAssignment;
  return decision?.schemaVersion === 3 &&
    decision.episodeId === patient.clinicalEpisodeId &&
    decision.decisionId?.trim() &&
    /^\d{4}-\d{2}-\d{2}$/.test(decision.recordDate) &&
    ['manual', 'rule', 'manual_ai'].includes(decision.source)
    ? decision.decisionId
    : null;
};

/** A newer census revision may be reused only while the displayed decision is unchanged. */
export const canRebaseManualSpecialtyIntent = (
  intent: SpecialtyManualIntent,
  baseRecord: DailyRecord,
  remoteRecord: DailyRecord
): boolean => {
  const basePatient = specialtyPatient(baseRecord, intent);
  const remotePatient = specialtyPatient(remoteRecord, intent);
  return Boolean(
    intent.kind === 'manual' &&
    intent.episodeId &&
    remoteRecord.date === baseRecord.date &&
    basePatient?.clinicalEpisodeId === intent.episodeId &&
    remotePatient?.clinicalEpisodeId === intent.episodeId &&
    specialtyDecisionId(basePatient) === intent.expectedDecisionId &&
    specialtyDecisionId(remotePatient) === intent.expectedDecisionId &&
    basePatient.specialty === remotePatient.specialty
  );
};

const isSpecialtyDecisionAlreadyApplied = (
  intent: SpecialtyManualIntent,
  date: string,
  mutationId: string | undefined,
  remoteRecord: DailyRecord | null
): remoteRecord is DailyRecord => {
  if (!mutationId || !remoteRecord || remoteRecord.date !== date) return false;
  const patient = specialtyPatient(remoteRecord, intent);
  const decision = patient?.specialtyAssignment;
  return Boolean(
    patient?.clinicalEpisodeId === intent.episodeId &&
    patient.specialty === intent.value &&
    decision?.schemaVersion === 3 &&
    decision.episodeId === intent.episodeId &&
    decision.decisionId === mutationId &&
    decision.recordDate === date &&
    decision.source === (intent.kind === 'manual' ? 'manual' : 'manual_ai')
  );
};

export const buildGuardedDailyRecordPatchPolicy = ({
  patch,
  mergedPatches,
  baseRecord,
  options,
  readRemoteRecord,
  mutationId,
}: {
  patch: DailyRecordPatch;
  mergedPatches: DailyRecordPatch;
  baseRecord: DailyRecord;
  options: PartialUpdateDailyRecordOptions;
  readRemoteRecord: () => Promise<DailyRecord | null>;
  mutationId?: string;
}): GuardedDailyRecordPatchPolicy => {
  const manualClinicalCribCreation = getManualClinicalCribCreationIntent(
    patch,
    baseRecord,
    options.clinicalCribCreate
  );
  const guardedCommand = Boolean(
    options.intentionalBedClear || manualClinicalCribCreation || options.specialtyIntent
  );
  const resolveAlreadyAppliedRemoteRecord = guardedCommand
    ? async (
        error: unknown,
        confirmedConflictRecord?: DailyRecord
      ): Promise<DailyRecord | null> => {
        const isAmbiguousRemoteOutcome = classifySyncError(error).category === 'network';
        if (!(error instanceof ConcurrencyError) && !isAmbiguousRemoteOutcome) return null;

        const remoteRecord = confirmedConflictRecord ?? (await readRemoteRecord());
        if (options.specialtyIntent) {
          return isSpecialtyDecisionAlreadyApplied(
            options.specialtyIntent,
            baseRecord.date,
            mutationId,
            remoteRecord
          )
            ? remoteRecord
            : null;
        }
        if (options.intentionalBedClear) {
          return isIntentionalClearAlreadyApplied(options, patch, remoteRecord)
            ? remoteRecord
            : null;
        }
        return manualClinicalCribCreation &&
          isManualClinicalCribCreationAlreadyApplied(
            manualClinicalCribCreation,
            baseRecord,
            remoteRecord
          )
          ? remoteRecord
          : null;
      }
    : undefined;

  // Destructive or exact create commands must not inherit unrelated persistence-repair fields.
  const auditOnly =
    options.requireRemoteAuthorityFirst &&
    patch.rayenSyncHistory !== undefined &&
    Object.keys(patch).every(path => path === 'rayenSyncHistory' || path === 'rayenSync');
  const remoteAuthorityPatch = manualClinicalCribCreation
    ? (manualClinicalCribCreation.authorityPatch as DailyRecordPatch)
    : options.intentionalBedClear || options.specialtyIntent
      ? patch
      : auditOnly && mergedPatches.dateTimestamp != null
        ? { ...patch, dateTimestamp: mergedPatches.dateTimestamp }
        : mergedPatches;
  return {
    remoteAuthorityPatch,
    buildLocalAdoptionPatch: authoritativeRecord =>
      buildSpecialtyAdoptionPatch(
        authoritativeRecord,
        withConfirmedMovementLists(authoritativeRecord, remoteAuthorityPatch),
        options.specialtyIntent
      ),
    resolveAlreadyAppliedRemoteRecord,
    requireConfirmedRecord: options.requireConfirmedRecord || guardedCommand,
    requireAtomicCas: Boolean(manualClinicalCribCreation || options.specialtyIntent),
    clinicalCribCreate: manualClinicalCribCreation?.request,
    remoteAuthorityFirst: Boolean(
      options.requireRemoteAuthorityFirst ||
      options.intentionalBedClear ||
      options.specialtyIntent ||
      manualClinicalCribCreation
    ),
  };
};
