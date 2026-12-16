import {
  DemographicSubset,
  LocalDemographicsState,
  DocumentType,
  Insurance,
  Origin,
  BiologicalSex,
} from './types';
import type { AdmissionOrigin } from '@/types/domain/patient';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import {
  comparableName,
  normalizeNameSpacing,
  resolveLegacyNameParts,
} from '@/utils/legacyNameParts';

export const composeFullName = (
  firstName: string,
  lastName: string,
  secondLastName: string
): string =>
  [firstName, lastName, secondLastName].map(normalizeNameSpacing).filter(Boolean).join(' ');

export const buildLocalData = (
  data: DemographicSubset,
  isClinicalCribPatient: boolean
): LocalDemographicsState => {
  const firstName = data.firstName || '';
  const lastName = data.lastName || '';
  const secondLastName = data.secondLastName || '';
  const patientName = data.patientName || '';
  const rut = data.rut || '';
  const explicitName = composeFullName(firstName, lastName, secondLastName);
  const initialNameParts =
    explicitName && comparableName(explicitName) === comparableName(patientName)
      ? { firstName, lastName, secondLastName }
      : resolveLegacyNameParts(patientName);
  const hasOfficialRut = rut.trim() && rut.trim() !== '-';
  const identityStatus =
    data.identityStatus ||
    (isClinicalCribPatient && !explicitName && !hasOfficialRut ? 'provisional' : 'official');

  return {
    ...initialNameParts,
    provisionalName: normalizeNameSpacing(patientName),
    identityStatus,
    rut,
    documentType: (data.documentType || 'RUT') as DocumentType,
    birthDate: data.birthDate || '',
    insurance: (data.insurance || 'Fonasa') as Insurance,
    admissionOrigin: (data.admissionOrigin || '') as AdmissionOrigin | '',
    admissionOriginDetails: data.admissionOriginDetails || '',
    origin: (data.origin || 'Residente') as Origin,
    isRapanui: data.isRapanui || false,
    biologicalSex: (data.biologicalSex || 'Indeterminado') as BiologicalSex,
    admissionDate: data.admissionDate || '',
    admissionTime: data.admissionTime || '',
    pathology: data.pathology || '',
  };
};

// Both the row and the edit draft use the same defaults to decide whether the bed is empty.
export const hasMeaningfulDemographicSubset = (
  data: DemographicSubset | LocalDemographicsState
): boolean => {
  const { biologicalSex, insurance, origin, documentType } = data;
  return (
    [
      'provisionalName' in data ? data.provisionalName : data.patientName,
      data.firstName,
      data.lastName,
      data.secondLastName,
      data.rut,
      data.birthDate,
      data.admissionOrigin,
      data.admissionOriginDetails,
      data.admissionDate,
      data.admissionTime,
      data.pathology,
    ].some(value => value?.trim()) ||
    Boolean(
      data.isRapanui ||
      (biologicalSex && biologicalSex !== 'Indeterminado') ||
      (insurance && insurance !== 'Fonasa') ||
      (origin && origin !== 'Residente') ||
      (documentType && documentType !== 'RUT')
    )
  );
};

export const missingDemographics = (
  data: LocalDemographicsState,
  provisional: boolean
): string[] => {
  const fields: [string, string][] = provisional
    ? [[data.provisionalName, 'nombre provisional']]
    : [
        [data.firstName, 'nombre'],
        [data.lastName, 'apellido paterno'],
        [data.secondLastName, 'apellido materno'],
        [data.rut, 'documento'],
      ];
  fields.push(
    [data.birthDate, 'fecha de nacimiento'],
    [data.admissionDate, 'fecha de ingreso'],
    [data.admissionTime, 'hora de ingreso'],
    [data.admissionOrigin, 'procedencia']
  );
  const missing = fields.filter(([value]) => !value.trim()).map(([, label]) => label);
  if (data.admissionOrigin === 'Otro' && !data.admissionOriginDetails.trim())
    missing.push('detalle de procedencia');
  if (data.biologicalSex === 'Indeterminado') missing.push('sexo');
  return missing;
};

/** Age on the hospital calendar day; `dob` is a `YYYY-MM-DD` calendar day, not an instant. */
export const calculateFormattedAge = (dob: string) => {
  if (!dob) return '';
  // Both are calendar days at UTC midnight read with UTC getters, so the device zone moves neither.
  const [birthDay = ''] = dob.split('T');
  const birth = new Date(birthDay);
  const today = new Date(getClinicalCalendarDateISO());

  const diffTime = today.getTime() - birth.getTime();
  const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));

  if (diffDays < 0) return '';

  if (diffDays < 30) {
    return `${diffDays}d`;
  }

  let months =
    (today.getUTCFullYear() - birth.getUTCFullYear()) * 12 +
    (today.getUTCMonth() - birth.getUTCMonth());
  if (today.getUTCDate() < birth.getUTCDate()) {
    months--;
  }

  if (months <= 24) {
    return `${months}m`;
  }

  const years = Math.floor(months / 12);
  return `${years}a`;
};
