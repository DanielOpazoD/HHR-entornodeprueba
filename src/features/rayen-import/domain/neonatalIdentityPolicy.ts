import type { PatientData } from '@/types/domain/patient';
import { hasPassportShapeBeforeLetterRule, isValidRut, normalizeRut } from '@/utils/rutUtils';
import { withLocalNameParts } from '../mapping/rayenToPatientData';

/**
 * Eloísa opens a newborn's episode at birth, before Registro Civil issues a RUN, and may show a
 * delivery-receipt folio or a typo as its identification. For a newborn, a number that is neither
 * a valid RUN nor a passport by its earlier shape is never the child's own document (#1508/#1530).
 */
export const isUnusableNewbornRun = (run: string): boolean =>
  Boolean(run.trim()) && !hasPassportShapeBeforeLetterRule(run) && !isValidRut(run);

const normalizeLabel = (value: string | null | undefined): string =>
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
  PLACEHOLDER_LABELS.has(normalizeLabel(name));

/** Extracts the mother's name from "RN de <Mother>", "Rn De <Mother>", "R.N. de <Mother>". */
export const extractMaternalNameFromRnLabel = (
  name: string | null | undefined
): string | undefined => {
  const match = /^\s*R\.?\s*N\.?\s+de\s+(.+)$/i.exec((name ?? '').trim());
  const extracted = match?.[1]?.trim();
  return extracted && !isNeonatalPlaceholderName(extracted) ? extracted : undefined;
};

/** Builds an HHR-generated "RN de <Mother>" name without Eloísa part attribution. */
export const formatRnOfMotherName = (
  motherName: string
): Pick<
  PatientData,
  'patientName' | 'firstName' | 'lastName' | 'secondLastName' | 'namePartsSource'
> => ({
  patientName: `RN de ${motherName.trim()}`,
  firstName: '',
  lastName: '',
  secondLastName: '',
  namePartsSource: undefined,
});

const labelTokens = (value: string): string[] =>
  normalizeLabel(value)
    .split(' ')
    .filter(token => token.length > 0);

/**
 * True when both names are maternal "RN de ..." labels and the incoming label strictly
 * completes the stored mother tokens (e.g. "RN de María" -> "Rn De María Pérez Soto").
 */
export const isMoreCompleteMaternalRnName = (
  currentName: string | null | undefined,
  incomingName: string | null | undefined
): boolean => {
  const currentMother = extractMaternalNameFromRnLabel(currentName);
  const incomingMother = extractMaternalNameFromRnLabel(incomingName);
  if (!currentMother || !incomingMother) return false;
  const currentTokens = labelTokens(currentMother);
  const incomingTokens = labelTokens(incomingMother);
  if (currentTokens.length === 0 || incomingTokens.length <= currentTokens.length) return false;
  const incomingSet = new Set(incomingTokens);
  return currentTokens.every(token => incomingSet.has(token));
};

/**
 * True when a newborn carries a valid personal document (Chilean RUN or passport).
 * For incoming Eloísa captures, passports require the pre-letter-rule shape so mid-string
 * typos/maternal passports stay provisional (#1508/#1530); stored HHR passports also accept
 * previously confirmed numeric passports.
 */
export const hasRegisteredNeonatalDocument = (
  patient: Pick<PatientData, 'rut' | 'documentType'>,
  options: { allowLegacyPassportShape?: boolean } = {}
): boolean => {
  const rut = (patient.rut ?? '').trim();
  if (!rut) return false;
  if (patient.documentType === 'Pasaporte') {
    return options.allowLegacyPassportShape === true ? true : hasPassportShapeBeforeLetterRule(rut);
  }
  return isValidRut(rut);
};

/**
 * Single source of truth for neonatal name precedence across nested cribs, principal cribs,
 * and independent RN admissions.
 */
export const resolveNeonatalNameFields = (
  current: PatientData,
  incoming: PatientData,
  options: {
    usesMaternalRun: boolean;
    unusableSourceRun: boolean;
    confirmedMotherName?: string;
  }
): PatientData => {
  const incomingHasOwnDocument =
    !options.usesMaternalRun && hasRegisteredNeonatalDocument(incoming);
  const currentIsPlaceholder = isNeonatalPlaceholderName(current.patientName);
  const incomingIsPlaceholder = isNeonatalPlaceholderName(incoming.patientName);
  const currentIsPersonalName =
    !currentIsPlaceholder && !extractMaternalNameFromRnLabel(current.patientName);
  const incomingIsMaternalAlias = Boolean(extractMaternalNameFromRnLabel(incoming.patientName));

  if (incomingHasOwnDocument) {
    if (incomingIsPlaceholder) {
      return currentIsPlaceholder ? incoming : withLocalNameParts(incoming, current);
    }
    if (incoming.documentType === 'Pasaporte' && incomingIsMaternalAlias && currentIsPersonalName) {
      return withLocalNameParts(incoming, current);
    }
    return incoming;
  }

  if (currentIsPlaceholder) {
    if (!incomingIsPlaceholder) return incoming;
    if (options.confirmedMotherName?.trim()) {
      return {
        ...incoming,
        ...formatRnOfMotherName(options.confirmedMotherName),
      };
    }
    return withLocalNameParts(incoming, current);
  }

  if (
    !options.unusableSourceRun &&
    !incomingIsPlaceholder &&
    isMoreCompleteMaternalRnName(current.patientName, incoming.patientName)
  ) {
    return incoming;
  }

  return withLocalNameParts(incoming, current);
};

/**
 * Resolves the personal document to preserve from an existing HHR newborn record when the
 * incoming Eloísa capture has no usable personal RUN (empty, maternal RUN, or invalid folio).
 * Drops previously stored invalid folios or copies of the maternal RUN while preserving
 * a real personal RUN or passport entered in HHR.
 */
export const resolvePreservedNeonatalOwnDocument = (
  current: PatientData,
  sourceRun: string,
  options: { provenMaternalRun: boolean; unusableRun: boolean }
): Pick<PatientData, 'rut' | 'documentType' | 'identityStatus'> => {
  const storedRut = (current.rut ?? '').trim();
  if (!storedRut) {
    return {
      rut: '',
      documentType: current.documentType,
      identityStatus: 'provisional',
    };
  }
  if (current.documentType === 'Pasaporte') {
    return {
      rut: current.rut,
      documentType: 'Pasaporte',
      identityStatus: current.identityStatus ?? 'official',
    };
  }
  if (isUnusableNewbornRun(storedRut)) {
    return {
      rut: '',
      documentType: current.documentType,
      identityStatus: 'provisional',
    };
  }
  const normalizedSource = normalizeRut(sourceRun);
  const normalizedStored = normalizeRut(storedRut);
  if (normalizedStored === normalizedSource && (options.provenMaternalRun || options.unusableRun)) {
    return {
      rut: '',
      documentType: current.documentType,
      identityStatus: 'provisional',
    };
  }
  return {
    rut: current.rut,
    documentType: current.documentType,
    identityStatus: isValidRut(storedRut) ? (current.identityStatus ?? 'official') : 'provisional',
  };
};
