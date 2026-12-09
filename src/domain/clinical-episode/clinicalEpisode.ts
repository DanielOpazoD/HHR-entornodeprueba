import type { PatientEpisodeContract } from '@/domain/clinical-episode/clinicalEpisodeContracts';
import { addCalendarDays, isCalendarDate } from '@/utils/clinicalDateUtils';
import {
  isNewAdmissionForClinicalDay,
  normalizeDateOnly,
  resolveClinicalDayForDateTime,
} from '@/utils/clinicalDayUtils';
import { documentIdentityKey, isSameDocument } from '@/utils/rutUtils';

export interface ClinicalEpisode {
  patientRut: string;
  patientName: string;
  admissionDate?: string;
  admissionTime?: string;
  sourceDailyRecordDate?: string;
  sourceBedId?: string;
  specialty?: string;
  episodeKey: string;
}

export interface PatientPresenceSnapshot {
  bedId: string;
  patientRut: string;
  patientName: string;
  admissionDate?: string;
  admissionTime?: string;
  episodeKey: string;
}

export interface PatientMovementClassification {
  isNewAdmission: boolean;
}

export interface LegacyClinicalEpisodeKeyParts {
  rut: string;
  admissionDate: string;
  admissionTime?: string;
}

export interface ClinicalDocumentIdentitySource {
  patientRut?: string;
  patientFields?: ReadonlyArray<{ id: string; value?: string }>;
}

const hasMeaningfulClinicalDocumentIdentifier = (value?: string): boolean =>
  Boolean(documentIdentityKey(value));

/**
 * Resolves the canonical patient identifier carried by a clinical document,
 * preferring a meaningful `patientRut` and falling back to the `rut`/`patientRut`
 * header field when `patientRut` is empty or placeholder text (e.g. "SIN RUT").
 */
export const resolveClinicalDocumentPatientIdentifier = (
  document: ClinicalDocumentIdentitySource
): string | undefined => {
  if (hasMeaningfulClinicalDocumentIdentifier(document.patientRut)) {
    return document.patientRut?.trim();
  }

  const fieldRut = document.patientFields?.find(
    field => field.id === 'rut' || field.id === 'patientRut'
  )?.value;
  if (hasMeaningfulClinicalDocumentIdentifier(fieldRut)) {
    return fieldRut?.trim();
  }

  const trimmed = document.patientRut?.trim();
  return trimmed || undefined;
};

/**
 * Single source of truth for matching a clinical document against a bed/patient
 * identifier across both census presence badges and the clinical documents viewer.
 * Uses `isSameDocument` so foreign passports (e.g. "C6XXXVHG5") compare by full
 * alphanumeric identity instead of having letters stripped by `normalizeRut`.
 */
export const doesClinicalDocumentMatchPatientIdentity = (
  document: ClinicalDocumentIdentitySource,
  currentPatientIdentifier?: string
): boolean => {
  if (!hasMeaningfulClinicalDocumentIdentifier(currentPatientIdentifier)) {
    return true;
  }

  const resolvedDocumentIdentifier = resolveClinicalDocumentPatientIdentifier(document);
  if (!hasMeaningfulClinicalDocumentIdentifier(resolvedDocumentIdentifier)) {
    return true;
  }

  return isSameDocument(resolvedDocumentIdentifier, currentPatientIdentifier);
};

export const normalizeClinicalEpisodeTime = (admissionTime?: string): string =>
  String(admissionTime || '').trim();

export const buildClinicalEpisodeKey = (
  patientRut: string,
  admissionDate?: string,
  admissionTime?: string
): string => {
  const baseKey = `${patientRut || 'sin-rut'}__${admissionDate || 'sin-ingreso'}`;
  const normalizedAdmissionTime = normalizeClinicalEpisodeTime(admissionTime);
  return normalizedAdmissionTime ? `${baseKey}__${normalizedAdmissionTime}` : baseKey;
};

export const normalizeClinicalEpisodeId = (clinicalEpisodeId?: string): string =>
  String(clinicalEpisodeId || '').trim();

