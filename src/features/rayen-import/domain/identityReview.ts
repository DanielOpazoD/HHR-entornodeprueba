import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import type { RayenManualReview } from '@/types/domain/rayenSync';
import type { RayenEncounter } from '../contracts/rayenSnapshot';
import type { RecoveryCase } from './rayenRecoveryCases';
import { formatRut, isSameRut, isValidRut, normalizeRut } from '@/utils/rutUtils';
import { isNeonatalPatient } from './clinicalCribMaternalAssociation';
import { fingerprint } from './clinicalIncrementalSync';
import { reviewApplies, signReview } from './reviewReceipt';

export const identityEvidence = (patient: PatientData, document: string, name: string) =>
  fingerprint([
    patient.clinicalEpisodeId,
    patient.patientName,
    patient.birthDate,
    normalizeRut(document),
    name,
  ]);

export function identityConflict(patient: PatientData, encounter: RayenEncounter, day: string) {
  if (
    !encounter.encounterId ||
    encounter.encounterId !== patient.clinicalEpisodeId ||
    isNeonatalPatient(patient) ||
    encounter.clinicalCribParentBedId ||
    patient.documentType === 'Pasaporte' ||
    encounter.documentType === 'Pasaporte' ||
    !isValidRut(patient.rut) ||
    !isValidRut(encounter.run) ||
    isSameRut(patient.rut, encounter.run)
  )
    return;
  const name = [
    encounter.firstGivenName,
    encounter.nextGivenNames,
    encounter.firstFamilyName,
    encounter.secondFamilyName,
  ]
    .filter(Boolean)
    .join(' ')
    .slice(0, 240);
  const review = patient.identityReview;
  const differentBirth =
    !!patient.birthDate && !!encounter.birthDate && patient.birthDate !== encounter.birthDate;
  if (
    !differentBirth &&
    review &&
    patient.documentManualOverride &&
    reviewApplies(patient, review, day) &&
    review.evidence === identityEvidence(patient, encounter.run, name)
  )
    return;
  return {
    patientName: name,
    diagnostic: { source: differentBirth ? 'identity-ambiguous' : 'identity' },
    reason: differentBirth
      ? 'Difieren el RUT y la fecha de nacimiento. Verifica los datos en origen.'
      : 'Dos RUT distintos para el mismo episodio. Verifica la identidad antes de sincronizar.',
  };
}

export function uniqueOwner(record: DailyRecord, patient: PatientData, documents = [patient.rut]) {
  return (
    !isNeonatalPatient(patient) &&
    !!patient.clinicalEpisodeId &&
    !!patient.rut?.trim() &&
    Object.values(record.beds).every(bed =>
      [bed, bed.clinicalCrib].every(
        other =>
          !other ||
          other === patient ||
          (other.clinicalEpisodeId !== patient.clinicalEpisodeId &&
            !documents.some(
              doc =>
                isSameRut(doc, other.rut) ||
                doc.trim().toUpperCase() === other.rut?.trim().toUpperCase()
            ))
      )
    )
  );
}

export function canConfirmIdentity(record: DailyRecord, item: RecoveryCase) {
  const p = record.beds[item.bed];
  const ids = item.identity;
  return (
    !!p &&
    !!ids &&
    item.kind === 'identity' &&
    p.clinicalEpisodeId === item.episode &&
    !p.isBlocked &&
    !item.crib &&
    !p.clinicalCrib &&
    !isNeonatalPatient(p) &&
    p.documentType !== 'Pasaporte' &&
    isValidRut(ids.localDocument) &&
    isValidRut(ids.sourceDocument) &&
    [ids.localDocument, ids.sourceDocument].some(doc => isSameRut(doc, p.rut)) &&
    uniqueOwner(record, p, [ids.localDocument, ids.sourceDocument])
  );
}

export function identityPatch(
  record: DailyRecord,
  item: RecoveryCase,
  typed: string,
  receipt: RayenManualReview
): DailyRecordPatch {
  const ids = item.identity;
  if (
    !ids ||
    !canConfirmIdentity(record, item) ||
    !isValidRut(typed) ||
    ![ids.localDocument, ids.sourceDocument].some(doc => isSameRut(doc, typed))
  )
    throw new Error('Identidad sin verificar');
  const p = record.beds[item.bed]!;
  const rut = formatRut(normalizeRut(typed));
  const prefix = 'beds.' + item.bed + '.';
  const signed = signReview(
    { ...p, rut },
    receipt,
    p.identityReview,
    'RUT verificado · ' + rut,
    'Identidad verificada'
  );
  const patch: DailyRecordPatch = {};
  patch[prefix + 'rut'] = rut;
  patch[prefix + 'documentManualOverride'] = true;
  patch[prefix + 'identityReview'] = { ...signed, ...ids };
  return patch;
}
