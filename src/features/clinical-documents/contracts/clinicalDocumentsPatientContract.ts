import type { PatientEpisodeContract } from '@/domain/clinical-episode/clinicalEpisodeContracts';

export type ClinicalDocumentsEpisodeClosureKind = 'discharge' | 'transfer';

export interface ClinicalDocumentsWorkspacePatientContract extends PatientEpisodeContract {
  patientName?: string;
  rut?: string;
  documentType?: 'RUT' | 'Pasaporte';
  age?: string;
  identityStatus?: 'provisional' | 'official';
  pathology?: string;
  cie10Description?: string;
  birthDate?: string;
  admissionDate?: string;
  episodeClosureKind?: ClinicalDocumentsEpisodeClosureKind;
  episodeClosureDate?: string;
  dischargeDate?: string;
  transferDate?: string;
}
