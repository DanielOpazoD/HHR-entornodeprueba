import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import type { RayenManualReview } from '@/types/domain/rayenSync';
import type { RayenEncounter } from '../contracts/rayenSnapshot';
import type { RecoveryCase } from './rayenRecoveryCases';
import { formatRut, hasNonRutLetter, isSameRut, isValidRut, normalizeRut } from '@/utils/rutUtils';
import { isNeonatalPatient } from './clinicalCribMaternalAssociation';
import { fingerprint } from './clinicalIncrementalSync';
import { reviewApplies, signReview, reviewSubject } from './reviewReceipt';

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

// Scope the index to this record. Even a blocked bed or crib can make a document ambiguous.
export function indexReviewOwners(record: DailyRecord) {
  const owners = new Map<string, PatientData | null>();
  const documentKey = (value: string) =>
    hasNonRutLetter(value) ? value.trim().toUpperCase() : normalizeRut(value);
  const add = (key: string, patient: PatientData) =>
    owners.set(key, owners.has(key) ? null : patient);
  for (const bed of Object.values(record.beds)) {
    for (const patient of [bed, bed?.clinicalCrib]) {
      if (!patient) continue;
      if (patient.clinicalEpisodeId) add('episode:' + patient.clinicalEpisodeId, patient);
      add('document:' + documentKey(patient.rut ?? ''), patient);
    }
  }
  return (patient: PatientData, documents = [patient.rut]) =>
    !!patient.clinicalEpisodeId &&
    !!patient.rut?.trim() &&
    !isNeonatalPatient(patient) &&
    owners.get('episode:' + patient.clinicalEpisodeId) === patient &&
    documents.every(doc => {
      const key = 'document:' + documentKey(doc);
      return !owners.has(key) || owners.get(key) === patient;
    });
}

export const matchesReviewDocument = (ids: NonNullable<RecoveryCase['identity']>, value: string) =>
  isValidRut(value) &&
  (isSameRut(ids.localDocument, value) || isSameRut(ids.sourceDocument, value));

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
    p.documentType !== 'Pasaporte' &&
    isValidRut(ids.localDocument) &&
    isValidRut(ids.sourceDocument) &&
    [ids.localDocument, ids.sourceDocument].some(doc => isSameRut(doc, p.rut)) &&
    indexReviewOwners(record)(p, [ids.localDocument, ids.sourceDocument])
  );
}

export function identityPatch(
  record: DailyRecord,
  item: RecoveryCase,
  typed: string,
  receipt: RayenManualReview
): DailyRecordPatch {
  const ids = item.identity;
  if (!ids || !canConfirmIdentity(record, item) || !matchesReviewDocument(ids, typed))
    throw new Error('Identidad sin verificar');
  const p = reviewSubject(record, item, receipt);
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
