import type { PatientData } from '@/types/domain/patient';

import { isNeonatalPatient, newbornOwnRut } from './clinicalCribMaternalAssociation';
import type { FieldChange, MoveEntry } from '../contracts/censusImportDiff';

import {
  hasNonRutLetter,
  hasPassportShapeBeforeLetterRule,
  isSameDocument,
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

const isDiagnosisField = (field: keyof PatientData) => DIAGNOSIS_FIELDS.some(key => key === field);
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
  // A deliberate manual document correction (RUT/Pasaporte) survives subsequent Eloísa
  // synchronizations for this same episode without blocking clinical updates.
  const preserveManualDocument =
    current.documentManualOverride === true && sameEpisodeForManualOverride;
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
  const preserveDocument = preserveManualDocument || preservePassport || preserveStoredRut;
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
    if (preserveManualDiagnosis && isDiagnosisField(field)) continue;
    if (field === 'clinicalEpisodeId' && !to) continue;
    if ((field === 'cie10Code' || field === 'cie10Description') && !incoming.cie10Code) continue;
    if (field === 'treatingPhysicianName' && preservePhysicianName) continue;
    changes.push({ field, from, to });
  }
  if (supersededManualDiagnosis && changes.some(change => isDiagnosisField(change.field))) {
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
    (isNeonatalPatient(current) || isNeonatalPatient(incoming)) &&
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

/** Preserve the fresh decision when applying a whole-crib update from an older preview. */
const preserveClinicalCribSpecialty = (
  current: PatientData | undefined,
  incoming: PatientData | undefined
): PatientData | undefined => {
  const sameCrib =
    current &&
    incoming &&
    (current.clinicalEpisodeId
      ? current.clinicalEpisodeId === incoming.clinicalEpisodeId
      : Boolean(
          normalizeRut(current.rut) &&
          isSameDocument(current.rut, incoming.rut) &&
          current.admissionDate &&
          current.admissionDate === incoming.admissionDate &&
          (current.admissionTime ?? '') === (incoming.admissionTime ?? '')
        ));
  const cribPreservesManualDiagnosis = Boolean(
    sameCrib &&
    current.diagnosisManualOverride === true &&
    !hasNewerSourceDiagnosisThanOverrideBase(current, incoming)
  );
  return sameCrib
    ? {
        ...incoming,
        specialty: current.specialty,
        specialtyAssignment: current.specialtyAssignment,
        ...(cribPreservesManualDiagnosis
          ? {
              pathology: current.pathology,
              cie10Code: current.cie10Code,
              cie10Description: current.cie10Description,
              diagnosisManualOverride: true,
              ...(current.diagnosisManualOverrideBase
                ? { diagnosisManualOverrideBase: current.diagnosisManualOverrideBase }
                : {}),
            }
          : {}),
        ...(current.documentManualOverride
          ? {
              rut: current.rut,
              documentType: current.documentType,
              documentManualOverride: true,
            }
          : {}),
      }
    : incoming;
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
  // Protect an edit made between preview and confirmation. A later source diagnosis can
  // clear the override only if all proposed fields still have their preview values.
  const protectDiagnosis =
    merged.diagnosisManualOverride === true &&
    (!changes.some(({ field, to }) => field === 'diagnosisManualOverride' && to === undefined) ||
      DIAGNOSIS_FIELDS.some(key => {
        const change = changes.find(change => change.field === key);
        return change && String(current[key] ?? '') !== String(change.from ?? '');
      }));
  for (const { field, to } of changes) {
    const override = field === 'diagnosisManualOverride' || field === 'diagnosisManualOverrideBase';
    if (protectDiagnosis && (override || isDiagnosisField(field))) continue;
    if (override && to === undefined) {
      delete merged[field];
      continue;
    }
    if (merged.documentManualOverride === true && isDocumentField(field)) continue;
    if (field === 'specialty' || field === 'specialtyAssignment') continue;
    if (isPhysicianField(field) && isDismissedTreatingPhysician(current, incoming)) continue;
    merged[field] =
      field === 'clinicalCrib'
        ? preserveClinicalCribSpecialty(current.clinicalCrib, to as PatientData | undefined)
        : to;
  }
  return merged as PatientData;
};

export const mergeSyncablePatient = (current: PatientData, incoming: PatientData): PatientData =>
  applyReviewedPatientChanges(current, incoming, diffSyncablePatientFields(current, incoming));
