import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import { stableStringify } from '@/features/rayen-import/workflow/rayenStructuralPersistenceBase';
import { RayenHistoricalCorrectionAfterCommitError } from '@/features/rayen-import/workflow/confirmRayenImport';
import { runRayenStructuralPersistenceLifecycle } from '@/features/rayen-import/workflow/rayenSnapshotPersistenceExecution';
import {
  canSyncWithoutMovementConfirmation,
  resolveRayenSnapshotPlanningStage,
} from '@/features/rayen-import/workflow/rayenSnapshotPlanningDecision';
import {
  executeRayenStructuralPersistence,
  summarizeRayenStructuralCommit,
} from '@/features/rayen-import/workflow/rayenStructuralCommitOutcome';
import {
  consumeRayenStructuralReviewTiming,
  startRayenStructuralReviewTiming,
} from '@/features/rayen-import/workflow/rayenStructuralConvergence';
import type { RayenStructuralReplan } from '@/features/rayen-import/workflow/rayenStructuralConvergence';
import { hasUnchangedRayenStructuralState } from '@/features/rayen-import/workflow/rayenCensusDiffApplication';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { describe, expect, it, vi } from 'vitest';

describe('rayenSnapshotPersistenceExecution', () => {
  const diff = {
    admissions: [],
    updates: [],
    moves: [],
    discharges: [],
    pendingAdministrativeDischarges: [],
    conflicts: [],
    unchangedCount: 1,
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 1,
    },
  } as CensusImportDiff;

  const committedResult = {
    appliedDiff: diff,
    skipped: [],
    historicalCorrectionsPending: false,
    confirmedHandoff: { source: 'snapshot' },
  };

  const createInput = ({
    activeExecutionKeys = new Set<string>(),
    isCurrent = vi.fn().mockReturnValue(true),
    persist = vi.fn().mockResolvedValue(committedResult),
    continueAfterCommit = vi.fn().mockResolvedValue(undefined),
  } = {}) => ({
    executionKey: 'run-1:request-1:2026-08-25',
    activeExecutionKeys,
    isCurrent,
    startPersistence: vi.fn(),
    persist: persist as never,
    continueAfterCommit,
    finishFailedPersistence: vi.fn(),
  });

  describe('runRayenStructuralPersistenceLifecycle', () => {
    it('owns one applied persistence lifecycle and releases its execution key', async () => {
      const input = createInput({ activeExecutionKeys: new Set(['newer-run']) });

      const result = await runRayenStructuralPersistenceLifecycle(input);

      expect(result).toMatchObject({ kind: 'committed', outcome: { kind: 'applied' } });
      expect(input.startPersistence).toHaveBeenCalledOnce();
      expect(input.persist).toHaveBeenCalledOnce();
      expect(input.continueAfterCommit).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'applied' })
      );
      expect(input.finishFailedPersistence).not.toHaveBeenCalled();
      expect(input.activeExecutionKeys).toEqual(new Set(['newer-run']));
    });

    it('does not start a stale or duplicate execution', async () => {
      const stale = createInput({ isCurrent: vi.fn().mockReturnValue(false) });
      const activeExecutionKeys = new Set(['run-1:request-1:2026-08-25']);
      const duplicate = createInput({ activeExecutionKeys });

      await expect(runRayenStructuralPersistenceLifecycle(stale)).resolves.toEqual({
        kind: 'not_started',
      });
      await expect(runRayenStructuralPersistenceLifecycle(duplicate)).resolves.toEqual({
        kind: 'not_started',
      });

      expect(stale.startPersistence).not.toHaveBeenCalled();
      expect(stale.persist).not.toHaveBeenCalled();
      expect(duplicate.startPersistence).not.toHaveBeenCalled();
      expect(duplicate.persist).not.toHaveBeenCalled();
      expect(activeExecutionKeys).toEqual(new Set(['run-1:request-1:2026-08-25']));
    });

    it('reports an uncommitted persistence failure without clinical continuation', async () => {
      const error = new Error('write failed');
      const input = createInput({ persist: vi.fn().mockRejectedValue(error) });

      await expect(runRayenStructuralPersistenceLifecycle(input)).resolves.toEqual({
        kind: 'failed',
      });

      expect(input.finishFailedPersistence).toHaveBeenCalledWith(error);
      expect(input.continueAfterCommit).not.toHaveBeenCalled();
      expect(input.activeExecutionKeys).toEqual(new Set());
    });

    it('routes a normal post-commit clinical failure through the failure handler', async () => {
      const error = new Error('clinical failed');
      const input = createInput({
        continueAfterCommit: vi.fn().mockRejectedValue(error),
      });

      await expect(runRayenStructuralPersistenceLifecycle(input)).resolves.toEqual({
        kind: 'failed',
      });

      expect(input.finishFailedPersistence).toHaveBeenCalledWith(error);
      expect(input.activeExecutionKeys).toEqual(new Set());
    });

    it('preserves fresh-capture propagation after an already committed correction', async () => {
      const correctionError = new RayenHistoricalCorrectionAfterCommitError(
        committedResult as never,
        new Error('historical conflict')
      );
      const clinicalError = new Error('clinical failed after correction');
      const input = createInput({
        persist: vi.fn().mockRejectedValue(correctionError),
        continueAfterCommit: vi.fn().mockRejectedValue(clinicalError),
      });

      await expect(runRayenStructuralPersistenceLifecycle(input)).rejects.toBe(clinicalError);

      expect(input.continueAfterCommit).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'requires_fresh_capture' })
      );
      expect(input.finishFailedPersistence).not.toHaveBeenCalled();
      expect(input.activeExecutionKeys).toEqual(new Set());
    });

    it('silently releases ownership when persistence belongs to a superseded execution', async () => {
      const input = createInput({ persist: vi.fn().mockResolvedValue(null) });

      await expect(runRayenStructuralPersistenceLifecycle(input)).resolves.toEqual({
        kind: 'not_started',
      });

      expect(input.continueAfterCommit).not.toHaveBeenCalled();
      expect(input.finishFailedPersistence).not.toHaveBeenCalled();
      expect(input.activeExecutionKeys).toEqual(new Set());
    });

    it('releases ownership when a route-specific precondition declines to start', async () => {
      const input = createInput();
      input.startPersistence.mockReturnValue(false);

      await expect(runRayenStructuralPersistenceLifecycle(input)).resolves.toEqual({
        kind: 'not_started',
      });

      expect(input.persist).not.toHaveBeenCalled();
      expect(input.continueAfterCommit).not.toHaveBeenCalled();
      expect(input.activeExecutionKeys).toEqual(new Set());
    });
  });
});

