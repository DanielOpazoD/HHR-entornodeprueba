import { runClinicalFill, type ClinicalFillDeps } from './support/batchClinicalFill';
import { renderHook } from '@testing-library/react';
import { vi } from 'vitest';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import { resolveMaternalDischargeCribReviews } from '@/features/rayen-import/domain/maternalDischargeCribReview';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import type { MaternalDischargeCribAction } from '@/features/rayen-import/contracts/maternalDischargeCribReview';
import type { RayenHistoryScaleEvent } from '@/features/rayen-import/bridge/rayenImportBridge';
import type { RayenInvasiveDeviceEntry } from '@/features/rayen-import/mapping/mapDeviceToInstance';
import { buildStructuralReviewEvidence } from '@/features/rayen-import/domain/clinicalStageResolution';
import { presentRayenSyncOutcome } from '@/features/rayen-import/components/rayenSyncPresentation';
import { prepareRayenSyncTemporalContext } from '@/features/rayen-import/workflow/rayenSyncTemporalContext';
import { resolveConfirmedRayenCensusHandoff } from '@/features/rayen-import/workflow/rayenCensusPersistenceGuard';
import { useRayenSyncAudit } from '@/features/rayen-import/hooks/useRayenSyncAudit';
import { prepareDailyRecordForPersistence } from '@/services/repositories/dailyRecordPersistencePreparation';
import { DailyRecordSchema } from '@/schemas/zodSchemas';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { applyPatches } from '@/utils/patchUtils';
import {
  receiveCorrelatedCapture,
  REPLAY_NOW,
  type SyntheticRayenCapture,
} from './deterministicClinicalReplay.fixtures';

interface ReplayEvidence {
  devicesByEpisode?: Record<string, RayenInvasiveDeviceEntry[]>;
  deviceErrorsByEpisode?: Record<string, string>;
  historyByEpisode?: Record<string, RayenHistoryScaleEvent[]>;
  formsByEpisode?: Record<string, unknown[]>;
  formsErrorByEpisode?: Record<string, string>;
  cudyrResponse?: Awaited<ReturnType<ClinicalFillDeps['fetchCudyrCategories']>>;
  maternalDischargeAction?: MaternalDischargeCribAction;
}

interface ReplayResult {
  record: DailyRecord;
  target: Awaited<ReturnType<typeof prepareRayenSyncTemporalContext>>['target'];
  structural: ReturnType<typeof applyCensusImportDiff>;
  clinical: Awaited<ReturnType<typeof runClinicalFill>>;
  clinicalWrites: number;
  terminalEvent: NonNullable<DailyRecord['rayenSyncHistory']>[number];
  presentation: ReturnType<typeof presentRayenSyncOutcome>;
}

let runSequence = 0;

