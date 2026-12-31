export type CudyrExclusionReason =
  | 'cma'
  | 'healthy_crib'
  | 'not_hospitalized'
  | 'under_eight_hours'
  | 'uea_observation'
  | 'ambulatory_procedure'
  | 'discharged_before_cutoff'
  | 'transferred_before_cutoff'
  | 'deceased_before_cutoff'
  | 'other_clinical';

/** Reasons a person may record on a discharge row that has no episode. */
export const CUDYR_EPISODELESS_EXCLUSION_REASONS = [
  'not_hospitalized',
  'under_eight_hours',
] as const satisfies readonly CudyrExclusionReason[];

export interface CudyrDailyExclusion {
  id: string;
  date: string;
  /** Empty when the decision belongs to a discharge without episode (`dischargeId`). */
  clinicalEpisodeId: string;
  /** Stored id of that day's discharge; only for rows without episode. */
  dischargeId?: string;
  revision: number;
  operationId: string;
  reason: CudyrExclusionReason | null;
  note: string;
  source: 'manual';
  updatedAt: string;
  updatedBy: { uid: string; name: string; email: string; role: string };
}

/** A row is either its confirmed episode or, without one, the discharge stored that day. */
export type CudyrExclusionTarget =
  | { clinicalEpisodeId: string; dischargeId?: never }
  | { dischargeId: string; clinicalEpisodeId?: never };

export type SaveCudyrExclusionRequest = CudyrExclusionTarget & {
  kind: 'save-daily-exclusion';
  schemaVersion: 1;
  date: string;
  expectedRevision: number;
  operationId: string;
  reason: CudyrExclusionReason | null;
  note: string;
  confirmed: true;
};

/** Original 4 strings are kept verbatim to preserve historical v2 approval fingerprints. */
export const CUDYR_EXCLUSION_LABELS: Record<CudyrExclusionReason, string> = {
  cma: 'Cama CMA',
  healthy_crib: 'Cuna RN sano',
  not_hospitalized: 'UEA / fuera del servicio de hospitalización',
  under_eight_hours: 'Hospitalización < 8 horas al corte de 01:00 del día siguiente',
  uea_observation: 'Observación / espera en Urgencias (UEA)',
  ambulatory_procedure: 'Procedimiento ambulatorio / estudio diurno',
  discharged_before_cutoff: 'Alta médica antes del corte (01:00)',
  transferred_before_cutoff: 'Traslado antes del corte (01:00)',
  deceased_before_cutoff: 'Fallecimiento antes del corte (01:00)',
  other_clinical: 'Otra causa clínica justificada',
};

export const CUDYR_EXCLUSION_SHORT_LABELS: Record<CudyrExclusionReason, string> = {
  cma: 'CMA',
  healthy_crib: 'Cuna RN',
  not_hospitalized: 'Fuera hosp.',
  under_eight_hours: '< 8 horas',
  uea_observation: 'UEA',
  ambulatory_procedure: 'Amb. / proc.',
  discharged_before_cutoff: 'Alta < 01:00',
  transferred_before_cutoff: 'Traslado < 01:00',
  deceased_before_cutoff: 'Fallec. < 01:00',
  other_clinical: 'Otra causa',
};

/** Regulated exclusion causes allow an optional note; withdrawals and `other_clinical` require one. */
export const cudyrExclusionNoteRequired = (reason: CudyrExclusionReason | null | ''): boolean =>
  !reason || reason === 'other_clinical';
