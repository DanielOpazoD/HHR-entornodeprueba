import type { PatientData } from '@/types/domain/patient';
import { hasPassportShapeBeforeLetterRule, isValidRut } from '@/utils/rutUtils';

/**
 * Eloísa opens a newborn's episode at birth, before Registro Civil issues a RUN, and may show a
 * delivery-receipt folio or a typo as its identification. For a newborn, a number that is neither
 * a valid RUN nor a passport by its earlier shape is never the child's own document (#1508/#1530).
 */
export const isUnusableNewbornRun = (run: string): boolean =>
  Boolean(run.trim()) && !hasPassportShapeBeforeLetterRule(run) && !isValidRut(run);

export const normalizeNeonatalLabel = (value: string | null | undefined): string =>
  (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const PLACEHOLDER_LABELS = new Set([
  '',
  'NN',
  'N N',
  'RN',
  'R N',
  'PACIENTE NN',
  'RECIEN NACIDO',
  'RN NN',
  'R N NN',
  'RN SIN NOMBRE',
  'SIN NOMBRE',
]);

/**
 * Recognizes generic neonatal placeholders ("NN", "N.N.", "RN", "Paciente NN", empty)
 * by exact normalized match. Caller must already know the patient is in a neonatal context
 * so an adult named "NN" is never treated as a newborn.
 */
export const isNeonatalPlaceholderName = (name: string | null | undefined): boolean =>
  PLACEHOLDER_LABELS.has(normalizeNeonatalLabel(name));

/** Extracts the mother's name from "RN de <Mother>", "Rn De <Mother>", "R.N. de <Mother>". */
export const extractMaternalNameFromRnLabel = (
  name: string | null | undefined
): string | undefined => {
  const match = /^\s*R\.?\s*N\.?\s+de\s+(.+)$/i.exec((name ?? '').trim());
  const extracted = match?.[1]?.trim();
  return extracted && !isNeonatalPlaceholderName(extracted) ? extracted : undefined;
};

/** The fields that tell a newborn apart; census and CUDYR report rows both carry them. */
export interface NeonatalSignals {
  bedMode?: string;
  neonatalPlacementDecision?: unknown;
  neonatalMaternalRut?: string;
  patientName?: string;
  age?: string;
}

/** Known RN labels/decisions and neonatal age prove the role, never the physical bed alone. */
export const isNeonatalPatient = (patient: NeonatalSignals): boolean =>
  patient.bedMode === 'Cuna' ||
  Boolean(patient.neonatalPlacementDecision || patient.neonatalMaternalRut) ||
  Boolean(extractMaternalNameFromRnLabel(patient.patientName)) ||
  /^\d+d$/.test(patient.age ?? '');

export const isMaternalCandidatePatient = (
  patient: Pick<
    Partial<PatientData>,
    | 'bedMode'
    | 'neonatalPlacementDecision'
    | 'neonatalMaternalRut'
    | 'patientName'
    | 'age'
    | 'isBlocked'
    | 'biologicalSex'
  >
): boolean =>
  !isNeonatalPatient(patient) && !patient.isBlocked && patient.biologicalSex !== 'Masculino';

/** Only an established pair of episodes can supersede the previously recorded maternal RUN. */
export const linkedMaternalRut = (
  parent: Partial<PatientData> | undefined,
  episode: string
): string | undefined => {
  const crib = parent?.clinicalCrib;
  const link = crib?.neonatalPlacementDecision;
  return parent?.clinicalEpisodeId &&
    crib?.clinicalEpisodeId === episode &&
    link?.kind === 'mother' &&
    link.clinicalEpisodeId === episode &&
    link.parentEpisodeId === parent.clinicalEpisodeId &&
    isMaternalCandidatePatient(parent) &&
    parent.documentType !== 'Pasaporte' &&
    isValidRut(parent.rut ?? '')
    ? parent.rut
    : undefined;
};
