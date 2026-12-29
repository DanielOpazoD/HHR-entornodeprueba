import type { PatientData } from '@/types/domain/patient';

import { isNeonatalPatient, newbornOwnRut } from './clinicalCribMaternalAssociation';
import { hasRegisteredNeonatalDocument } from './neonatalIdentityPolicy';
import type { FieldChange, MoveEntry } from '../contracts/censusImportDiff';

import {
  hasNonRutLetter,
  hasPassportShapeBeforeLetterRule,
  isSameDocument,
  isValidRut,
  normalizeRut,
} from '@/utils/rutUtils';
import { isDismissedTreatingPhysician } from '@/shared/census/treatingPhysicianDismissal';
import { hasNewerSourceDiagnosisThanOverrideBase } from '@/shared/census/diagnosisManualOverridePolicy';
import { normalizePatientUpcForBed } from '@/shared/census/upcBedPolicy';
import { rayenToPatientData } from '../mapping/rayenToPatientData';
import { matchesCensusEpisodeIdentity, normalizePatientRut } from './censusPatientIdentityIndex';

/** Relocation preserves notes and classification while replacing the former source location. */
export const patientAfterBedMove = (
  source: PatientData,
  move: MoveEntry,
  reference: Date
): PatientData => {
  const placement = rayenToPatientData(move.source, reference);
  return normalizePatientUpcForBed(
    {
      ...source,
      // A newborn carries no number that cannot be its own document into its new bed.
      rut: newbornOwnRut(source),
      ...(!source.clinicalEpisodeId && matchesCensusEpisodeIdentity(source, placement.patient)
        ? { clinicalEpisodeId: placement.patient.clinicalEpisodeId }
        : {}),
      ...(placement.bedId === move.toBedId ? { location: placement.patient.location } : {}),
    },
    move.toBedId
  );
};

const DIAGNOSIS_FIELDS = ['pathology', 'cie10Code', 'cie10Description'] as const;

/** Rayen-owned fields. Specialty (including a manual blank) belongs to HHR server decisions. */
const SYNCABLE_FIELDS: Array<keyof PatientData> = [
  'patientName',
  'firstName',
  'lastName',
  'secondLastName',
  'namePartsSource',
  'rut',
  'documentType',
  'birthDate',
  'age',
  'biologicalSex',
  'admissionDate',
  'admissionTime',
  ...DIAGNOSIS_FIELDS,
  'treatingPhysicianId',
  'treatingPhysicianName',
  'isIsolated',
  'isolationType',
  'isolationMicroorganism',
  'clinicalEpisodeId',
];

const diagnosisFields = new Set<keyof PatientData>(DIAGNOSIS_FIELDS);
const isPhysicianField = (field: keyof PatientData) =>
  field === 'treatingPhysicianId' || field === 'treatingPhysicianName';
const isDocumentField = (field: keyof PatientData) => field === 'rut' || field === 'documentType';