export const isLegacyClinicalEpisodeKey = (episodeKey: string): boolean =>
  episodeKey.includes('__');

export const parseLegacyClinicalEpisodeKey = (
  episodeKey: string
): LegacyClinicalEpisodeKeyParts | null => {
  const [rut, admissionDate, admissionTime] = episodeKey.split('__');
  if (!rut || !admissionDate) {
    return null;
  }
  return { rut, admissionDate, admissionTime };
};

const ISO_DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const resolveAdmissionDateFromClinicalEpisodeKey = (
  episodeKey: string
): string | undefined => {
  const parsed = parseLegacyClinicalEpisodeKey(episodeKey);
  return parsed && ISO_DATE_ONLY_PATTERN.test(parsed.admissionDate)
    ? parsed.admissionDate
    : undefined;
};

/**
 * Clinical documents and episode snapshots should anchor to the first observed
 * day of the current episode when the census already resolved it.
 */
export const resolveClinicalEpisodeAdmissionDate = (
  patient: PatientEpisodeContract
): string | undefined => patient.firstSeenDate || patient.admissionDate;

const stripRutDots = (rut: string): string => rut.replace(/\./g, '');

const uniqueNonEmpty = (values: Array<string | undefined | null>): string[] =>
  Array.from(
    new Set(values.map(value => String(value || '').trim()).filter(value => value.length > 0))
  );

const shiftIsoDate = (isoDate: string, deltaDays: number): string | null =>
  isCalendarDate(isoDate) ? addCalendarDays(isoDate, deltaDays) : null;

export const buildLegacyClinicalDocumentEpisodeLookupKeys = ({
  rut,
  admissionDate,
  admissionTime,
}: LegacyClinicalEpisodeKeyParts): string[] => {
  const rutWithoutDots = stripRutDots(rut);
  const admissionDates = [
    admissionDate,
    shiftIsoDate(admissionDate, 1),
    shiftIsoDate(admissionDate, -1),
  ].filter((date): date is string => Boolean(date));

  return uniqueNonEmpty(
    admissionDates.flatMap(date => [
      buildClinicalEpisodeKey(rut, date, admissionTime),
      rutWithoutDots && rutWithoutDots !== rut
        ? buildClinicalEpisodeKey(rutWithoutDots, date, admissionTime)
        : undefined,
      buildClinicalEpisodeKey(rut, date),
      rutWithoutDots && rutWithoutDots !== rut
        ? buildClinicalEpisodeKey(rutWithoutDots, date)
        : undefined,
    ])
  );
};

export const resolvePatientEpisodeKey = (patient: PatientEpisodeContract): string =>
  normalizeClinicalEpisodeId(patient.clinicalEpisodeId) ||
  buildClinicalEpisodeKey(
    patient.rut || '',
    resolveClinicalEpisodeAdmissionDate(patient),
    patient.admissionTime
  );

export const resolveClinicalEpisode = (
  patient: PatientEpisodeContract,
  context?: {
    sourceDailyRecordDate?: string;
    sourceBedId?: string;
  }
): ClinicalEpisode => ({
  patientRut: patient.rut || '',
  patientName: patient.patientName || '',
  admissionDate: resolveClinicalEpisodeAdmissionDate(patient),
  admissionTime: patient.admissionTime,
  sourceDailyRecordDate: context?.sourceDailyRecordDate,
  sourceBedId: context?.sourceBedId,
  specialty: patient.specialty,
  episodeKey: resolvePatientEpisodeKey(patient),
});

export const buildPatientPresenceSnapshot = (
  patient: PatientEpisodeContract,
  bedId: string
): PatientPresenceSnapshot | null => {
  const patientRut = patient.rut?.trim();
  const admissionDate = resolveClinicalEpisodeAdmissionDate(patient)?.trim();
  if (!patientRut || !admissionDate) {
    return null;
  }

  return {
    bedId,
    patientRut,
    patientName: patient.patientName || '',
    admissionDate,
    admissionTime: patient.admissionTime,
    episodeKey: resolvePatientEpisodeKey(patient),
  };
};

