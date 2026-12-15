import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import { buildRayenSyncDiagnosticReport } from '@/features/rayen-import/domain/rayenSyncDiagnosticReport';
import {
  buildAppliedRayenSyncEvent,
  buildRayenSyncCoverage,
} from '@/features/rayen-import/domain/rayenSyncHistory';
import type { RayenSyncRun } from '@/features/rayen-import/domain/rayenSyncHistory';
import {
  INITIAL_RAYEN_SYNC_EXECUTION_STATE,
  isRayenSyncExecutionCancellableBeforeCommit,
  isRayenSyncExecutionSettled,
  isRayenSyncPreviewStage,
  matchesRayenSyncExecution,
  rayenSyncExecutionKey,
  rayenSyncExecutionReducer,
  releaseRayenSyncExecutionLock,
} from '@/features/rayen-import/hooks/rayenSyncExecutionState';
import type { RayenSyncExecutionContext } from '@/features/rayen-import/hooks/rayenSyncExecutionState';
import {
  classifyRayenSyncError,
  classifyRayenSyncIssueReason,
} from '@/features/rayen-import/observability/rayenSyncDiagnostics';
import { DailyRecordSchema, RayenSyncEventSchema } from '@/schemas/zod/dailyRecord';
import { buildInitializedDayRecord } from '@/services/repositories/dailyRecordInitializationSupport';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import { RAYEN_SYNC_STRUCTURAL_ISSUE_REASONS, type RayenSyncEvent } from '@/types/domain/rayenSync';
import { describe, expect, it } from 'vitest';