export const diffSyncablePatientFields = (
  current: PatientData,
  incoming: PatientData
): FieldChange[] => {
  const changes: FieldChange[] = [];
  const dismissedPhysician = isDismissedTreatingPhysician(current, incoming);
  const sameEpisodeForManualOverride =
    !current.clinicalEpisodeId ||
    !incoming.clinicalEpisodeId ||
    current.clinicalEpisodeId === incoming.clinicalEpisodeId;
  const supersededManualDiagnosis =
    sameEpisodeForManualOverride && hasNewerSourceDiagnosisThanOverrideBase(current, incoming);
  const preserveManualDiagnosis =
    current.diagnosisManualOverride === true &&
    sameEpisodeForManualOverride &&
    !supersededManualDiagnosis;
  // A valid RUN from the exact episode supersedes local RUN edits. An inferred
  // document from the legacy bridge cannot replace a manually identified passport.
  const validSourceRut = incoming.documentType !== 'Pasaporte' && isValidRut(incoming.rut);
  const preserveManualDocument =
    current.documentManualOverride &&
    sameEpisodeForManualOverride &&
    (!current.clinicalEpisodeId ||
      !incoming.clinicalEpisodeId ||
      current.documentType === 'Pasaporte' ||
      !validSourceRut);
  const neonatal = isNeonatalPatient(current) || isNeonatalPatient(incoming);
  const incompleteDocument =
    !neonatal &&
    (!incoming.rut?.trim() ||
      (current.documentType !== 'Pasaporte' &&
        incoming.documentType !== 'Pasaporte' &&
        !validSourceRut &&
        isValidRut(current.rut)));
  // The legacy bridge does not send a document type. Its inferred RUT is not evidence
  // against an already-identified numeric passport for the same patient and episode.
  const storedRut = normalizeRut(current.rut);
  const preservePassport =
    current.documentType === 'Pasaporte' &&
    Boolean(current.rut) &&
    normalizePatientRut(current.rut) === normalizePatientRut(incoming.rut) &&
    matchesCensusEpisodeIdentity(current, incoming);
  // Letters make a source document a passport from new cases on (owner, 2026-11-12). A value the
  // mapper read as a RUT until then (no leading letter, no two letters in a row) leaves the
  // document stored for this episode as it is, also when it kept an inner K. Passport formats keep
  // their earlier repair.
  const preserveStoredRut =
    Boolean(storedRut) &&
    (!hasNonRutLetter(current.rut ?? '') || current.documentType !== 'Pasaporte') &&
    hasNonRutLetter(incoming.rut ?? '') &&
    !hasPassportShapeBeforeLetterRule(incoming.rut ?? '') &&
    storedRut === normalizeRut(incoming.rut) &&
    matchesCensusEpisodeIdentity(current, incoming);
  const preserveDocument =
    incompleteDocument || preserveManualDocument || preservePassport || preserveStoredRut;
  // A missing name cannot erase a manual selection or a name verified for the same physician.
  const preservePhysicianName =
    !incoming.treatingPhysicianName &&
    (incoming.treatingPhysicianId || '') === (current.treatingPhysicianId || '') &&
    current.treatingPhysicianName;

  for (const field of SYNCABLE_FIELDS) {
    const from = current[field];
    const to = incoming[field];
    if (String(from ?? '') === String(to ?? '')) continue;
    if (preserveDocument && isDocumentField(field)) continue;
    if (dismissedPhysician && isPhysicianField(field)) continue;
    if (preserveManualDiagnosis && diagnosisFields.has(field)) continue;
    if ((field === 'clinicalEpisodeId' || field === 'birthDate' || field === 'age') && !to)
      continue;
    if (
      !incoming.patientName?.trim() &&
      ['patientName', 'firstName', 'lastName', 'secondLastName', 'namePartsSource'].includes(field)
    )
      continue;
    if ((field === 'cie10Code' || field === 'cie10Description') && !incoming.cie10Code) continue;
    if (field === 'treatingPhysicianName' && preservePhysicianName) continue;
    changes.push({ field, from, to });
  }
  if (supersededManualDiagnosis && changes.some(change => diagnosisFields.has(change.field))) {
    changes.push({ field: 'diagnosisManualOverride', from: true, to: undefined });
    if (current.diagnosisManualOverrideBase !== undefined) {
      changes.push({
        field: 'diagnosisManualOverrideBase',
        from: current.diagnosisManualOverrideBase,
        to: undefined,
      });
    }
  }
  if (
    incoming.neonatalMaternalRut &&
    current.neonatalMaternalRut !== incoming.neonatalMaternalRut
  ) {
    changes.push({
      field: 'neonatalMaternalRut',
      from: current.neonatalMaternalRut,
      to: incoming.neonatalMaternalRut,
    });
  }
  // Keep identity status consistent for this exact neonatal episode.
  if (
    neonatal &&
    current.clinicalEpisodeId === incoming.clinicalEpisodeId &&
    incoming.identityStatus &&
    current.identityStatus !== incoming.identityStatus
  ) {
    changes.push({
      field: 'identityStatus',
      from: current.identityStatus,
      to: incoming.identityStatus,
    });
  }
  return changes;
};

/**
 * Preserve all local clinical state (notes, CUDYR, devices, vitals, events, status, UPC,
 * specialty, manual overrides) when applying a whole-crib update from an older preview.
 */
