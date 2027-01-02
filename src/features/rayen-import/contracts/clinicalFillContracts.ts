import type { CudyrPatientFlowIdentityOptions } from '../mapping/cudyrPatientFlowPlacements';
import type { ClinicalReadErrorCode } from '@/types/domain/rayenSync';

import type { ClinicalReadSelection } from './clinicalReadSelection';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { ImportedCudyr } from '@/types/domain/evaluationScores';
import type { ClinicalIncrementalMetrics } from '../domain/clinicalIncrementalSync';
import type { DeviceTextItem } from '../mapping/parseInvasiveDevices';
import type { RayenInvasiveDeviceEntry } from '../mapping/mapDeviceToInstance';
import type { RayenHistoryScaleEvent } from '../bridge/rayenImportBridge';
import type { RayenHistoryVitalEvent } from './patientClinicalBundle';
import type { RayenCudyrCategoriesResponse } from './rayenCudyr';
import type { NursingStaffingProposal, RayenNursingActivity } from './nursingShiftInference';
import type {
  CudyrRecoveryDetail,
  RayenClinicalPersistenceScope,
  RayenSyncIssueReason,
  RayenSyncIssueSource,
  RayenSyncPerformance,
} from '@/types/domain/rayenSync';

export interface ClinicalPersistenceEvidence {
  scope: RayenClinicalPersistenceScope;
  callableAttempts: number;
  clientRetries: number;
  transactionRetries: number;
}

export interface ClinicalFillDeps {
  /** Local policy for Braden and Downton only. Legacy captures default to Eloísa. */
  riskScaleSource?: 'hhr' | 'eloisa';
  /** Correlates aggregate diagnostics with the user-initiated synchronization run. */
  diagnosticRunId?: string;
  /** Stage watchdog: once aborted, queued reads are skipped and no further patient writes start. */
  signal?: AbortSignal;
  /** Limits enrichment to structurally confirmed episodes from the accepted census revision. */
  allowedClinicalEpisodeIds?: readonly string[];
  /** Independently confirmed episodes eligible for prior-night CUDYR, including discharges. */
  historicalCudyrEpisodeIds?: readonly string[];
  /** Positive documentary evidence only; never changes live-query completeness or absence. */
  recoverMissingCudyr?: (
    record: import('@/types/domain/dailyRecord').DailyRecord,
    clinicalEpisodeIds: readonly string[],
    source: import('../domain/clinicalCudyrPreflight').ClinicalCudyrSource
  ) => Promise<DailyCudyrRecoveryResult>;
  /** Proven missing reads from the same in-memory run; omitted after reload or uncertain failure. */
  pendingReads?: ClinicalReadSelection;
  nurseCatalog?: string[];
  registerStaff?: <T extends RayenNursingActivity>(observations: T[]) => Promise<T[]>;
  tensCatalog?: string[];
  fetchDeviceReport: (
    encId: string,
    fecha: string
  ) => Promise<{
    entries?: RayenInvasiveDeviceEntry[];
    base64: string;
    source?: 'json' | 'pdf';
    error?: string;
    errorCode?: ClinicalReadErrorCode;
  }>;
  extractDeviceItems: (base64: string) => Promise<DeviceTextItem[]>;
  fetchHistoryScales: (
    encId: string,
    censusDate: string,
    options?: { lookbackDays?: number }
  ) => Promise<{
    events: RayenHistoryScaleEvent[];
    nursingActivity?: RayenNursingActivity[];
    vitalEvents?: RayenHistoryVitalEvent[];
    effectiveLookbackDays?: number;
    coverageWindowStartIsoDay?: string;
    coverageWindowEndIsoDay?: string;
    error?: string;
    errorCode?: ClinicalReadErrorCode;
  }>;
  fetchScalesForms: (
    encId: string
  ) => Promise<{ forms: unknown[]; error?: string; errorCode?: ClinicalReadErrorCode }>;
  /**
   * Las tres lecturas del paciente en un solo mensaje (capability
   * `patient-clinical-bundle` de la extensión). `null` cuando la extensión
   * instalada no la soporta — el lector usa entonces los canales individuales.
   */
  fetchPatientClinicalBundle?: (
    encId: string,
    fecha: string,
    options: { censusDate?: string; lookbackDays?: number }
  ) => Promise<import('./patientClinicalBundle').RayenPatientClinicalBundle | null>;
  /** Keeps the balance entries of the stay. Never awaited: its failure does not touch the sync. */
  archiveFluidBalance?: (
    encId: string,
    read: import('./patientClinicalBundle').RayenFluidBalanceResult
  ) => void;
  /** One shared capture, resolved before CUDYR enrichment and historical writes. */
  fetchCudyrCategories: () => Promise<RayenCudyrCategoriesResponse>;
  /** Policy v3 dates already settled as `conforme` in Firebase: skip CUDYR reads/writes for them. */
  conformeCudyrDates?: ReadonlySet<string>;
  /** Recover missing bed history during sync, never while displaying/exporting the report. */
  recoverCudyrPlacements?: (
    episode: string,
    rut: string,
    observedAt: string,
    identityKind?: 'patient' | 'maternal',
    maternalRut?: string,
    options?: CudyrPatientFlowIdentityOptions
  ) => Promise<import('@/types/domain/cudyrPlacement').CudyrSourcePlacement[]>;
  /** Invoked only after the server confirms a receipt containing recovered bed history. */
  onCudyrPlacementsArchived?: (episode: string) => void;
  archiveCudyrCapture?: (
    request: import('@/types/domain/cudyrHistory').ArchiveCudyrHistoryRequest
  ) => Promise<'persisted' | 'queued' | 'failed'>;
  applyHistoricalCudyrBatch?: (
    censusDay: string,
    items: HistoricalCudyrBatchItem[]
  ) => Promise<HistoricalCudyrBatchItemResult[] | HistoricalCudyrBatchExecutionResult>;
  /** The run's one write: every operation goes to the server in one authoritative batch. */
  persistBatch: (operations: ClinicalFillPatchOperation[]) => Promise<ClinicalFillBatchApplyResult>;
  now: () => Date;
  createId: () => string;
  monotonicNow?: () => number;
}