describe('rayenSnapshotPreviewDecision', () => {
  const createDiff = (conflictCount = 0): CensusImportDiff => ({
    admissions: [],
    updates: [],
    moves: [],
    discharges: [],
    pendingAdministrativeDischarges: [],
    conflicts:
      conflictCount > 0 ? [{ bedId: 'H1C1', reason: 'La ubicación requiere revisión.' }] : [],
    unchangedCount: 1,
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: conflictCount,
      unchanged: 1,
    },
  });

  describe('canSyncWithoutMovementConfirmation', () => {
    it('persists a true no-change result without opening a review', () => {
      expect(canSyncWithoutMovementConfirmation(createDiff())).toBe(true);
    });

    it('preserves conflict-only no-change persistence while the conflict remains reviewable', () => {
      expect(canSyncWithoutMovementConfirmation(createDiff(1))).toBe(true);
      expect(resolveRayenSnapshotPlanningStage(true, true)).toEqual({ type: 'syncing_clinical' });
    });

    it('does not classify pending previous-day corrections as a no-change plan', () => {
      const diff = {
        ...createDiff(),
        previousDayEdits: [
          {
            day: '2026-07-15',
            reason: 'discharge-day-correction',
            patientNames: ['Paciente prueba'],
            recordExists: true,
            withinEditingWindow: true,
            isSigned: false,
          },
        ],
      } as CensusImportDiff;

      expect(canSyncWithoutMovementConfirmation(diff)).toBe(false);
    });

    it('keeps an unapplied structural conflict cancellable before confirmation', () => {
      expect(resolveRayenSnapshotPlanningStage(false, true)).toEqual({
        type: 'needs_review',
        scope: 'structure',
      });
    });

    it('awaits confirmation for an ordinary structural plan', () => {
      expect(resolveRayenSnapshotPlanningStage(false, false)).toEqual({
        type: 'awaiting_review',
      });
    });
  });
});

