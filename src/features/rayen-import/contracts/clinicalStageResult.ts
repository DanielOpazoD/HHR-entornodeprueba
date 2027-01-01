import type { ClinicalReadSelection } from './clinicalReadSelection';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { ConfirmedRayenCensusHandoff } from '../workflow/rayenCensusPersistenceGuard';
import type { ClinicalFillSummary } from './clinicalFillContracts';

export interface ClinicalRetryToken {
  readonly type: 'clinical_retry';
  readonly source: DailyRecord | ConfirmedRayenCensusHandoff;
  readonly pendingClinicalEpisodeIds: readonly string[];
  readonly pendingHistoricalCudyrEpisodeIds?: readonly string[];
  /** Aggregate from earlier attempts; used only to preserve run-level audit evidence. */
  readonly previousSummary?: ClinicalFillSummary;
  readonly pendingReads?: ClinicalReadSelection;
}

export type ClinicalFillRequest = DailyRecord | ConfirmedRayenCensusHandoff | ClinicalRetryToken;

export type ClinicalStageResult =
  | { status: 'complete' }
  | { status: 'partial'; retry: ClinicalRetryToken }
  | { status: 'failed'; retry?: ClinicalRetryToken };

export const isClinicalRetryToken = (value: ClinicalFillRequest): value is ClinicalRetryToken =>
  'type' in value && value.type === 'clinical_retry';
