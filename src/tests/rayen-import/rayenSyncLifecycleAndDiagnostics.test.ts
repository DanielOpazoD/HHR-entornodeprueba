import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { ClinicalFillError } from '@/features/rayen-import/contracts/clinicalFillContracts';
import { buildRayenSyncDiagnosticReport } from '@/features/rayen-import/domain/rayenSyncDiagnosticReport';
import { createRayenSyncRunLifecycle } from '@/features/rayen-import/domain/rayenSyncRunLifecycle';
import {
  buildRayenSyncSessionReport,
  summarizeSyncMeasurements,
} from '@/features/rayen-import/domain/rayenSyncSessionReport';
import {
  classifyRayenSyncError,
  classifyRayenSyncIssueReason,
} from '@/features/rayen-import/observability/rayenSyncDiagnostics';
import {
  INITIAL_RAYEN_SYNC_EXECUTION_STATE,
  isRayenSyncExecutionCancellableBeforeCommit,
  isRayenSyncExecutionSettled,
  isRayenSyncPreviewStage,
  matchesRayenSyncExecution,
  rayenSyncExecutionKey,
  rayenSyncExecutionReducer,
  type RayenSyncExecutionContext,
} from '@/features/rayen-import/workflow/rayenSyncExecutionState';
import {
  buildAppliedRayenSyncEvent,
  buildRayenSyncCoverage,
  type RayenSyncRun,
} from '@/features/rayen-import/workflow/rayenSyncHistory';
import { createRayenSyncPersistenceQueue } from '@/features/rayen-import/workflow/rayenSyncPersistenceQueue';
import {
  createRayenSyncExecutionContext,
  prepareRayenSyncTemporalContext,
  validatePreparedRayenSyncContextAtCompletion,
} from '@/features/rayen-import/workflow/rayenSyncTemporalContext';
import {
  DailyRecordSchema,
  RayenSyncEventSchema,
  RayenSyncMetaSchema,
} from '@/schemas/zod/dailyRecord';
import { buildInitializedDayRecord } from '@/services/repositories/dailyRecordInitializationSupport';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { RAYEN_SYNC_STRUCTURAL_ISSUE_REASONS, type RayenSyncEvent } from '@/types/domain/rayenSync';
import { HISTORICAL_SYNC_UNSUPPORTED_MESSAGE } from '@/features/rayen-import/workflow/reportDateHelpers';
import { describe, expect, it, vi } from 'vitest';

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

    it('distinguishes executions for different days and requests', () => {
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

describe('rayenSyncIssueCause', () => {
  const failure = (message: string, reason: ClinicalFillError['reason'] = 'source_unavailable') =>
    ({
      bedId: 'R1',
      clinicalEpisodeId: 'E1',
      source: 'scales',
      reason,
      message,
    }) as ClinicalFillError;

  const causeOf = (error: ClinicalFillError) =>
    buildRayenSyncCoverage(1, [error], '2026-10-31T23:00:00.000Z').issues?.[0].cause;

  describe('the sync history explains why a source could not be read', () => {
    it.each([
      [
        'Las escalas no fueron autorizadas para el episodio de esta pestaña.',
        'episode_not_authorized',
      ],
      ['Sin token de Ficha Médico: inicia sesión.', 'session_required'],
      ['No se pudo consultar el informe (HTTP 403).', 'permission_denied'],
      ['El archivo excedió el tiempo de lectura.', 'source_timeout'],
      ['La extensión no respondió. Actualícela o conecte Gestión de Camas.', 'source_timeout'],
      ['Error interno 503 de la paciente sintética', 'source_unavailable'],
    ])('classifies "%s" as %s and does not keep the message', (message, cause) => {
      const error = failure(message);
      expect(causeOf(error)).toBe(cause);
      expect(
        JSON.stringify(buildRayenSyncCoverage(1, [error], '2026-10-31T23:00:00.000Z'))
      ).not.toContain(message);
    });

    it('keeps the cause the reader already knew instead of guessing it from the message', () => {
      expect(causeOf({ ...failure('Fila 9: sintética.'), cause: 'invalid_response' })).toBe(
        'invalid_response'
      );
    });

    it('leaves out the cause when the failure was not reading a source', () => {
      expect(
        causeOf(failure('Otro escritor cambió el censo.', 'concurrent_write'))
      ).toBeUndefined();
    });

    it('keeps a known cause when the history is read back and tolerates an unknown one', () => {
      const coverage = buildRayenSyncCoverage(
        1,
        [failure('Sin token')],
        '2026-10-31T23:00:00.000Z'
      );
      const read = (cause: unknown) =>
        RayenSyncMetaSchema.parse({
          at: '2026-10-31T23:00:00.000Z',
          by: 'sintetico',
          coverage: { ...coverage, issues: coverage.issues?.map(issue => ({ ...issue, cause })) },
        }).coverage?.issues?.[0];
      expect(read('session_required')?.cause).toBe('session_required');
      const unknown = read('causa_de_una_version_futura');
      expect(unknown?.cause).toBeUndefined();
      expect(unknown?.reason).toBe('source_unavailable');
    });

    it('names a patient discharged today by exact episode, not as an old unidentified attempt', () => {
      const record = asStoredDailyRecordShape({
        date: '2026-11-01',
        beds: {},
        discharges: [
          {
            id: 'alta',
            bedId: 'R2',
            patientName: 'Paciente Sintética',
            rut: '11.111.111-1',
            clinicalEpisodeId: 'E1',
          },
        ],
      });
      const error = { ...failure('Fuente no disponible'), bedId: '*' };
      const issue = buildRayenSyncCoverage(1, [error], '2026-11-01T18:50:00.000Z', record)
        .issues?.[0];
      expect(issue?.diagnostic).toMatchObject({
        patientName: 'Paciente Sintética',
        document: '11.111.111-1',
        bedId: 'R2',
        clinicalEpisodeId: 'E1',
      });
    });

    it('does not borrow the identity of a deleted movement', () => {
      const record = asStoredDailyRecordShape({
        date: '2026-11-01',
        beds: {},
        discharges: [
          {
            id: 'alta',
            bedId: 'R2',
            patientName: 'Paciente Sintética',
            rut: '11.111.111-1',
            clinicalEpisodeId: 'E1',
            deletedAt: '2026-11-01T12:00:00.000Z',
          },
        ],
      });
      const error = { ...failure('Fuente no disponible'), bedId: '*' };
      const issue = buildRayenSyncCoverage(1, [error], '2026-11-01T18:50:00.000Z', record)
        .issues?.[0];
      expect(issue?.diagnostic?.patientName).toBeUndefined();
    });
  });
});

describe('rayenSyncPersistenceQueue', () => {
  const deferred = <T>() => {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    return { promise, resolve, reject };
  };

  it('serializes structural and audit persistence in submission order', async () => {
    const queue = createRayenSyncPersistenceQueue();
    const first = deferred<string>();
    const secondOperation = vi.fn(async () => 'audit-complete');

    const structural = queue.run(() => first.promise);
    const audit = queue.run(secondOperation);

    await Promise.resolve();
    expect(secondOperation).not.toHaveBeenCalled();

    first.resolve('structure-complete');
    await expect(structural).resolves.toBe('structure-complete');
    await expect(audit).resolves.toBe('audit-complete');
    expect(secondOperation).toHaveBeenCalledOnce();
  });

  it('continues with the next persistence operation after a rejected write', async () => {
    const queue = createRayenSyncPersistenceQueue();
    const failed = queue.run(async () => {
      throw new Error('conflict');
    });
    const next = queue.run(async () => 'recovered');

    await expect(failed).rejects.toThrow('conflict');
    await expect(next).resolves.toBe('recovered');
  });
});

describe('rayenSyncRunLifecycle', () => {
  const run = (id: string): RayenSyncRun => ({
    id,
    sourceDate: '2026-07-14',
    startedAt: '2026-08-02T10:00:00.000Z',
    by: 'Operador HHR',
  });

  it('supersedes only a run that has not reached the applied stage', () => {
    const lifecycle = createRayenSyncRunLifecycle();

    expect(lifecycle.start(run('run-1'))).toEqual({});
    expect(lifecycle.start(run('run-2'))).toEqual({ superseded: run('run-1') });
    expect(lifecycle.getRun('run-1')).toBeUndefined();
    expect(lifecycle.getActiveRun()?.id).toBe('run-2');
  });

  it('detaches an applied run from the preview but leaves it completable', () => {
    const lifecycle = createRayenSyncRunLifecycle();
    lifecycle.start(run('applied-run'));
    lifecycle.markApplied('applied-run');

    expect(lifecycle.cancelActive()).toEqual({
      run: run('applied-run'),
      disposition: 'detached',
    });
    const claim = lifecycle.claimTerminal('applied-run');
    expect(claim?.run?.id).toBe('applied-run');
    if (!claim) throw new Error('Expected a terminal claim.');
    lifecycle.commitTerminal(claim);
    expect(lifecycle.claimTerminal('applied-run')).toBeNull();
  });

  it('allows a failed terminal write to release and retry the same run', () => {
    const lifecycle = createRayenSyncRunLifecycle();
    lifecycle.start(run('retry-run'));
    lifecycle.markApplied('retry-run');

    const first = lifecycle.claimTerminal('retry-run');
    expect(first).not.toBeNull();
    expect(lifecycle.claimTerminal('retry-run')).toBeNull();
    if (!first) throw new Error('Expected a terminal claim.');
    lifecycle.releaseTerminal(first);

    const retry = lifecycle.claimTerminal('retry-run');
    expect(retry?.run?.id).toBe('retry-run');
  });
});

describe('rayenSyncSessionReport', () => {
  const run = (id: string, overrides: Partial<RayenSyncEvent> = {}): RayenSyncEvent => ({
    id,
    by: 'PRIVATE-PROFESSIONAL',
    sourceDate: '2026-09-30',
    status: 'complete',
    startedAt: '2026-09-30T12:00:00Z',
    completedAt: '2026-09-30T12:00:10Z',
    source: { extensionVersion: '0.48.42' } as RayenSyncEvent['source'],
    performance: {
      stagesMs: { dualCapture: 2000, reviewWait: 6000, persistence: 12000 },
      counters: { requests: 4, cacheHits: 2, patches: 1, retries: 0, timeouts: 0 },
    },
    ...overrides,
  });

  describe('aggregate synchronization session report', () => {
    it.each([
      {},
      { coverage: {} },
      { coverage: { incremental: {} } },
      { coverage: { incremental: { batch: {} } } },
      { coverage: { incremental: { batch: { mode: 'unsupported' } } } },
    ])('retains unknown cohorts when optional source fields are absent: %j', overrides => {
      const event = run('missing', { source: undefined });
      Object.assign(event, overrides);
      expect(buildRayenSyncSessionReport([event]).groups[0].cohort).toEqual({
        extensionVersion: 'unknown',
        status: 'complete',
        batchMode: 'unknown',
        activity: 'unknown',
        target: 'unknown',
        clinicalRetry: 'unknown',
      });
      event.performance = undefined;
      expect(buildRayenSyncSessionReport([event])).toMatchObject({ omitted: 1, groups: [] });
    });

    it.each([
      ['current', 0, 'no'],
      ['historical', 2, 'yes'],
      ['unsupported', -1, 'unknown'],
      [undefined, NaN, 'unknown'],
      [undefined, undefined, 'unknown'],
    ])('classifies target %s and retries %s', (target, clinicalRetries, expectedRetry) => {
      const event = run('coordination');
      Object.assign(event.performance ?? {}, { coordination: { target, clinicalRetries } });
      expect(buildRayenSyncSessionReport([event]).groups[0].cohort).toMatchObject({
        target: target === 'current' || target === 'historical' ? target : 'unknown',
        clinicalRetry: expectedRetry,
      });
    });

    it('exports only numeric allowlisted evidence, without clinical identifiers or arbitrary strings', () => {
      const event = run('PRIVATE-RUN');
      event.source!.extensionVersion = 'PRIVATE-SECRET';
      event.coverage = {
        total: 1,
        completed: 0,
        errors: 1,
        sourceErrors: 1,
        completedAt: 'PRIVATE-TIME',
        issues: [{ bedId: 'PRIVATE-BED', source: 'vitals', reason: 'PRIVATE-DIAGNOSIS' }],
      } as unknown as RayenSyncEvent['coverage'];
      event.structuralReview = {
        isolatedConflicts: 1,
        historicalCorrectionsPending: false,
        historicalCorrectionsRequireFreshCapture: false,
        issues: [
          {
            bedId: null,
            reason: 'previous-census-continuity',
            caseContext: {
              patientName: 'PRIVATE-PATIENT',
              bedId: 'PRIVATE-BED',
              censusDate: '2026-09-29',
            },
          },
        ],
      };
      Object.assign(event.performance!, { extra: 'PRIVATE-TOKEN' });
      Object.assign(event.performance!.stagesMs, { extra: 'PRIVATE-HISTORY' });
      const json = JSON.stringify(buildRayenSyncSessionReport([event]));
      expect(json).not.toContain('PRIVATE');
      expect(json).not.toContain('2026-09-30');
      expect(json).toContain('unknown');
      expect(json).toContain('dualCaptureMs');
    });

    it('deduplicates runs and excludes unfinished or invalid wall durations without treating missing data as zero', () => {
      const report = buildRayenSyncSessionReport([
        run('one'),
        run('one'),
        run('unfinished', { completedAt: undefined }),
        run('invalid', { completedAt: 'invalid' }),
        run('backwards', { completedAt: '2026-09-29T12:00:00Z' }),
      ]);
      expect(report.duplicates).toBe(1);
      expect(report.omitted).toBe(3);
      expect(report.groups[0].runs).toBe(1);
      expect(report.groups[0].measurements.clinicalReadsMs).toBeUndefined();
      expect(report.groups[0].measurements.wallWithoutReviewMs?.median).toBe(4000);
      expect(report.groups[0].measurements.persistenceMs?.median).toBe(12000);
    });

    it('selects usable final duplicates independently of input order', () => {
      const unfinished = run('same', { completedAt: undefined, performance: undefined });
      const older = run('same', { completedAt: '2026-09-30T12:00:05Z', status: 'partial' });
      const finished = run('same');
      const forward = buildRayenSyncSessionReport([unfinished, older, finished]);
      expect(forward).toEqual(buildRayenSyncSessionReport([finished, older, unfinished]));
      const retryOne = run('retry');
      const retryTwo = run('retry');
      retryOne.performance!.coordination = {
        structuralReplans: 0,
        confirmedEpisodes: 0,
        omittedEpisodes: 0,
        clinicalRetries: 1,
      };
      retryTwo.performance!.coordination = {
        ...retryOne.performance!.coordination,
        clinicalRetries: 2,
      };
      expect(buildRayenSyncSessionReport([retryOne, retryTwo])).toEqual(
        buildRayenSyncSessionReport([retryTwo, retryOne])
      );
      expect(forward.omitted).toBe(0);
      expect(forward.duplicates).toBe(2);
      expect(forward.groups[0].cohort.status).toBe('complete');
      expect(forward.groups[0].measurements.wallMs?.median).toBe(10000);
      const differentMetrics = run('same');
      differentMetrics.performance!.counters.requests = 8;
      expect(buildRayenSyncSessionReport([finished, differentMetrics])).toEqual(
        buildRayenSyncSessionReport([differentMetrics, finished])
      );
    });

    it('keeps versions, outcomes, batch modes and changed/unchanged activity in separate cohorts', () => {
      const base = run('one');
      const coverage = (mode: 'enforced' | 'shadow', newFacts: number) =>
        ({
          incremental: { newFacts, corrections: 0, batch: { mode } },
        }) as RayenSyncEvent['coverage'];
      const report = buildRayenSyncSessionReport([
        base,
        run('two', { status: 'failed' }),
        run('three', { source: { extensionVersion: '0.48.41' } as RayenSyncEvent['source'] }),
        run('four', { coverage: coverage('enforced', 0) }),
        run('five', { coverage: coverage('enforced', 2) }),
        run('six', { coverage: coverage('shadow', 0) }),
      ]);
      expect(report.groups).toHaveLength(6);
    });

    it('omits non-numeric metrics and does not subtract an invalid review span', () => {
      const event = run('one');
      Object.assign(event.performance!.stagesMs, {
        clinicalReads: NaN,
        preflight: -1,
        reviewWait: 11000,
        dualCapture: '2000',
      });
      const metrics = buildRayenSyncSessionReport([event]).groups[0].measurements;
      expect(metrics.wallWithoutReviewMs).toBeUndefined();
      expect(metrics.preflightMs).toBeUndefined();
      expect(metrics.dualCaptureMs).toBeUndefined();
      expect(metrics.clinicalReadsMs).toBeUndefined();
    });

    it('reports measured sample counts and withholds p95 below twenty observations', () => {
      expect(summarizeSyncMeasurements([2, 6])).toEqual({
        samples: 2,
        median: 4,
        max: 6,
        p95: null,
      });
      expect(summarizeSyncMeasurements(Array.from({ length: 20 }, (_, i) => i + 1))).toEqual({
        samples: 20,
        median: 10.5,
        max: 20,
        p95: 19,
      });
      expect(summarizeSyncMeasurements([NaN, -1])).toBeNull();
      expect(summarizeSyncMeasurements([Number.MAX_VALUE, Number.MAX_VALUE])?.median).toBe(
        Number.MAX_VALUE
      );
    });
  });
});

describe('rayenSyncTemporalContext', () => {
  const recordFor = (date: string, lastUpdated: string): DailyRecord =>
    ({
      date,
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated,
    }) as DailyRecord;

  describe('prepareRayenSyncTemporalContext', () => {
    it('freezes the current clinical day against the freshest persisted version before requesting Rayen', async () => {
      const displayed = recordFor('2026-08-08', '2026-08-08T10:00:00.000Z');
      const fresh = recordFor('2026-08-08', '2026-08-08T12:00:00.000Z');
      const loadFreshRecord = vi.fn().mockResolvedValue(fresh);

      const context = await prepareRayenSyncTemporalContext({
        displayedRecord: displayed,
        runId: 'run-current',
        loadFreshRecord,
        now: () => new Date('2026-08-08T18:00:00.000Z'),
      });

      expect(loadFreshRecord).toHaveBeenCalledOnce();
      expect(loadFreshRecord).toHaveBeenCalledWith('2026-08-08');
      expect(context).toMatchObject({
        runId: 'run-current',
        selectedDate: '2026-08-08',
        record: fresh,
        target: { kind: 'current', clinicalDay: '2026-08-08', lookbackDays: 0 },
        range: { dateStart: '2026-08-08', dateEnd: '2026-08-09' },
        preparedAt: '2026-08-08T18:00:00.000Z',
      });
    });

    it('creates an immutable execution context for the current clinical day', async () => {
      const fresh = recordFor('2026-08-08', 'revision-7');
      const prepared = await prepareRayenSyncTemporalContext({
        displayedRecord: fresh,
        runId: 'run-0',
        loadFreshRecord: vi.fn().mockResolvedValue(fresh),
        now: () => new Date('2026-08-08T18:00:00.000Z'),
      });
      const policy = { mode: 'preview', clinicalBatchMode: 'enforced', revision: 12 } as const;

      const context = createRayenSyncExecutionContext(prepared, 'request-0', policy);

      expect(context).toMatchObject({
        runId: 'run-0',
        requestId: 'request-0',
        selectedDate: '2026-08-08',
        clinicalDay: '2026-08-08',
        timeZone: 'Pacific/Easter',
        target: 'current',
        lookbackDays: 0,
        baseRevision: 'revision-7',
        policyRevision: 12,
      });
      expect(context.policy).toEqual(policy);
      expect(Object.isFrozen(context.policy)).toBe(true);
      expect(Object.isFrozen(context.queryRange)).toBe(true);
    });

    it.each([
      '2026-08-07',
      '2026-08-06',
      '2026-08-05',
      '2026-08-04',
      '2026-08-03',
      '2026-08-02',
      '2026-08-01',
    ] as const)('rejects historical census %s before reading the sources', async selectedDate => {
      const loadFreshRecord = vi.fn();
      await expect(
        prepareRayenSyncTemporalContext({
          displayedRecord: recordFor(selectedDate, 'revision-7'),
          runId: `run-${selectedDate}`,
          loadFreshRecord,
          now: () => new Date('2026-08-08T18:00:00.000Z'),
        })
      ).rejects.toThrow(HISTORICAL_SYNC_UNSUPPORTED_MESSAGE);
      expect(loadFreshRecord).not.toHaveBeenCalled();
    });

    it('rejects a loader result from a different census day', async () => {
      await expect(
        prepareRayenSyncTemporalContext({
          displayedRecord: recordFor('2026-08-08', '2026-08-08T10:00:00.000Z'),
          runId: 'run-wrong-day',
          loadFreshRecord: vi
            .fn()
            .mockResolvedValue(recordFor('2026-08-07', '2026-08-08T12:00:00.000Z')),
          now: () => new Date('2026-08-08T18:00:00.000Z'),
        })
      ).rejects.toThrow('día de censo seleccionado');
    });

    it('rejects a future census before reading the sources', async () => {
      await expect(
        prepareRayenSyncTemporalContext({
          displayedRecord: recordFor('2026-08-09', '2026-08-08T10:00:00.000Z'),
          runId: 'run-future',
          loadFreshRecord: vi
            .fn()
            .mockResolvedValue(recordFor('2026-08-09', '2026-08-08T12:00:00.000Z')),
          now: () => new Date('2026-08-08T18:00:00.000Z'),
        })
      ).rejects.toThrow('Selecciona una fecha de censo válida para el día actual.');
    });

    it('keeps a prepared context valid while the same clinical shift remains active', async () => {
      const context = await prepareRayenSyncTemporalContext({
        displayedRecord: recordFor('2026-08-08', '2026-08-08T10:00:00.000Z'),
        runId: 'run-same-shift',
        loadFreshRecord: vi
          .fn()
          .mockResolvedValue(recordFor('2026-08-08', '2026-08-08T12:00:00.000Z')),
        now: () => new Date('2026-08-08T18:00:00.000Z'),
      });

      expect(
        validatePreparedRayenSyncContextAtCompletion(context, new Date('2026-08-08T18:05:00.000Z'))
      ).toMatchObject({ valid: true });
    });

    it('rejects a capture that crosses the nursing handoff into another clinical day', async () => {
      const context = await prepareRayenSyncTemporalContext({
        displayedRecord: recordFor('2026-08-08', '2026-08-08T10:00:00.000Z'),
        runId: 'run-crossed-handoff',
        loadFreshRecord: vi
          .fn()
          .mockResolvedValue(recordFor('2026-08-08', '2026-08-08T12:00:00.000Z')),
        now: () => new Date('2026-08-08T18:00:00.000Z'),
      });

      expect(
        validatePreparedRayenSyncContextAtCompletion(context, new Date('2026-08-09T20:00:00.000Z'))
      ).toMatchObject({ valid: false, reason: 'clinical_day_changed' });
    });

    it('rejects a manually copied calendar-day capture when it crosses the morning handoff', async () => {
      const record = recordFor('2026-09-15', '2026-09-15T10:50:00.000Z');
      const context = await prepareRayenSyncTemporalContext({
        displayedRecord: record,
        runId: 'run-copied-day-crossed-handoff',
        loadFreshRecord: vi.fn().mockResolvedValue(record),
        now: () => new Date('2026-09-15T12:59:00.000Z'),
      });

      expect(context.target).toMatchObject({
        kind: 'current',
        calendarDay: '2026-09-15',
        clinicalDay: '2026-09-14',
        lookbackDays: 0,
      });
      expect(
        validatePreparedRayenSyncContextAtCompletion(context, new Date('2026-09-15T13:01:00.000Z'))
      ).toMatchObject({ valid: false, reason: 'clinical_day_changed' });
    });
  });

  describe('prepareRayenSyncTemporalContext · techo de lectura', () => {
    it('falla con mensaje claro si la lectura fresca nunca resuelve', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-08-08T18:00:00.000Z'));
      try {
        const pending = prepareRayenSyncTemporalContext({
          displayedRecord: recordFor('2026-08-08', '2026-08-08T10:00:00.000Z'),
          runId: 'run-timeout',
          loadFreshRecord: () => new Promise<never>(() => {}),
          loadTimeoutMs: 5_000,
        });
        const expectation = expect(pending).rejects.toThrow(
          'La versión vigente del censo todavía no se leyó'
        );
        await vi.advanceTimersByTimeAsync(5_001);
        await expectation;
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
