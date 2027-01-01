import type { ClinicalFillError } from '@/features/rayen-import/contracts/clinicalFillContracts';
import { buildRayenSyncCoverage } from '@/features/rayen-import/workflow/rayenSyncHistory';
import type { RayenSyncRun } from '@/features/rayen-import/workflow/rayenSyncHistory';
import { createRayenSyncRunLifecycle } from '@/features/rayen-import/domain/rayenSyncRunLifecycle';
import {
  buildRayenSyncSessionReport,
  summarizeSyncMeasurements,
} from '@/features/rayen-import/domain/rayenSyncSessionReport';
import { createRayenSyncPersistenceQueue } from '@/features/rayen-import/workflow/rayenSyncPersistenceQueue';
import {
  createRayenSyncExecutionContext,
  prepareRayenSyncTemporalContext,
  validatePreparedRayenSyncContextAtCompletion,
} from '@/features/rayen-import/workflow/rayenSyncTemporalContext';
import { RayenSyncMetaSchema } from '@/schemas/zod/dailyRecord';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RayenSyncEvent } from '@/types/domain/rayenSync';
import { describe, expect, it, vi } from 'vitest';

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

  describe('rayenSyncPersistenceQueue', () => {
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
});

describe('rayenSyncRunLifecycle', () => {
  const run = (id: string): RayenSyncRun => ({
    id,
    sourceDate: '2026-07-14',
    startedAt: '2026-08-02T10:00:00.000Z',
    by: 'Operador HHR',
  });

  describe('rayenSyncRunLifecycle', () => {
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
      // Persistence is cumulative; it is retained even when it exceeds wall time.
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
    it('freezes D-1 against the freshest persisted version before requesting Rayen', async () => {
      const displayed = recordFor('2026-08-07', '2026-08-08T10:00:00.000Z');
      const fresh = recordFor('2026-08-07', '2026-08-08T12:00:00.000Z');
      const loadFreshRecord = vi.fn().mockResolvedValue(fresh);

      const context = await prepareRayenSyncTemporalContext({
        displayedRecord: displayed,
        runId: 'run-d-1',
        loadFreshRecord,
        now: () => new Date('2026-08-08T18:00:00.000Z'),
      });

      expect(loadFreshRecord).toHaveBeenCalledOnce();
      expect(loadFreshRecord).toHaveBeenCalledWith('2026-08-07');
      expect(context).toMatchObject({
        runId: 'run-d-1',
        selectedDate: '2026-08-07',
        record: fresh,
        target: { kind: 'historical', clinicalDay: '2026-08-08', lookbackDays: 1 },
        range: { dateStart: '2026-08-07', dateEnd: '2026-08-09' },
        preparedAt: '2026-08-08T18:00:00.000Z',
      });
    });

    it.each([
      ['2026-08-08', 'current', 0],
      ['2026-08-07', 'historical', 1],
      ['2026-08-06', 'historical', 2],
      ['2026-08-05', 'historical', 3],
      ['2026-08-04', 'historical', 4],
      ['2026-08-03', 'historical', 5],
      ['2026-08-02', 'historical', 6],
      ['2026-08-01', 'historical', 7],
    ] as const)(
      'creates an immutable execution context for %s',
      async (selectedDate, target, lookbackDays) => {
        const fresh = recordFor(selectedDate, 'revision-7');
        const prepared = await prepareRayenSyncTemporalContext({
          displayedRecord: fresh,
          runId: `run-${lookbackDays}`,
          loadFreshRecord: vi.fn().mockResolvedValue(fresh),
          now: () => new Date('2026-08-08T18:00:00.000Z'),
        });
        const policy = { mode: 'preview', clinicalBatchMode: 'enforced', revision: 12 } as const;

        const context = createRayenSyncExecutionContext(
          prepared,
          `request-${lookbackDays}`,
          policy
        );

        expect(context).toMatchObject({
          runId: `run-${lookbackDays}`,
          requestId: `request-${lookbackDays}`,
          selectedDate,
          clinicalDay: '2026-08-08',
          timeZone: 'Pacific/Easter',
          target,
          lookbackDays,
          baseRevision: 'revision-7',
          policyRevision: 12,
        });
        expect(context.policy).toEqual(policy);
        expect(Object.isFrozen(context.policy)).toBe(true);
        expect(Object.isFrozen(context.queryRange)).toBe(true);
      }
    );

    it('rejects a loader result from a different census day', async () => {
      await expect(
        prepareRayenSyncTemporalContext({
          displayedRecord: recordFor('2026-08-07', '2026-08-08T10:00:00.000Z'),
          runId: 'run-wrong-day',
          loadFreshRecord: vi
            .fn()
            .mockResolvedValue(recordFor('2026-08-08', '2026-08-08T12:00:00.000Z')),
          now: () => new Date('2026-08-08T18:00:00.000Z'),
        })
      ).rejects.toThrow('día de censo seleccionado');
    });

    it('rejects a future census before reading the sources', async () => {
      await expect(
        prepareRayenSyncTemporalContext({
          displayedRecord: recordFor('2026-08-09', '2026-08-08T10:00:00.000Z'),
          runId: 'run-too-old',
          loadFreshRecord: vi
            .fn()
            .mockResolvedValue(recordFor('2026-08-09', '2026-08-08T12:00:00.000Z')),
          now: () => new Date('2026-08-08T18:00:00.000Z'),
        })
      ).rejects.toThrow('Selecciona una fecha de censo válida, actual o pasada.');
    });

    it('keeps a prepared context valid while the same clinical shift remains active', async () => {
      const context = await prepareRayenSyncTemporalContext({
        displayedRecord: recordFor('2026-08-07', '2026-08-08T10:00:00.000Z'),
        runId: 'run-same-shift',
        loadFreshRecord: vi
          .fn()
          .mockResolvedValue(recordFor('2026-08-07', '2026-08-08T12:00:00.000Z')),
        now: () => new Date('2026-08-08T18:00:00.000Z'),
      });

      expect(
        validatePreparedRayenSyncContextAtCompletion(context, new Date('2026-08-08T18:05:00.000Z'))
      ).toMatchObject({ valid: true });
    });

    it('rejects a capture that crosses the nursing handoff into another clinical day', async () => {
      const context = await prepareRayenSyncTemporalContext({
        displayedRecord: recordFor('2026-08-07', '2026-08-08T10:00:00.000Z'),
        runId: 'run-crossed-handoff',
        loadFreshRecord: vi
          .fn()
          .mockResolvedValue(recordFor('2026-08-07', '2026-08-08T12:00:00.000Z')),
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
      try {
        const pending = prepareRayenSyncTemporalContext({
          displayedRecord: recordFor('2026-08-07', '2026-08-07T10:00:00.000Z'),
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
