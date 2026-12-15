import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RayenSyncRun } from '../domain/rayenSyncHistory';
import type { RayenApplyFailureReason, RayenSyncPerformanceDelta } from '@/types/domain/rayenSync';
import type { ApplyRayenCensusDiff } from './useRayenCensusDiffApplication';
import type { ClinicalFillRequest, ClinicalStageResult } from '../contracts/clinicalStageResult';
import type { RayenImportState } from './rayenImportState';
import type { PreparedRayenSyncContext } from './rayenSyncTemporalContext';
import type { RayenSyncExecutionAction, RayenSyncExecutionState } from './rayenSyncExecutionState';
import type { RayenStructuralReplan } from './rayenStructuralConvergence';

export type RunSerializedRayenPersistence = <T>(operation: () => Promise<T>) => Promise<T>;

export interface RayenPersistenceContext {
  dailyRecord: DailyRecordRepositoryPort;
  isAdmin: boolean;
  setState: Dispatch<SetStateAction<RayenImportState>>;
  dispatchExecution: Dispatch<RayenSyncExecutionAction>;
  executionRef: RefObject<RayenSyncExecutionState>;
  selectedDateRef?: RefObject<string | undefined>;
  applyDiff: ApplyRayenCensusDiff;
  runClinicalStage: (source: ClinicalFillRequest) => Promise<ClinicalStageResult>;
  /** La causa se clasifica desde el error real (permisos / conflicto / genérica). */
  failRun: (reason: RayenApplyFailureReason, runId?: string, applyError?: unknown) => Promise<void>;
  ensureRun: () => RayenSyncRun;
  recordRunPerformance: (delta: RayenSyncPerformanceDelta, runId?: string) => void;
  preparedSyncContextRef: RefObject<PreparedRayenSyncContext | null>;
  structuralReplanRef: RefObject<RayenStructuralReplan | null>;
  structuralPersistenceExecutionKeysRef: RefObject<Set<string>>;
  runSerializedPersistence: RunSerializedRayenPersistence;
  loadAuthoritativeStructuralRecord: (date: string) => Promise<DailyRecord>;
  monotonicNow?: () => number;
}

export interface UseRayenSnapshotPreviewInput extends Omit<
  RayenPersistenceContext,
  'dispatchExecution'
> {
  dispatchExecution?: Dispatch<RayenSyncExecutionAction>;
  clearSyncTimeout: () => void;
  getRun: (runId: string) => RayenSyncRun | undefined;
  /** Server read of the episodes marked «paciente no válido»; the run stops if it fails. */
  loadInvalidEpisodeIds: () => Promise<ReadonlySet<string>>;
  invalidEpisodeLoadTimeoutMs?: number;
}
