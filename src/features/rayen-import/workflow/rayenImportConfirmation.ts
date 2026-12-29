import type { RayenPersistenceContext } from './rayenSnapshotPreviewContracts';
import { assertNeonatalSourceChangesReviewed } from '../domain/reviewedNeonatalSourcePlacement';
import { resolveNeonatalPlacements } from '../domain/neonatalPlacementReview';
import { resolveMaternalDischargeCribReviews } from '../domain/maternalDischargeCribReview';
import type { NeonatalPlacementResolution } from '../contracts/neonatalPlacementReview';
import type { MaternalDischargeWithActiveCribResolution } from '../contracts/maternalDischargeCribReview';
import type { RefObject } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { finalizeRayenHistoricalDischarges } from './finalizeRayenHistoricalDischarges';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { getRayenImportErrorMessage, type RayenImportState } from './rayenImportState';
import { isRayenSyncExecutionCurrent, rayenSyncExecutionIdentity } from './rayenSyncExecutionState';
import {
  consumeRayenStructuralReviewTiming,
  matchesRayenStructuralReplan,
} from './rayenStructuralConvergence';
import { persistRayenStructureThenClinical } from './rayenSnapshotPersistenceExecution';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { defaultMonotonicNow } from '../domain/rayenSyncPerformance';

export interface RayenImportConfirmationInput {
  persistence: RayenPersistenceContext & { selectedDateRef: RefObject<string | undefined> };
  currentRecord: DailyRecord | null | undefined;
  currentRecordRef: RefObject<DailyRecord | null | undefined>;
  state: Pick<RayenImportState, 'diff'>;
  queryClient: QueryClient;
  monotonicNow?: () => number;
}

export const createRayenImportConfirmation =
  ({
    currentRecord,
    currentRecordRef,
    state,
    persistence,
    queryClient,
    monotonicNow = defaultMonotonicNow,
  }: RayenImportConfirmationInput) =>
  async (
    applyPreviousDays: boolean = true,
    neonatalResolutions: NeonatalPlacementResolution[] = [],
    neonatalSourceAcknowledgements: string[] = [],
    maternalDischargeResolutions: MaternalDischargeWithActiveCribResolution[] = []
  ) => {
    const {
      execution: { ref: executionRef, run: registry },
      setState,
      dailyRecord,
      audit: { ensureRun, recordRunPerformance },
    } = persistence;
    // The confirmation belongs to the session that pressed it; a later change stops it.
    const session = guardAuthoringSession();
    const base = registry.prepared.current?.record ?? currentRecordRef.current ?? currentRecord;
    if (!base || !state.diff) return;
    const reviewedAt = new Date().toISOString();
    let diff;
    try {
      assertNeonatalSourceChangesReviewed(state.diff, neonatalSourceAcknowledgements);
      const afterNeonatal = resolveNeonatalPlacements(
        base,
        state.diff,
        neonatalResolutions,
        reviewedAt,
        ensureRun().by ?? ''
      );
      diff = resolveMaternalDischargeCribReviews(
        base,
        afterNeonatal,
        maternalDischargeResolutions,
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
    const run = ensureRun();
    const executionIdentity = rayenSyncExecutionIdentity(executionRef.current, run.id);
    if (
      !executionIdentity ||
      !isRayenSyncExecutionCurrent(executionRef.current, executionIdentity)
    ) {
      return;
    }
    await persistRayenStructureThenClinical({
      ...persistence,
      monotonicNow,
      identity: executionIdentity,
      session,
      afterReview: true,
      applyPreviousDays,
      preparePlan: () => {
        const structuralReplan = registry.replan.current;
        if (!matchesRayenStructuralReplan(structuralReplan, executionIdentity)) {
          setState(previous => ({
            ...previous,
            error:
              'La evidencia estructural ya no corresponde a esta revisión. Vuelve a capturar el censo antes de confirmar.',
          }));
          return null;
        }
        const reviewTiming = consumeRayenStructuralReviewTiming(structuralReplan, monotonicNow);
        registry.replan.current = reviewTiming.plan;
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
            const afterNeonatal = resolveNeonatalPlacements(
              record,
              replanned,
              neonatalResolutions,
              reviewedAt,
              run.by ?? ''
            );
            return resolveMaternalDischargeCribReviews(
              record,
              afterNeonatal,
              maternalDischargeResolutions,
              reviewedAt,
              run.by ?? ''
            );
          },
          clinicalDay: structuralReplan.clinicalDay,
        };
      },
    });
  };
