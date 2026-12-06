import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { EloisaManualImportAudit } from '@/shared/contracts/eloisaManualImport';
import type { DeviceDetails, DeviceInstance } from '@/types/domain/devices';

export interface EloisaManualAdmissionSource {
  method: 'eloisa_manual_code';
  capturedAt: string;
  formatVersion: 1 | 2;
  encounterId: string;
  encounterRoute?: 'medical' | 'nurse';
}

export interface AdmitPatientInput {
  bedId: string;
  patientName: string;
  rut: string;
  pathology?: string;
  admissionDate: string;
  admissionTime?: string;
  firstName?: string;
  lastName?: string;
  secondLastName?: string;
  birthDate?: string;
  biologicalSex?: 'Masculino' | 'Femenino' | 'Indeterminado';
  devices?: string[];
  deviceDetails?: DeviceDetails;
  deviceInstanceHistory?: DeviceInstance[];
  clinicalEpisodeId?: string;
  eloisaManualAdmissionSource?: EloisaManualAdmissionSource;
  eloisaManualImportAudit?: EloisaManualImportAudit;
  baseRecord?: DailyRecord | null;
  recordDate: string;
  /** uid / email of the authenticated actor performing the admission. */
  actor: string;
}

export interface AdmittedPatientSnapshot {
  bedId: string;
  patientName: string;
  rut: string;
  admissionDate: string;
  clinicalEpisodeId: string;
  recordDate: string;
}

export interface AdmitPatientPort {
  persistAdmission: (input: AdmitPatientInput) => Promise<AdmittedPatientSnapshot>;
}