describe('rayenSyncDiagnosticReport', () => {
  const event: RayenSyncEvent = {
    id: 'run-test',
    sourceDate: '2026-10-17',
    startedAt: '2026-10-18T15:00:00Z',
    by: 'Operador',
    status: 'partial',
    structuralReview: {
      structureConfirmed: true,
      isolatedConflicts: 1,
      historicalCorrectionsPending: false,
      historicalCorrectionsRequireFreshCapture: false,
      issues: [
        {
          bedId: null,
          reason: 'historical-reconstruction',
          diagnostic: {
            patientName: 'Paciente sintético',
            document: 'PAS-TEST',
            bedId: 'C-R3',
            censusDate: '2026-10-17',
            detail: 'El informe no identifica el episodio.',
            source: 'gestion-camas/egresos',
            sourceTimestamp: '18-10-2026 00:19',
            sourceClinicalDay: '2026-10-17',
          },
        },
      ],
    },
  };

  it('conserva cada motivo estructural y admite motivos de versiones futuras', () => {
    for (const reason of [...RAYEN_SYNC_STRUCTURAL_ISSUE_REASONS, 'future-reason']) {
      const stored = RayenSyncEventSchema.parse({
        ...event,
        structuralReview: { ...event.structuralReview, issues: [{ bedId: 'R1', reason }] },
      });
      expect(stored.structuralReview?.issues?.[0]?.reason).toBe(
        reason === 'future-reason' ? 'unclassified' : reason
      );
    }
  });
  describe('explicit clinical diagnostic export', () => {
    it('persists and exports network failure independently of initial readiness', () => {
      const parsed = RayenSyncEventSchema.parse({
        ...event,
        status: 'failed',
        failureReason: 'snapshot_network_error',
      });
      const report = buildRayenSyncDiagnosticReport([parsed]);
      expect(report.attempts[0].failureReason).toBe('snapshot_network_error');
      expect(report.interpretation).toContain('source describe las conexiones al iniciar');
    });
    it('preserves case evidence through persistence and exports it without arbitrary payloads', () => {
      const parsed = RayenSyncEventSchema.parse(event);
      const report = buildRayenSyncDiagnosticReport([
        { ...parsed, rawPayload: 'SECRET' } as RayenSyncEvent,
      ]);
      expect(report.attempts[0].issues[0]).toMatchObject({
        patientName: 'Paciente sintético',
        document: 'PAS-TEST',
        bedId: 'C-R3',
        clinicalEpisodeId: null,
        sourceClinicalDay: '2026-10-17',
        detail: 'El informe no identifica el episodio.',
        code: 'HHR-SYNC-1/census/historical-reconstruction',
      });
      expect(JSON.stringify(report)).not.toContain('SECRET');
    });
    it('does not invent missing identities in legacy issues', () => {
      const legacy = {
        ...event,
        structuralReview: {
          ...event.structuralReview!,
          issues: [{ bedId: 'R3', reason: 'unclassified' as const }],
        },
      };
      expect(buildRayenSyncDiagnosticReport([legacy]).attempts[0].issues[0]).toMatchObject({
        patientName: null,
        document: null,
      });
    });
    it('uses exact episode identity, never the new occupant or the mother sharing a document', () => {
      const record = asStoredDailyRecordShape({
        date: '2026-10-17',
        beds: {
          R3: {
            patientName: 'Madre',
            rut: 'TEST',
            clinicalEpisodeId: 'mother',
            clinicalCrib: { patientName: 'RN', rut: 'TEST', clinicalEpisodeId: 'child' },
          },
        },
      });
      const errors = [
        {
          bedId: 'R3',
          clinicalEpisodeId: 'child',
          source: 'patch' as const,
          reason: 'write_failed' as const,
          message: 'RAW_SECRET',
        },
      ];
      expect(
        buildRayenSyncCoverage(2, errors, '', record).issues?.[0].diagnostic?.patientName
      ).toBe('RN');
      const both = buildRayenSyncCoverage(
        2,
        [...errors, { ...errors[0], clinicalEpisodeId: 'mother' }],
        '',
        record
      );
      expect(both.issues?.map(issue => issue.diagnostic?.patientName)).toEqual(['RN', 'Madre']);
      expect(both).toMatchObject({ completed: 0, errors: 2 });

      const missing = buildRayenSyncCoverage(
        2,
        [{ ...errors[0], clinicalEpisodeId: 'previous' }],
        '',
        record
      );
      expect(missing.issues?.[0].diagnostic?.patientName).toBeUndefined();
      expect(JSON.stringify(missing)).not.toContain('RAW_SECRET');
    });

    it('exports clinical cudyrRecovery details, cause and resolved bed for wildcard episode issues', () => {
      const record = asStoredDailyRecordShape({
        date: '2026-10-27',
        beds: {
          H5C2: {
            patientName: 'Paciente Sintética',
            rut: '11.111.111-1',
            clinicalEpisodeId: 'synthetic-ep-1',
          },
        },
      });
      const coverage = buildRayenSyncCoverage(
        1,
        [
          {
            bedId: '*',
            clinicalEpisodeId: 'synthetic-ep-1',
            source: 'cudyr',
            reason: 'source_unavailable',
            cause: 'invalid_response',
            cudyrRecovery: { kind: 'attribution_unreliable', targetDate: '2026-10-26' },
            message: 'attribution_unreliable',
          },
        ],
        '2026-10-27T22:03:00Z',
        record
      );
      const report = buildRayenSyncDiagnosticReport([
        {
          ...event,
          sourceDate: '2026-10-27',
          structuralReview: undefined,
          coverage,
        },
      ]);
      expect(report.attempts[0].issues[0]).toMatchObject({
        stage: 'clinical',
        code: 'HHR-SYNC-1/cudyr/source_unavailable',
        cause: 'invalid_response',
        cudyrRecovery: { kind: 'attribution_unreliable', targetDate: '2026-10-26' },
        bedId: 'H5C2',
        clinicalEpisodeId: 'synthetic-ep-1',
        patientName: 'Paciente Sintética',
        sourceClinicalDay: '2026-10-26',
        detail: 'attribution_unreliable',
      });
    });
  });
});

