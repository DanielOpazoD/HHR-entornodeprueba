import type { ClinicalDocumentsWorkspacePatientContract } from '@/features/clinical-documents/contracts/clinicalDocumentsPatientContract';

import type { ClinicalDocumentEpisodeContext } from '@/features/clinical-documents/domain/clinicalDocumentEpisodeTypes';

import {
  resolveClinicalEpisode,
  resolveClinicalEpisodeAdmissionDate,
} from '@/domain/clinical-episode/clinicalEpisode';
import { calculateAge } from '@/utils/clinicalUtils';
import { normalizeCalendarDate } from '@/utils/clinicalDateUtils';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';

/**
 * Resolves the full episode context for a clinical document.
 * @param patient - Patient demographic and admission data
 * @param sourceDailyRecordDate - Date of the originating daily record
 * @param sourceBedId - Bed identifier from the daily record
 * @returns Episode context used to scope the document
 */
export const buildClinicalDocumentEpisodeContext = (
  patient: ClinicalDocumentsWorkspacePatientContract,
  sourceDailyRecordDate: string,
  sourceBedId: string
): ClinicalDocumentEpisodeContext =>
  resolveClinicalEpisode(patient, {
    sourceDailyRecordDate,
    sourceBedId,
  });

/**
 * Derives the patient field values used to populate document header placeholders.
 * @param patient - Patient demographic data
 * @returns Map of field names to display values (nombre, rut, edad, etc.)
 */
export const buildClinicalDocumentPatientFieldValues = (
  patient: ClinicalDocumentsWorkspacePatientContract
): Record<string, string> => {
  const { iso, hhmm } = calendarStampInClinicalTimeZone();
  return {
    nombre: patient.patientName || '',
    rut: patient.rut || '',
    edad: patient.age || calculateAge(patient.birthDate),
    fecnac: patient.birthDate || '',
    fing: resolveClinicalEpisodeAdmissionDate(patient) || '',
    finf:
      normalizeCalendarDate(patient.episodeClosureDate) ||
      normalizeCalendarDate(patient.dischargeDate) ||
      normalizeCalendarDate(patient.transferDate) ||
      iso,
    hinf: hhmm,
  };
};