describe('rayenStableStringify', () => {
  describe('stableStringify (Rayen structural comparisons)', () => {
    it('ignores key order and omits undefined object entries', () => {
      expect(stableStringify({ b: 1, a: { d: undefined, c: 'x' } })).toBe('{"a":{"c":"x"},"b":1}');
      expect(stableStringify({ a: 1, b: undefined })).toBe(stableStringify({ a: 1 }));
    });

    it('keeps array order and writes undefined values as null', () => {
      expect(stableStringify([2, undefined, null, 1])).toBe('[2,null,null,1]');
      expect(stableStringify(undefined)).toBe('null');
      expect(stableStringify([1, 2])).not.toBe(stableStringify([2, 1]));
    });

    it('escapes keys and strings like JSON', () => {
      expect(stableStringify({ 'a"b': 'c\n' })).toBe('{"a\\"b":"c\\n"}');
    });
  });
});

describe('rayenStructuralCheckpoint', () => {
  const record = (): DailyRecord =>
    ({
      date: '2026-08-27',
      beds: {},
      activeExtraBeds: [],
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '2026-08-27T10:00:00.000Z',
    }) as DailyRecord;

  describe('hasUnchangedRayenStructuralState', () => {
    it('ignores audit timestamps and Rayen history metadata', () => {
      const before = record();
      const after = {
        ...before,
        lastUpdated: '2026-08-27T10:01:00.000Z',
        rayenSync: {
          at: '2026-08-27T10:01:00.000Z',
          by: 'Operador HHR',
          runId: 'run-1',
          status: 'applied',
        },
      } as DailyRecord;

      expect(hasUnchangedRayenStructuralState(before, after)).toBe(true);
    });

    it('compares nested clinical data and detects pending edits even with missing optional fields', () => {
      const before = record();
      before.beds.R1 = {
        ...createEmptyPatient('R1'),
        patientName: 'Demo',
        clinicalEpisodeId: 'one',
        devices: ['CVC'],
      };
      const after = structuredClone(before);
      delete before.beds.R1.birthDate;
      after.beds.R1 = { ...after.beds.R1!, birthDate: undefined };
      expect(hasUnchangedRayenStructuralState(before, after)).toBe(true);
      after.beds.R1.devices = ['CVC', 'CUP'];
      expect(hasUnchangedRayenStructuralState(before, after)).toBe(false);
    });

    it('rejects a metadata checkpoint when an occupancy-only bed changes availability', () => {
      const before = record();
      const after = { ...before, activeExtraBeds: ['BOX 1 UEA'] } as DailyRecord;

      expect(hasUnchangedRayenStructuralState(before, after)).toBe(false);
    });

    it('rejects a metadata checkpoint when a movement collection changes', () => {
      const before = record();
      const after = {
        ...before,
        discharges: [{ id: 'movement-1' }],
      } as DailyRecord;

      expect(hasUnchangedRayenStructuralState(before, after)).toBe(false);
    });
  });
});