/**
 * Determines whether a patient is a **new admission** on a given census day.
 *
 * Resolution priority:
 *  1. If `firstSeenDate` is set → compare with `recordDate` (modern patients).
 *  2. If `firstSeenDate` is missing but `admissionDate` exists → use
 *     `admissionDate` as anchor (**legacy fallback** for patients created
 *     before `firstSeenDate` was introduced).
 *  3. If neither is set → fall back to `isNewAdmissionForClinicalDay()`
 *     which applies clinical-day shift logic (night shift = next calendar day).
 *
 * A patient is "new" when `recordDate` matches the resolved anchor date.
 * On subsequent days the comparison fails and the badge disappears.
 *
 * @example
 * // Modern patient (firstSeenDate set)
 * classifyPatientMovementForRecord('2026-04-10', {
 *   firstSeenDate: '2026-04-10', admissionDate: '2026-04-10'
 * }); // → { isNewAdmission: true }
 *
 * // Legacy patient (no firstSeenDate)
 * classifyPatientMovementForRecord('2026-04-10', {
 *   admissionDate: '2026-04-10'
 * }); // → { isNewAdmission: true }  (admissionDate fallback)
 *
 * // Next day — no longer new
 * classifyPatientMovementForRecord('2026-04-11', {
 *   firstSeenDate: '2026-04-10', admissionDate: '2026-04-10'
 * }); // → { isNewAdmission: false }
 */
export const classifyPatientMovementForRecord = (
  recordDate: string,
  patient: {
    firstSeenDate?: string;
    admissionDate?: string;
    admissionTime?: string;
  }
): PatientMovementClassification => {
  const normalizedRecordDate = normalizeDateOnly(recordDate);
  const normalizedFirstSeenDate = normalizeDateOnly(patient.firstSeenDate);
  const normalizedAdmissionDate = normalizeDateOnly(patient.admissionDate);
  const shouldResolveAdmissionAnchor =
    Boolean(normalizedFirstSeenDate) || Boolean(patient.admissionTime);
  const resolvedClinicalAdmissionDate =
    normalizedAdmissionDate && shouldResolveAdmissionAnchor
      ? resolveClinicalEpisodeAdmissionAnchorDate({
          firstSeenDate: normalizedFirstSeenDate,
          admissionDate: normalizedAdmissionDate,
          admissionTime: patient.admissionTime,
        })
      : // Legacy fallback: use admissionDate as anchor when firstSeenDate
        // was never set (patients created before the feature existed).
        normalizedFirstSeenDate || normalizedAdmissionDate;

  if (normalizedRecordDate && resolvedClinicalAdmissionDate) {
    return {
      isNewAdmission: normalizedRecordDate === resolvedClinicalAdmissionDate,
    };
  }

  return {
    isNewAdmission: isNewAdmissionForClinicalDay(
      recordDate,
      patient.admissionDate,
      patient.admissionTime
    ),
  };
};

const resolveClinicalEpisodeAdmissionAnchorDate = ({
  firstSeenDate,
  admissionDate,
  admissionTime,
}: {
  firstSeenDate?: string;
  admissionDate: string;
  admissionTime?: string;
}): string => {
  const clinicalAdmissionDate =
    resolveClinicalDayForAdmission(admissionDate, admissionTime) ?? admissionDate;

  if (!firstSeenDate) {
    return clinicalAdmissionDate;
  }

  return firstSeenDate < clinicalAdmissionDate ? firstSeenDate : clinicalAdmissionDate;
};

const resolveClinicalDayForAdmission = (
  admissionDate?: string,
  admissionTime?: string
): string | undefined => {
  if (!admissionDate) {
    return undefined;
  }

  if (!admissionTime) {
    return admissionDate;
  }

  return resolveClinicalDayForDateTime(admissionDate, admissionTime);
};