describe('rayenSyncDiagnostics', () => {
  describe('rayenSyncDiagnostics', () => {
    it.each([
      {
        label: 'concurrent modification',
        error: Object.assign(new Error('El registro fue modificado por otro usuario'), {
          code: 'aborted',
        }),
        expected: 'concurrency',
      },
      {
        label: 'aborted write',
        error: Object.assign(new Error('write rejected'), { code: 'aborted' }),
        expected: 'concurrency',
      },
      {
        label: 'deadline',
        error: Object.assign(new Error('deadline exceeded'), {
          code: 'functions/deadline-exceeded',
        }),
        expected: 'timeout',
      },
      {
        label: 'missing endpoint',
        error: Object.assign(new Error('endpoint missing'), { code: 'functions/not-found' }),
        expected: 'unsupported',
      },
      {
        label: 'network failure',
        error: Object.assign(new Error('Failed to fetch'), { code: 'network-request-failed' }),
        expected: 'unavailable',
      },
      {
        label: 'clinical policy promotion during a run',
        error: Object.assign(new Error('La política clínica cambió durante la sincronización'), {
          code: 'rayen-clinical-policy-changed',
        }),
        expected: 'policy_unavailable',
      },
      {
        label: 'invalid confirmation',
        error: new Error('El backend devolvió una confirmación inválida'),
        expected: 'invalid_response',
      },
      {
        label: 'unclassified provider failure',
        error: new Error('sensitive provider payload'),
        expected: 'unexpected',
      },
    ])('$label maps to $expected', ({ error, expected }) => {
      expect(classifyRayenSyncError(error)).toBe(expected);
    });

    it('maps one operational classification to a bounded source-aware history reason', () => {
      expect(classifyRayenSyncIssueReason('devices', new Error('deadline exceeded'))).toBe(
        'source_timeout'
      );
      expect(classifyRayenSyncIssueReason('staffing', new Error('HTTP 503'))).toBe(
        'source_unavailable'
      );
      expect(classifyRayenSyncIssueReason('patch', new Error('Failed to fetch'))).toBe(
        'write_failed'
      );
      expect(classifyRayenSyncIssueReason('patch', new Error('unknown provider detail'))).toBe(
        'write_failed'
      );
    });
  });
});