const preserveReviewedCribEdits = (
  current: PatientData | undefined,
  preview: PatientData | undefined,
  incoming: PatientData | undefined
): PatientData | undefined => {
  if (!current || !incoming) return incoming;
  const currentEpisode = current.clinicalEpisodeId ?? '';
  const incomingEpisode = incoming.clinicalEpisodeId ?? '';
  const isManualOrLegacyHydration =
    Boolean(currentEpisode) &&
    (currentEpisode.startsWith('ep_') || currentEpisode.startsWith('legacy_ep_')) &&
    preview?.clinicalEpisodeId === currentEpisode &&
    Boolean(incomingEpisode) &&
    !incomingEpisode.startsWith('ep_') &&
    !incomingEpisode.startsWith('legacy_ep_');
  const sameCrib = currentEpisode
    ? currentEpisode === incomingEpisode || isManualOrLegacyHydration
    : Boolean(
        normalizeRut(current.rut) &&
        isSameDocument(current.rut, incoming.rut) &&
        current.admissionDate &&
        current.admissionDate === incoming.admissionDate &&
        (current.admissionTime ?? '') === (incoming.admissionTime ?? '')
      );
  if (!sameCrib) return incoming;
  // Start from `current` (carrying pending local/offline clinical edits) and merge only
  // Rayen-syncable fields plus structural neonatal metadata, preserving every clinical field.
  const baseForDiagnosisCheck = preview ?? current;
  const syncableChanges = diffSyncablePatientFields(current, incoming);
  const result = applyReviewedPatientChanges(current, incoming, syncableChanges);
  result.bedId = incoming.bedId;
  if (incoming.identityStatus) result.identityStatus = incoming.identityStatus;
  if (incoming.clinicalEpisodeId) result.clinicalEpisodeId = incoming.clinicalEpisodeId;
  if (
    incoming.neonatalPlacementDecision !== undefined &&
    JSON.stringify(current.neonatalPlacementDecision) ===
      JSON.stringify(preview?.neonatalPlacementDecision)
  ) {
    result.neonatalPlacementDecision = incoming.neonatalPlacementDecision;
  }
  if (
    current.diagnosisManualOverride === true &&
    (DIAGNOSIS_FIELDS.some(field => baseForDiagnosisCheck[field] !== current[field]) ||
      !hasNewerSourceDiagnosisThanOverrideBase(current, incoming))
  ) {
    result.pathology = current.pathology;
    result.cie10Code = current.cie10Code;
    result.cie10Description = current.cie10Description;
    result.diagnosisManualOverride = true;
    if (current.diagnosisManualOverrideBase)
      result.diagnosisManualOverrideBase = current.diagnosisManualOverrideBase;
  }
  const concurrentDocumentEdit =
    Boolean(preview) &&
    (current.rut !== preview!.rut || current.documentType !== preview!.documentType);
  if (concurrentDocumentEdit) {
    result.rut = current.rut;
    result.documentType = current.documentType;
    if (current.documentManualOverride) result.documentManualOverride = true;
    else delete result.documentManualOverride;
  }
  if (isNeonatalPatient(result)) {
    result.identityStatus = hasRegisteredNeonatalDocument(result, {
      allowLegacyPassportShape: true,
    })
      ? 'official'
      : 'provisional';
  }
  return result;
};

/** Apply a reviewed diff without turning source suggestions into specialty decisions. */
export const applyReviewedPatientChanges = (
  current: PatientData,
  incoming: PatientData,
  changes: FieldChange[]
): PatientData => {
  const merged: Partial<Record<keyof PatientData, unknown>> = { ...current };
  if (
    changes.some(
      change =>
        change.field === 'clinicalEpisodeId' &&
        change.to &&
        current.clinicalEpisodeId &&
        change.to !== current.clinicalEpisodeId
    )
  ) {
    delete merged.diagnosisManualOverride;
    delete merged.diagnosisManualOverrideBase;
    delete merged.documentManualOverride;
  }
  if (
    merged.documentManualOverride &&
    current.documentType !== 'Pasaporte' &&
    changes.some(c => c.field === 'rut' && c.from === current.rut && c.to === incoming.rut)
  ) {
    delete merged.documentManualOverride;
  }
  // Protect an edit made between preview and confirmation. A later source diagnosis can
  // clear the override only if all proposed fields still have their preview values.
  const protectDiagnosis =
    merged.diagnosisManualOverride === true &&
    (!changes.some(({ field, to }) => field === 'diagnosisManualOverride' && to === undefined) ||
      // A code-only proposal omits the unchanged text. That source text is its preview value.
      (!changes.some(c => c.field === 'pathology') && current.pathology !== incoming.pathology) ||
      changes.some(
        ({ field, from }) =>
          diagnosisFields.has(field) && String(current[field] ?? '') !== String(from ?? '')
      ));
  for (const { field, from, to } of changes) {
    const override = field === 'diagnosisManualOverride' || field === 'diagnosisManualOverrideBase';
    if (protectDiagnosis && (override || diagnosisFields.has(field))) continue;
    if (override && to === undefined) {
      delete merged[field];
      continue;
    }
    if (merged.documentManualOverride === true && isDocumentField(field)) continue;
    if (field === 'specialty' || field === 'specialtyAssignment') continue;
    if (isPhysicianField(field) && isDismissedTreatingPhysician(current, incoming)) continue;
    merged[field] =
      field === 'clinicalCrib'
        ? preserveReviewedCribEdits(
            current.clinicalCrib,
            from as PatientData | undefined,
            to as PatientData | undefined
          )
        : to;
  }
  return merged as PatientData;
};

export const mergeSyncablePatient = (current: PatientData, incoming: PatientData): PatientData =>
  applyReviewedPatientChanges(current, incoming, diffSyncablePatientFields(current, incoming));
