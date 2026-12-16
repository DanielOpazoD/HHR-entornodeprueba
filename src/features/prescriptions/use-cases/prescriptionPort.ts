import { PrescriptionRepository } from '@/features/prescriptions/services/PrescriptionRepository';
import type { PrescriptionRecord } from '@/features/prescriptions/types/prescriptionTypes';

export type PrescriptionPort = Pick<
  typeof PrescriptionRepository,
  'list' | 'listByDateRange' | 'get' | 'reassignPatient' | 'updateType'
> & {
  delete: (prescriptionId: string, hospitalId?: string) => Promise<void>;
  subscribeToList: (
    callback: (records: PrescriptionRecord[]) => void,
    hospitalId?: string
  ) => () => void;
};

export const defaultPrescriptionPort: PrescriptionPort = PrescriptionRepository;
