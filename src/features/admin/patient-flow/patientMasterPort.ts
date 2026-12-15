import { PatientMasterRepository } from '@/services/repositories/PatientMasterRepository';
import type { MasterPatient } from '@/types/domain/patientMaster';

export interface MigrationCounts {
  successes: number;
  errors: number;
}

export interface PatientMasterWritePort {
  bulkUpsertPatients: (patients: MasterPatient[]) => Promise<MigrationCounts>;
}

export const defaultPatientMasterWritePort: PatientMasterWritePort = {
  bulkUpsertPatients: async patients => PatientMasterRepository.bulkUpsertPatients(patients),
};
