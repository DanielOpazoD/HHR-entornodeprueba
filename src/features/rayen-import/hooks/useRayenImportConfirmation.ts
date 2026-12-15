import type { RayenPersistenceContext } from './rayenSnapshotPreviewContracts';
import { assertNeonatalSourceChangesReviewed } from '../domain/reviewedNeonatalSourcePlacement';
import { resolveNeonatalPlacements } from '../domain/neonatalPlacementReview';
import type { NeonatalPlacementResolution } from '../contracts/neonatalPlacementReview';
import { useCallback, type RefObject } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { finalizeRayenHistoricalDischarges } from './finalizeRayenHistoricalDischarges';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { getRayenImportErrorMessage, type RayenImportState } from './rayenImportState';
import { isRayenSyncExecutionCurrent, rayenSyncExecutionIdentity } from './rayenSyncExecutionState';
import {
  consumeRayenStructuralReviewTiming,
  matchesRayenStructuralReplan,
} from './rayenStructuralConvergence';
import type {
  BedOccupancyCollisionResolution,
  CmaAdmissionResolution,
} from '../contracts/censusImportDiff';
import { resolveBedOccupancyCollisions } from '../domain/bedOccupancyCollisionPolicy';
import { persistRayenStructureThenClinical } from './rayenSnapshotPersistenceExecution';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { defaultMonotonicNow } from '../domain/rayenSyncPerformance';

interface UseRayenImportConfirmationInput extends RayenPersistenceContext {
  currentRecord: DailyRecord | null | undefined;
  currentRecordRef: RefObject<DailyRecord | null | undefined>;
  state: RayenImportState;
  selectedDateRef: RefObject<string | undefined>;
  queryClient: QueryClient;
}

export const useRayenImportConfirmation = ({
  currentRecord,
  currentRecordRef,
  state,
  setState,
  executionRef,
  dispatchExecution,
  preparedSyncContextRef,
  structuralReplanRef,
  structuralPersistenceExecutionKeysRef,
  selectedDateRef,
  dailyRecord,
  isAdmin,
  queryClient,
  ensureRun,
  failRun,
  recordRunPerformance,
  applyDiff,
  runClinicalStage,
  loadAuthoritativeStructuralRecord,
  runSerializedPersistence,
  monotonicNow = defaultMonotonicNow,
}: UseRayenImportConfirmationInput) => {
  return useCallback(
    async (
      applyPreviousDays: boolean = true,
      bedCollisionResolutions: BedOccupancyCollisionResolution[] = [],
      cmaAdmissionResolutions: CmaAdmissionResolution[] = [],
      neonatalResolutions: NeonatalPlacementResolution[] = [],
      neonatalSourceAcknowledgements: string[] = []
    ) => {
      // The confirmation belongs to the session that pressed it; a later change stops it.
      const session = guardAuthoringSession();
      const base =
        preparedSyncContextRef.current?.record ?? currentRecordRef.current ?? currentRecord;
      if (!base || !state.diff) return;
      const reviewedAt = new Date().toISOString();
      let diff;
      try {
        assertNeonatalSourceChangesReviewed(state.diff, neonatalSourceAcknowledgements);
        diff = resolveNeonatalPlacements(
          base,
          resolveBedOccupancyCollisions(state.diff, bedCollisionResolutions),
          neonatalResolutions,
          reviewedAt,
          ensureRun().by ?? ''
        );
      } catch (error) {
        setState(previous => ({
          ...previous,
          error: getRayenImportErrorMessage(error),
        }));
        return;
      }
      const unresolvedBedCollision = (diff.bedOccupancyCollisions ?? []).some(
        collision =>
          !(diff.bedOccupancyCollisionResolutions ?? []).some(
            resolution => resolution.collisionId === collision.id
          )
      );
      if (unresolvedBedCollision) {
        setState(previous => ({
          ...previous,
          error:
            'La distribución elegida usa una cama que ya está reservada. Revisa las camas destino antes de confirmar.',
        }));
        return;
      }
      const run = ensureRun();
      const executionIdentity = rayenSyncExecutionIdentity(executionRef.current, run.id);
      if (
        !executionIdentity ||
        !isRayenSyncExecutionCurrent(executionRef.current, executionIdentity)
      ) {
        return;
      }
      await persistRayenStructureThenClinical({
        identity: executionIdentity,
        session,
        afterReview: true,
        applyPreviousDays,
        preparePlan: () => {
          const structuralReplan = structuralReplanRef.current;
          if (!matchesRayenStructuralReplan(structuralReplan, executionIdentity)) {
            setState(previous => ({
              ...previous,
              error:
                'La evidencia estructural ya no corresponde a esta revisión. Vuelve a capturar el censo antes de confirmar.',
            }));
            return null;
          }
          const reviewTiming = consumeRayenStructuralReviewTiming(structuralReplan, monotonicNow);
          structuralReplanRef.current = reviewTiming.plan;
          if (reviewTiming.durationMs != null) {
            try {
              recordRunPerformance({ stagesMs: { reviewWait: reviewTiming.durationMs } }, run.id);
            } catch {
              // Aggregate observability must never block a confirmed structural import.
            }
          }
          return {
            base,
            diff,
            cmaAdmissionResolutions,
            finalizeHistoricalDischarges: result =>
              finalizeRayenHistoricalDischarges(
                result,
                dailyRecord,
                queryClient,
                applyPreviousDays,
                session
              ),
            replanDiff: async record => {
              const replanned = await structuralReplan.replan(record);
              assertNeonatalSourceChangesReviewed(replanned, neonatalSourceAcknowledgements);
              return resolveNeonatalPlacements(
                record,
                resolveBedOccupancyCollisions(replanned, bedCollisionResolutions),
                neonatalResolutions,
                reviewedAt,
                run.by ?? ''
              );
            },
            clinicalDay: structuralReplan.clinicalDay,
          };
        },
        executionRef,
        dispatchExecution,
        setState,
        selectedDateRef,
        preparedSyncContextRef,
        structuralReplanRef,
        structuralPersistenceExecutionKeysRef,
        runSerializedPersistence,
        dailyRecord,
        isAdmin,
        ensureRun,
        applyDiff,
        loadAuthoritativeStructuralRecord,
        recordRunPerformance,
        failRun,
        runClinicalStage,
        monotonicNow,
      });
    },
    [
      currentRecord,
      currentRecordRef,
      state.diff,
      applyDiff,
      runClinicalStage,
      dailyRecord,
      queryClient,
      isAdmin,
      ensureRun,
      executionRef,
      dispatchExecution,
      failRun,
      recordRunPerformance,
      loadAuthoritativeStructuralRecord,
      runSerializedPersistence,
      monotonicNow,
      setState,
      preparedSyncContextRef,
      structuralReplanRef,
      structuralPersistenceExecutionKeysRef,
      selectedDateRef,
    ]
  );
};
