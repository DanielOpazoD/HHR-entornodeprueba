import { buildLegacyClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import type { PatientData } from '@/types/domain/patient';

export interface SpecialistHandoffTarget {
  bedId: string;
  target: 'bed' | 'clinicalCrib';
  clinicalEpisodeId: string;
  rut: string;
  documentType: string;
  patientName: string;
}

export type SpecialistHandoffIdentity = Omit<SpecialistHandoffTarget, 'bedId' | 'target'>;

/** Patient plus episode: handoff rows and detached day edits are bound to it. */
export const buildSpecialistHandoffIdentity = (
  patient?: PatientData
): SpecialistHandoffIdentity => ({
  clinicalEpisodeId: patient
    ? patient.clinicalEpisodeId?.trim() || buildLegacyClinicalEpisodeId(patient) || ''
    : '',
  rut: patient?.rut?.trim() ?? '',
  documentType: patient?.documentType ?? 'RUT',
  patientName: patient?.patientName?.trim() ?? '',
});

export const specialistHandoffIdentityKey = (identity: SpecialistHandoffIdentity): string =>
  JSON.stringify([
    identity.documentType,
    identity.rut,
    identity.patientName,
    identity.clinicalEpisodeId,
  ]);