describe('rayenSyncExecutionState', () => {
  const context = (
    runId: string,
    requestId: string,
    selectedDate = '2026-08-07'
  ): RayenSyncExecutionContext => ({
    runId,
    requestId,
    selectedDate,
    clinicalDay: '2026-08-08',
    timeZone: 'Pacific/Easter',
    target: selectedDate === '2026-08-08' ? 'current' : 'historical',
    lookbackDays: selectedDate === '2026-08-08' ? 0 : 1,
    baseRevision: 'revision-1',
    policy: Object.freeze({ mode: 'preview', clinicalBatchMode: 'enforced', revision: 3 }),
    policyRevision: 3,
    queryRange: Object.freeze({ dateStart: selectedDate, dateEnd: '2026-08-09' }),
    preparedAt: '2026-08-08T18:00:00.000Z',
  });

  const activate = (execution: RayenSyncExecutionContext) =>
    rayenSyncExecutionReducer(
      rayenSyncExecutionReducer(INITIAL_RAYEN_SYNC_EXECUTION_STATE, {
        type: 'prepare',
        runId: execution.runId,
        selectedDate: execution.selectedDate,
      }),
      { type: 'activate', context: execution }
    );

  describe('rayenSyncExecutionReducer', () => {
    it('advances one correlated execution through mutually exclusive stages', () => {
      const execution = context('run-1', 'request-1');
      const active = activate(execution);

      const planning = rayenSyncExecutionReducer(active, {
        type: 'transition',
        runId: execution.runId,
        requestId: execution.requestId,
        selectedDate: execution.selectedDate,
        stage: { type: 'planning_structure' },
      });

      expect(active.stage).toEqual({ type: 'capturing' });
      expect(planning.stage).toEqual({ type: 'planning_structure' });
      expect(planning.context).toEqual(execution);
    });

    it.each([
      { label: 'run', runId: 'run-old', requestId: 'request-new', selectedDate: '2026-08-08' },
      { label: 'request', runId: 'run-new', requestId: 'request-old', selectedDate: '2026-08-08' },
      { label: 'date', runId: 'run-new', requestId: 'request-new', selectedDate: '2026-08-07' },
    ])('ignores a late response with a stale $label identity', staleIdentity => {
      const latest = activate(context('run-new', 'request-new', '2026-08-08'));

      const stale = rayenSyncExecutionReducer(latest, {
        type: 'transition',
        ...staleIdentity,
        stage: { type: 'awaiting_review' },
      });

      expect(stale).toBe(latest);
      expect(stale.stage).toEqual({ type: 'capturing' });
    });

    it('does not revive a cancelled execution when its capture finishes late', () => {
      const execution = context('run-1', 'request-1');
      const active = activate(execution);
      const cancelled = rayenSyncExecutionReducer(active, {
        type: 'cancel',
        runId: execution.runId,
      });

      const late = rayenSyncExecutionReducer(cancelled, {
        type: 'transition',
        runId: execution.runId,
        requestId: execution.requestId,
        selectedDate: execution.selectedDate,
        stage: { type: 'awaiting_review' },
      });

      expect(cancelled.stage).toEqual({ type: 'cancelled' });
      expect(late).toBe(cancelled);
      expect(
        matchesRayenSyncExecution(cancelled, {
          runId: execution.runId,
          requestId: execution.requestId,
          selectedDate: execution.selectedDate,
        })
      ).toBe(false);
    });

    it.each([
      { type: 'complete' } as const,
      { type: 'partial', retry: 'clinical_only' } as const,
      { type: 'failed' } as const,
    ])('does not revive a settled $type execution with a late callback', terminalStage => {
      const execution = context('run-1', 'request-1');
      const identity = {
        runId: execution.runId,
        requestId: execution.requestId,
        selectedDate: execution.selectedDate,
      };
      // Walk the real graph: a terminal stage is only reachable from the clinical stage.
      const clinical = (
        [
          { type: 'planning_structure' },
          { type: 'persisting_structure' },
          { type: 'syncing_clinical' },
        ] as const
      ).reduce(
        (state, stage) =>
          rayenSyncExecutionReducer(state, { type: 'transition', ...identity, stage }),
        activate(execution)
      );
      const settled = rayenSyncExecutionReducer(clinical, {
        type: 'transition',
        ...identity,
        stage: terminalStage,
      });
      expect(settled.stage).toEqual(terminalStage);

      const late = rayenSyncExecutionReducer(settled, {
        type: 'transition',
        runId: execution.runId,
        requestId: execution.requestId,
        selectedDate: execution.selectedDate,
        stage: { type: 'planning_structure' },
      });

      expect(late).toBe(settled);
      expect(late.stage).toEqual(terminalStage);
      expect(
        matchesRayenSyncExecution(settled, {
          runId: execution.runId,
          requestId: execution.requestId,
          selectedDate: execution.selectedDate,
        })
      ).toBe(false);
    });

    it('replaces an obsolete pending execution without inheriting its review state', () => {
      const old = activate(context('run-old', 'request-old'));
      const oldReview = rayenSyncExecutionReducer(old, {
        type: 'transition',
        runId: 'run-old',
        requestId: 'request-old',
        stage: { type: 'awaiting_review' },
      });

      const next = rayenSyncExecutionReducer(oldReview, {
        type: 'prepare',
        runId: 'run-new',
        selectedDate: '2026-08-08',
      });

      expect(next).toEqual({
        context: null,
        pending: { runId: 'run-new', selectedDate: '2026-08-08' },
        stage: { type: 'preparing_context' },
        outcome: { structuralConflicts: 0, skippedItems: 0 },
      });
    });

    it('keeps review facts correlated with the execution and resets them for the next run', () => {
      const execution = context('run-1', 'request-1');
      const active = activate(execution);
      const recorded = rayenSyncExecutionReducer(active, {
        type: 'record_outcome',
        runId: execution.runId,
        requestId: execution.requestId,
        selectedDate: execution.selectedDate,
        structuralConflicts: 2,
        skippedItems: 1,
      });

      expect(recorded.outcome).toEqual({ structuralConflicts: 2, skippedItems: 1 });

      const stale = rayenSyncExecutionReducer(recorded, {
        type: 'record_outcome',
        runId: 'run-old',
        structuralConflicts: 5,
      });
      expect(stale).toBe(recorded);

      const next = rayenSyncExecutionReducer(recorded, {
        type: 'prepare',
        runId: 'run-2',
        selectedDate: '2026-08-08',
      });
      expect(next.outcome).toEqual({ structuralConflicts: 0, skippedItems: 0 });
    });

    it('replaces resolved preview conflicts with the committed plan outcome', () => {
      let state = activate(context('run-1', 'request-1'));
      const identity = { runId: 'run-1', requestId: 'request-1' };
      state = rayenSyncExecutionReducer(state, {
        type: 'record_outcome',
        ...identity,
        structuralConflicts: 1,
      });
      for (const type of [
        'planning_structure',
        'awaiting_review',
        'persisting_structure',
      ] as const) {
        state = rayenSyncExecutionReducer(state, {
          type: 'transition',
          ...identity,
          stage: { type },
        });
      }
      state = rayenSyncExecutionReducer(state, {
        type: 'record_outcome',
        ...identity,
        committed: true,
        structuralConflicts: 0,
        skippedItems: 0,
      });
      expect(state.outcome).toEqual({ structuralConflicts: 0, skippedItems: 0 });
      const unresolved = rayenSyncExecutionReducer(state, {
        type: 'record_outcome',
        ...identity,
        committed: true,
        structuralConflicts: 1,
        skippedItems: 2,
      });
      expect(unresolved.outcome).toEqual({ structuralConflicts: 1, skippedItems: 2 });
    });

    it('keeps a newer execution lock when an obsolete apply settles', () => {
      const oldKey = rayenSyncExecutionKey({
        runId: 'run-old',
        requestId: 'request-old',
        selectedDate: '2026-08-07',
      });
      const newKey = rayenSyncExecutionKey({
        runId: 'run-new',
        requestId: 'request-new',
        selectedDate: '2026-08-08',
      });

      expect(oldKey).not.toBe(newKey);
      expect(releaseRayenSyncExecutionLock(newKey, oldKey)).toBe(newKey);
      expect(releaseRayenSyncExecutionLock(newKey, newKey)).toBeNull();
    });

    it('keeps error content visible during failed', () => {
      expect(isRayenSyncPreviewStage({ type: 'failed' })).toBe(true);
    });

    it.each(['persisting_structure', 'syncing_clinical'] as const)(
      'devuelve al censo durante %s: el progreso vive en la barra, no en el modal',
      stage => {
        expect(isRayenSyncPreviewStage({ type: stage })).toBe(false);
      }
    );

    it.each(['preparing_context', 'capturing', 'planning_structure', 'awaiting_review'] as const)(
      'allows cancelling %s before the structural commit',
      stage => {
        expect(isRayenSyncExecutionCancellableBeforeCommit({ type: stage })).toBe(true);
      }
    );

    it.each(['persisting_structure', 'syncing_clinical'] as const)(
      'keeps %s running after its presentation is dismissed',
      stage => {
        expect(isRayenSyncExecutionCancellableBeforeCommit({ type: stage })).toBe(false);
      }
    );

    it('distinguishes structural review from review after a confirmed handoff', () => {
      expect(
        isRayenSyncExecutionCancellableBeforeCommit({ type: 'needs_review', scope: 'structure' })
      ).toBe(true);
      expect(
        isRayenSyncExecutionCancellableBeforeCommit({ type: 'needs_review', scope: 'post_commit' })
      ).toBe(false);
      expect(isRayenSyncExecutionSettled({ type: 'needs_review', scope: 'post_commit' })).toBe(
        true
      );
    });
  });
});