export interface ClinicalFillPatchOperation {
  patch: DailyRecordPatch;
  target: ClinicalFillPatchTarget;
  /** Number of effective clinical fields, excluding the incremental checkpoint. */
  clinicalFieldCount?: number;
  checkpointChanged?: boolean;
}

export interface ClinicalFillBatchEvidence {
  mode: 'enforced';
  parity: 'matched' | 'mismatch' | 'unavailable';
  clinicalTargets: number;
  checkpointOnlyTargets: number;
  checkpointTargets: number;
  requestedFields: number;
  backendTargets?: number;
  backendFields?: number;
}

export interface ClinicalFillBatchApplyResult {
  patientWrites: number;
  historySnapshots: number;
  retries?: number;
  persistence?: ClinicalPersistenceEvidence;
  batch?: ClinicalFillBatchEvidence;
  /** Targets left out of the write because a field changed concurrently; they stay pending. */
  excludedTargets?: { target: ClinicalFillPatchTarget; error: Error }[];
}

export interface ClinicalFillPatchTarget {
  censusDate: string;
  bedId: string;
  clinicalEpisodeId: string;
  clinicalCrib?: true;
  captureHistorySnapshot?: boolean;
}

export interface HistoricalCudyrApplyResult {
  persisted: boolean;
  changed: boolean;
  applicable?: boolean;
  /** An existing administrative correction intentionally won over the Eloísa proposal. */
  administrativeOverridePreserved?: boolean;
}

export interface HistoricalCudyrBatchItem {
  clinicalEpisodeId: string;
  cudyr: ImportedCudyr;
}

export interface DailyCudyrRecoveryResult {
  current: Map<string, import('@/features/rayen-import/domain/documentaryCudyr').DocumentaryCudyr>;
  previous: HistoricalCudyrBatchItem[];
  errors: ClinicalFillError[];
}

export interface HistoricalCudyrBatchItemResult extends HistoricalCudyrApplyResult {
  clinicalEpisodeId: string;
}

export interface HistoricalCudyrBatchExecutionResult {
  results: HistoricalCudyrBatchItemResult[];
  persistence?: ClinicalPersistenceEvidence;
  /** Aggregate client retries retained while an older callable cannot prove scoped evidence. */
  retries?: number;
}

export interface ClinicalFillError {
  deviceConflict?: import('@/types/domain/rayenSync').RayenSyncCoverageIssue['deviceConflict'];
  cudyrRecovery?: CudyrRecoveryDetail;
  bedId: string;
  clinicalEpisodeId?: string;
  source: RayenSyncIssueSource;
  /** Bounded cause shared by telemetry and persisted history; never inferred from message copy. */
  reason: RayenSyncIssueReason;
  /** Read cause known by the producer; otherwise the history derives it from the message. */
  cause?: ClinicalReadErrorCode;
  /** Transient diagnostic detail. This value is never persisted in synchronization history. */
  message: string;
}

export interface ClinicalFillSummary {
  total: number;
  patched: number;
  errors: ClinicalFillError[];
  staffingProposal?: NursingStaffingProposal;
  incremental?: ClinicalIncrementalMetrics & {
    patientWrites: number;
    historySnapshots: number;
    clinicalTargets?: number;
    checkpointOnlyTargets?: number;
    batch?: ClinicalFillBatchEvidence;
  };
  performance?: RayenSyncPerformance;
}

export interface ClinicalFillProgress {
  done: number;
  total: number;
}
