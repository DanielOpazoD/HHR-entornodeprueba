import { PatientMasterRepository } from '@/services/repositories/PatientMasterRepository';
import type { MasterPatient } from '@/types/domain/patientMaster';

export interface MigrationCounts {
  successes: number;
  unchanged?: number;
  errors: number;
}

export interface PatientMasterWritePort {
  bulkUpsertPatients: (
    patients: MasterPatient[],
    confirmedNames?: ReadonlySet<string>
  ) => Promise<MigrationCounts>;
}

export const defaultPatientMasterWritePort: PatientMasterWritePort = {
  bulkUpsertPatients: PatientMasterRepository.bulkUpsertPatients,
};