describe('rayenSyncHistoryRetiredModes', () => {
  const run: RayenSyncRun = {
    id: 'run-1',
    sourceDate: '2026-07-14',
    startedAt: '2026-07-14T10:00:00.000Z',
    by: 'Operador HHR',
    source: {
      extensionVersion: '0.5.0',
      protocolVersion: 1,
      fichaMedico: 'ready',
      gestionCamas: 'ready',
    },
    policy: { mode: 'preview', clinicalBatchMode: 'enforced', revision: 3 },
  };

  const diff = {
    admissions: [],
    updates: [],
    moves: [],
    discharges: [],
    pendingAdministrativeDischarges: [],
    conflicts: [],
    unchangedCount: 3,
    summary: {
      admissions: 1,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 3,
    },
  } as CensusImportDiff;

  describe('a sync history written before the modes were retired', () => {
    it.each(['off', 'shadow'] as const)('still reads a %s event', clinicalBatchMode => {
      const event = {
        ...buildAppliedRayenSyncEvent(run, diff, '2026-07-14T10:01:00.000Z'),
        policy: { mode: 'preview' as const, clinicalBatchMode, revision: 3 },
      };
      const record = DailyRecordSchema.parse({
        ...buildInitializedDayRecord('2026-07-14', null),
        rayenSyncHistory: [event],
      });
      expect(record.rayenSyncHistory).toEqual([event]);
    });
  });
});