export const replay = async (
  current: DailyRecord,
  capture: SyntheticRayenCapture,
  evidence: ReplayEvidence = {},
  now = REPLAY_NOW
): Promise<ReplayResult> => {
  const runId = `synthetic-replay-${++runSequence}`;
  const { snapshot, bundle } = receiveCorrelatedCapture(capture);
  let stored = current;
  const currentRecordRef: { current: DailyRecord } = { current: stored };
  const persistPatch = async (patch: DailyRecordPatch): Promise<void> => {
    stored = DailyRecordSchema.parse(
      JSON.parse(
        JSON.stringify(prepareDailyRecordForPersistence(applyPatches(stored, patch), current.date))
      )
    );
    currentRecordRef.current = stored;
  };
  let auditClockTick = 0;
  const audit = renderHook(() =>
    useRayenSyncAudit({
      currentRecordRef,
      patchDailyRecord: ({ partial }) => persistPatch(partial),
      actor: 'Operador sintético',
      now: () => new Date(now.getTime() + auditClockTick++ * 1_000),
      createId: () => runId,
    })
  );
  const run = audit.result.current.startRun(undefined, undefined, {
    mode: 'preview',
    revision: 1,
    clinicalBatchMode: 'enforced',
  });
  const prepared = await prepareRayenSyncTemporalContext({
    displayedRecord: current,
    runId,
    loadFreshRecord: async () => current,
    now: () => now,
  });
  const reference = new Date(snapshot.capturedAt);
  const planned = reconcileCensus(prepared.record, snapshot, { reference });
  const rawDiff =
    bundle.egresoRows.length > 0
      ? applyEgresoReport(planned, bundle.egresoRows, prepared.record)
      : planned;
  const diff =
    rawDiff.maternalDischargeReviews?.length && evidence.maternalDischargeAction
      ? resolveMaternalDischargeCribReviews(
          prepared.record,
          rawDiff,
          rawDiff.maternalDischargeReviews.map(review => ({
            reviewId: review.reviewId,
            action: evidence.maternalDischargeAction!,
            ...(evidence.maternalDischargeAction === 'hospitalize-rn'
              ? {
                  targetBedId: review.suggestedTargetBedId,
                  effectiveAt: reference.toISOString(),
                }
              : {}),
          })),
          reference.toISOString(),
          'Operador sintético'
        )
      : rawDiff;
  let movementSequence = 0;
  const structural = applyCensusImportDiff(prepared.record, diff, {
    idFactory: () => `${runId}-movement-${++movementSequence}`,
    now: reference,
    actor: 'Operador sintético',
    syncRunId: runId,
  });
  const applied = audit.result.current.applyRunToRecord(structural.record, diff);
  const confirmed = prepareDailyRecordForPersistence(applied.record, prepared.selectedDate);
  stored = DailyRecordSchema.parse(JSON.parse(JSON.stringify(confirmed)));
  currentRecordRef.current = stored;
  const handoff = resolveConfirmedRayenCensusHandoff(
    {
      record: stored,
      result: {
        date: prepared.selectedDate,
        savedHere: true,
        state: 'confirmed',
        localCopy: 'current',
        confirmedRecord: stored,
      },
    },
    { date: prepared.selectedDate, clinicalDay: prepared.target.clinicalDay, runId, diff }
  );
  const applyPatch = vi.fn(async (patch: DailyRecordPatch) => {
    await persistPatch(patch);
  });
  const deps: ClinicalFillDeps = {
    fetchDeviceReport: vi.fn(async (episodeId: string) => ({
      base64: '',
      ...(evidence.deviceErrorsByEpisode?.[episodeId]
        ? { error: evidence.deviceErrorsByEpisode[episodeId] }
        : evidence.devicesByEpisode?.[episodeId]
          ? { entries: evidence.devicesByEpisode[episodeId], source: 'json' as const }
          : {}),
    })),
    extractDeviceItems: vi.fn().mockResolvedValue([]),
    fetchHistoryScales: vi.fn(async (episodeId: string) => ({
      events: evidence.historyByEpisode?.[episodeId] ?? [],
      nursingActivity: [],
      effectiveLookbackDays: 14,
      coverageWindowStartIsoDay: prepared.selectedDate,
      coverageWindowEndIsoDay: prepared.target.clinicalDay,
    })),
    fetchScalesForms: vi.fn(async (episodeId: string) => ({
      forms: evidence.formsByEpisode?.[episodeId] ?? [],
      error: evidence.formsErrorByEpisode?.[episodeId],
    })),
    fetchCudyrCategories: vi.fn().mockResolvedValue(
      evidence.cudyrResponse ?? {
        items: [],
        source: 'gestion_camas',
        historyAvailable: true,
      }
    ),
    applyPatch,
    allowedClinicalEpisodeIds: handoff.safeClinicalEpisodeIds,
    now: () => now,
    createId: () => `${runId}-clinical`,
  };
  const clinical = await runClinicalFill(handoff.record, handoff.clinicalDay, deps);
  await audit.result.current.completeRun(handoff.record, clinical, null, run.id, {
    structuralReview: buildStructuralReviewEvidence(handoff),
  });
  const persistedTerminalEvent = stored.rayenSyncHistory?.find(event => event.id === runId);
  if (!persistedTerminalEvent) {
    throw new Error('El cierre terminal no sobrevivió a la persistencia del censo.');
  }
  audit.unmount();
  return {
    record: stored,
    target: prepared.target,
    structural,
    clinical,
    clinicalWrites: applyPatch.mock.calls.length,
    terminalEvent: persistedTerminalEvent,
    presentation: presentRayenSyncOutcome(persistedTerminalEvent),
  };
};