describe('rayenStructuralCommitOutcome', () => {
  const emptyDiff: CensusImportDiff = {
    admissions: [],
    updates: [],
    moves: [],
    discharges: [],
    pendingAdministrativeDischarges: [],
    conflicts: [],
    unchangedCount: 1,
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 1,
    },
  };

  const committedResult = (skipped: unknown[] = []) =>
    ({
      appliedDiff: emptyDiff,
      skipped,
      historicalCorrectionsPending: false,
      confirmedHandoff: {},
    }) as never;

  describe('summarizeRayenStructuralCommit', () => {
    it('keeps unapplied previous-day edits visible as skipped work', () => {
      const appliedDiff = {
        ...emptyDiff,
        previousDayEdits: [
          {
            day: '2026-07-27',
            reason: 'discharge-day-correction',
            patientNames: ['Paciente prueba'],
            recordExists: true,
            withinEditingWindow: true,
            isSigned: false,
          },
        ],
      } as CensusImportDiff;

      const summary = summarizeRayenStructuralCommit(
        {
          appliedDiff,
          skipped: [],
          historicalCorrectionsPending: false,
          confirmedHandoff: {} as never,
        } as never,
        false
      );

      expect(summary.skippedItems).toBe(1);
      expect(summary.hasSkippedItems).toBe(true);
    });

    it('counts overlapping historical follow-up signals only once', () => {
      const appliedDiff = {
        ...emptyDiff,
        previousDayEdits: [
          {
            day: '2026-07-27',
            reason: 'discharge-day-correction',
            patientNames: ['Paciente prueba'],
            recordExists: true,
            withinEditingWindow: true,
            isSigned: false,
          },
        ],
      } as CensusImportDiff;

      const summary = summarizeRayenStructuralCommit(
        {
          appliedDiff,
          skipped: [],
          historicalCorrectionsPending: true,
          confirmedHandoff: {} as never,
        } as never,
        true
      );

      expect(summary.skippedItems).toBe(1);
      expect(summary.hasSkippedItems).toBe(true);
    });
  });

  describe('executeRayenStructuralPersistence', () => {
    it('reports one deterministic aggregate duration without changing the outcome', async () => {
      const result = committedResult();
      const now = vi.fn().mockReturnValueOnce(1_000).mockReturnValueOnce(1_275);
      const onDuration = vi.fn();

      await expect(
        executeRayenStructuralPersistence(async () => result, { now, onDuration })
      ).resolves.toMatchObject({ kind: 'applied', result });

      expect(onDuration).toHaveBeenCalledOnce();
      expect(onDuration).toHaveBeenCalledWith(275);
    });

    it('keeps persistence classification authoritative if telemetry reporting fails', async () => {
      const result = committedResult();

      await expect(
        executeRayenStructuralPersistence(async () => result, {
          onDuration: () => {
            throw new Error('telemetry failed');
          },
        })
      ).resolves.toMatchObject({ kind: 'applied', result });
    });

    it('classifies a complete structural write as applied', async () => {
      const result = committedResult();

      await expect(executeRayenStructuralPersistence(async () => result)).resolves.toMatchObject({
        kind: 'applied',
        result,
        commit: { hasSkippedItems: false },
      });
    });

    it('classifies skipped structural work as applied with omissions', async () => {
      const result = committedResult([{ kind: 'admission', bedId: 'R1', reason: 'occupied' }]);

      await expect(executeRayenStructuralPersistence(async () => result)).resolves.toMatchObject({
        kind: 'applied_with_omissions',
        result,
        commit: { hasSkippedItems: true, skippedItems: 1 },
      });
    });

    it('does not report applicable previous-day work as omitted when confirmation includes it', async () => {
      const appliedDiff = {
        ...emptyDiff,
        previousDayEdits: [
          {
            day: '2026-07-27',
            reason: 'discharge-day-correction',
            patientNames: ['Paciente prueba'],
            recordExists: true,
            withinEditingWindow: true,
            isSigned: false,
          },
        ],
      } as CensusImportDiff;
      const result = {
        appliedDiff,
        skipped: [],
        historicalCorrectionsPending: false,
        confirmedHandoff: {},
      } as never;

      await expect(
        executeRayenStructuralPersistence(async () => result, { applyPreviousDays: true })
      ).resolves.toMatchObject({
        kind: 'applied',
        commit: { hasSkippedItems: false, skippedItems: 0 },
      });
    });

    it('preserves a committed write that requires a fresh capture', async () => {
      const result = committedResult();
      const error = new RayenHistoricalCorrectionAfterCommitError(result, new Error('conflict'));

      await expect(
        executeRayenStructuralPersistence(async () => {
          throw error;
        })
      ).resolves.toMatchObject({
        kind: 'requires_fresh_capture',
        result,
        error,
        commit: { hasSkippedItems: true, skippedItems: 1 },
      });
    });

    it('returns an uncommitted persistence error as failed', async () => {
      const error = new Error('write failed');

      await expect(
        executeRayenStructuralPersistence(async () => {
          throw error;
        })
      ).resolves.toEqual({ kind: 'failed', error });
    });

    it('keeps a superseded execution silent', async () => {
      const onDuration = vi.fn();

      await expect(
        executeRayenStructuralPersistence(async () => null, { onDuration })
      ).resolves.toBeNull();

      expect(onDuration).not.toHaveBeenCalled();
    });
  });
});

describe('rayenStructuralConvergence', () => {
  const plan = {
    runId: 'run-1',
    requestId: 'request-1',
    selectedDate: '2026-08-25',
    clinicalDay: '2026-08-25',
    replan: async () => ({}) as never,
  } satisfies RayenStructuralReplan;

  describe('Rayen structural review timing', () => {
    it('consumes each human review interval once and can restart after replanning', () => {
      const first = startRayenStructuralReviewTiming(plan, () => 1_000);
      const consumedFirst = consumeRayenStructuralReviewTiming(first, () => 1_650);

      expect(consumedFirst.durationMs).toBe(650);
      expect(consumedFirst.plan).not.toHaveProperty('reviewStartedAtMs');
      expect(
        consumeRayenStructuralReviewTiming(consumedFirst.plan, () => 2_000).durationMs
      ).toBeNull();

      const replanned = startRayenStructuralReviewTiming(consumedFirst.plan, () => 2_100);
      expect(consumeRayenStructuralReviewTiming(replanned, () => 2_400).durationMs).toBe(300);
    });
  });
});
