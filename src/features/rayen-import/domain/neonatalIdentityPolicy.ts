import type { PatientData } from '@/types/domain/patient';
import { hasPassportShapeBeforeLetterRule, isValidRut, normalizeRut } from '@/utils/rutUtils';
import {
  extractMaternalNameFromRnLabel,
  isNeonatalPlaceholderName,
  isUnusableNewbornRun,
  normalizeNeonatalLabel,
} from '@/domain/patient/neonatalIdentityPrimitives';
import { withLocalNameParts } from '../mapping/rayenToPatientData';

export {
  extractMaternalNameFromRnLabel,
  isNeonatalPlaceholderName,
  isUnusableNewbornRun,
} from '@/domain/patient/neonatalIdentityPrimitives';

const normalizeLabel = normalizeNeonatalLabel;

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
