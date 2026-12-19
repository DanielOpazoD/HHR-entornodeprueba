import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';
import type { MasterPatient } from '@/types/domain/patientMaster';
import {
  createApplicationFailed,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';

export const SEARCH_MASTER_PATIENTS_DEFAULT_LIMIT = 20;
export const SEARCH_MASTER_PATIENTS_MAX_LIMIT = 100;
export const SEARCH_MASTER_PATIENTS_MAX_QUERY_LENGTH = 120;

export interface SearchMasterPatientsInput {
  searchTerm: string;
  limitCount?: number;
}

export interface NormalizedSearchMasterPatientsInput {
  searchTerm: string;
  limitCount: number;
}

export const normalizeSearchMasterPatientsInput = (
  input: SearchMasterPatientsInput
): NormalizedSearchMasterPatientsInput => {
  const searchTerm = input.searchTerm.trim();
  const rawLimit = Number(input.limitCount);
  const normalizedLimit = Number.isFinite(rawLimit)
    ? Math.trunc(rawLimit)
    : SEARCH_MASTER_PATIENTS_DEFAULT_LIMIT;

  const limitCount = Math.min(
    SEARCH_MASTER_PATIENTS_MAX_LIMIT,
    Math.max(1, normalizedLimit || SEARCH_MASTER_PATIENTS_DEFAULT_LIMIT)
  );

  return { searchTerm, limitCount };
};

export const isSearchMasterPatientsQueryTooLong = (searchTerm: string): boolean =>
  searchTerm.length > SEARCH_MASTER_PATIENTS_MAX_QUERY_LENGTH;

const loadPatientMasterRepository = createCachedRuntimeLoader(
  () => import('@/services/repositories/PatientMasterRepository')
);

export const searchMasterPatients = async (
  searchTerm: string,
  limitCount: number = SEARCH_MASTER_PATIENTS_DEFAULT_LIMIT,
  signal?: AbortSignal
): Promise<ApplicationOutcome<MasterPatient[]>> => {
  const normalizedInput = normalizeSearchMasterPatientsInput({ searchTerm, limitCount });
  if (!normalizedInput.searchTerm) return createApplicationSuccess([]);

  if (isSearchMasterPatientsQueryTooLong(normalizedInput.searchTerm)) {
    return createApplicationFailed(
      [],
      [
        {
          kind: 'validation',
          code: 'census/master-patient-search-invalid-query',
          message: 'Search query exceeds maximum supported length.',
          userSafeMessage: 'La búsqueda es demasiado larga. Intenta con menos texto.',
          retryable: true,
        },
      ],
      {
        reason: 'census_master_patient_search_invalid_query',
        userSafeMessage: 'La búsqueda es demasiado larga. Intenta con menos texto.',
        retryable: true,
        severity: 'info',
      }
    );
  }

  try {
    const repository = await loadPatientMasterRepository();
    const patients = signal
      ? await repository.searchPatients(
          normalizedInput.searchTerm,
          normalizedInput.limitCount,
          signal
        )
      : await repository.searchPatients(normalizedInput.searchTerm, normalizedInput.limitCount);
    return createApplicationSuccess(patients);
  } catch (error) {
    return createApplicationFailed(
      [],
      [
        {
          kind: 'unknown',
          code: 'census/master-patient-search-failed',
          message: error instanceof Error ? error.message : 'Patient search failed',
          userSafeMessage: 'No se pudo consultar el índice de pacientes.',
          retryable: true,
        },
      ],
      {
        reason: 'census_master_patient_search_failed',
        userSafeMessage: 'No se pudo consultar el índice de pacientes.',
        retryable: true,
        severity: 'warning',
      }
    );
  }
};
