import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RayenSyncRun } from '../domain/rayenSyncHistory';
import type { RayenApplyFailureReason, RayenSyncPerformanceDelta } from '@/types/domain/rayenSync';
import type { ApplyRayenCensusDiff } from './rayenCensusDiffApplication';
import type { ClinicalFillRequest, ClinicalStageResult } from '../contracts/clinicalStageResult';
import type { RayenCensusSnapshot } from '../contracts/rayenSnapshot';
import type { RayenImportState } from './rayenImportState';
import type { RayenSyncExecutionHandle } from './rayenSyncRunRegistry';

export type RunSerializedRayenPersistence = <T>(operation: () => Promise<T>) => Promise<T>;

/** The audit trail of the run, as the structural routes use it. */
export interface RayenSyncRunAudit {
  ensureRun: () => RayenSyncRun;
  /** La causa se clasifica desde el error real (permisos / conflicto / genérica). */
  failRun: (reason: RayenApplyFailureReason, runId?: string, applyError?: unknown) => Promise<void>;
  recordRunPerformance: (delta: RayenSyncPerformanceDelta, runId?: string) => void;
}

export interface RayenPersistenceContext {
  dailyRecord: DailyRecordRepositoryPort;
  isAdmin: boolean;
  setState: Dispatch<SetStateAction<RayenImportState>>;
  execution: RayenSyncExecutionHandle;
  selectedDateRef?: RefObject<string | undefined>;
  applyDiff: ApplyRayenCensusDiff;
  runClinicalStage: (source: ClinicalFillRequest) => Promise<ClinicalStageResult>;
  audit: RayenSyncRunAudit;
  runSerializedPersistence: RunSerializedRayenPersistence;
  loadAuthoritativeStructuralRecord: (date: string) => Promise<DailyRecord>;
}

export interface RayenSnapshotPreviewInput {
  persistence: RayenPersistenceContext;
  clearSyncTimeout: () => void;
  getRun: (runId: string) => RayenSyncRun | undefined;
  /** Server read of the episodes marked «paciente no válido»; the run stops if it fails. */
  loadInvalidEpisodeIds: () => Promise<ReadonlySet<string>>;
  /** Adds HHR's curated specialties to the capture and returns how to save new physicians. */
  prepareTreatingPhysicianSnapshot: (snapshot: RayenCensusSnapshot) => {
    snapshot: RayenCensusSnapshot;
    saveDiscoveries?: () => void;
  };
  monotonicNow?: () => number;
}
