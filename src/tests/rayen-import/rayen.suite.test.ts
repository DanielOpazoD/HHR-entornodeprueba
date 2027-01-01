import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type {
  RayenCaptureTimings,
  RayenCensusSnapshot,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import {
  enqueueLatestRayenClinicalFill,
  resetRayenClinicalFillQueueForTests,
} from '@/features/rayen-import/workflow/rayenClinicalFillQueue';
import { buildAppliedRayenSyncEvent } from '@/features/rayen-import/workflow/rayenSyncHistory';
import type { RayenSyncRun } from '@/features/rayen-import/workflow/rayenSyncHistory';
import { buildRayenCapturePerformance } from '@/features/rayen-import/domain/rayenSyncSourceQuality';
import { resolveConfirmedRayenCensusHandoff } from '@/features/rayen-import/workflow/rayenCensusPersistenceGuard';
import { classifyRayenApplyFailureReason } from '@/features/rayen-import/observability/rayenSyncDiagnostics';
import { RayenSyncEventSchema } from '@/schemas/zod/dailyRecord';
import { parseDailyRecordWithDefaultsReport } from '@/schemas/zodSafeParsers';
import { safeParseDailyRecord } from '@/schemas/zodSchemas';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import { logger } from '@/services/utils/loggerService';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('rayenBootstrapReviewRequirement', () => {
  /**
   * Contrato del requisito de revisión propio del intento.
   *
   * El riesgo que cubre este archivo ya ocurrió antes con `failureReason`: un campo que existía
   * para TypeScript pero no para Zod hacía fallar el parse del evento y la ruta de reparación
   * descartaba el historial completo. Un requisito de revisión que se pierda al persistir deja la
   * auditoría afirmando «política automática» sobre una corrida que sí pasó por revisión humana.
   */

  const diff = {
    admissions: [{ bedId: 'R1' }],
    updates: [],
    moves: [],
    discharges: [],
    conflicts: [],
    pendingAdministrativeDischarges: [],
    unchangedCount: 0,
    summary: {
      admissions: 1,
      updates: 0,
      moves: 0,
      discharges: 0,
      conflicts: 0,
      unchanged: 0,
      pendingAdministrativeDischarges: 0,
    },
  } as unknown as CensusImportDiff;

  const bootstrapRun: RayenSyncRun = {
    id: 'run-bootstrap',
    sourceDate: '2026-09-09',
    startedAt: '2026-09-09T10:00:00.000Z',
    by: 'Operador HHR',
    policy: { mode: 'auto', clinicalBatchMode: 'enforced', revision: 3 },
    reviewRequirement: 'day_bootstrap',
  };

  describe('requisito de revisión por inicio del día · dominio ↔ esquema', () => {
    it('conserva el requisito junto a la política realmente vigente', () => {
      const event = buildAppliedRayenSyncEvent(bootstrapRun, diff, '2026-09-09T10:01:00.000Z');

      expect(event.reviewRequirement).toBe('day_bootstrap');
      // La política global no se falsea: siguió siendo automática durante la corrida.
      expect(event.policy?.mode).toBe('auto');
    });

    it('no inventa un requisito cuando la política global gobernó sola', () => {
      const { reviewRequirement, ...normalRun } = bootstrapRun;
      void reviewRequirement;

      const event = buildAppliedRayenSyncEvent(normalRun, diff, '2026-09-09T10:01:00.000Z');

      expect(event.reviewRequirement).toBeUndefined();
    });

    it('el esquema conserva el modo auto histórico junto al requisito', () => {
      const parsed = RayenSyncEventSchema.safeParse({
        id: 'run-bootstrap',
        sourceDate: '2026-09-09',
        startedAt: '2026-09-09T10:00:00.000Z',
        completedAt: '2026-09-09T10:01:00.000Z',
        by: 'Operador HHR',
        status: 'applied',
        policy: { mode: 'auto', clinicalBatchMode: 'enforced', revision: 3 },
        reviewRequirement: 'day_bootstrap',
      });

      expect(parsed.success).toBe(true);
      expect(parsed.success && parsed.data.reviewRequirement).toBe('day_bootstrap');
      expect(parsed.success && parsed.data.policy?.mode).toBe('auto');
    });

    it('un requisito desconocido no descarta el evento ni el historial', () => {
      const parsed = safeParseDailyRecord({
        date: '2026-09-09',
        beds: {},
        rayenSyncHistory: [
          {
            id: 'run-future',
            sourceDate: '2026-09-09',
            startedAt: '2026-09-09T10:00:00.000Z',
            completedAt: '2026-09-09T10:01:00.000Z',
            by: 'Operador HHR',
            status: 'applied',
            reviewRequirement: 'requisito_de_una_version_mas_nueva',
          },
        ],
      });

      expect(parsed).not.toBeNull();
      expect(parsed?.rayenSyncHistory).toHaveLength(1);
      expect(parsed?.rayenSyncHistory?.[0]?.reviewRequirement).toBeUndefined();
      expect(parsed?.rayenSyncHistory?.[0]?.status).toBe('applied');
    });

    it('conserva el historial con conflictos estructurales sin cama tras normalizar nulos', () => {
      const { record, report } = parseDailyRecordWithDefaultsReport(
        {
          date: '2026-09-19',
          beds: {},
          rayenSyncHistory: [
            {
              id: 'run-historical',
              sourceDate: '2026-09-19',
              startedAt: '2026-09-23T15:37:00.000Z',
              completedAt: '2026-09-23T15:39:00.000Z',
              by: 'Operador HHR',
              status: 'partial',
              reviewRequirement: 'day_bootstrap',
              structuralReview: {
                structureConfirmed: true,
                historicalCorrectionsPending: false,
                historicalCorrectionsRequireFreshCapture: false,
                isolatedConflicts: 1,
                issues: [{ bedId: null, reason: 'unverified-report-row' }],
              },
            },
          ],
        },
        '2026-09-19'
      );

      expect(report.droppedRayenSyncEvents).toBe(0);
      expect(record.rayenSyncHistory).toHaveLength(1);
      expect(record.rayenSyncHistory?.[0]?.structuralReview?.issues).toEqual([
        { bedId: null, reason: 'unverified-report-row' },
      ]);
    });
  });
});

describe('rayenCapturePerformance', () => {
  const snapshot: RayenCensusSnapshot = {
    facilityId: 1,
    capturedAt: '2026-09-28T18:00:00Z',
    encounters: [],
  };
  describe('source capture performance projection', () => {
    it('retains existing behavior when an older extension has no source timings', () => {
      expect(buildRayenCapturePerformance(snapshot, snapshot, 500).stagesMs).toEqual({
        dualCapture: 500,
      });
    });
    it('records only bounded capture retry counts without changing older-extension telemetry', () => {
      for (const count of [1, 2])
        expect(
          buildRayenCapturePerformance(snapshot, snapshot, 500, undefined, count).counters
        ).toEqual({ retries: count });
      for (const count of [undefined, 0, -1, 3, NaN])
        expect(
          buildRayenCapturePerformance(snapshot, snapshot, 500, undefined, count).counters
        ).toBeUndefined();
    });
    it('copies only known safe durations into persisted telemetry', () => {
      const timings = {
        captureHealthBefore: 0,
        captureFichaMedico: 120,
        fichaContext: 4,
        fichaListsAndCatalog: 10,
        fichaPatientReads: 72,
        fichaDiagnosisCoding: 3,
        captureGestionCamas: 450,
        captureHealthAfter: 20,
        patientName: 'synthetic-do-not-store',
      };
      expect(buildRayenCapturePerformance(snapshot, snapshot, 500, timings).stagesMs).toEqual({
        dualCapture: 500,
        captureHealthBefore: 0,
        captureFichaMedico: 120,
        fichaContext: 4,
        fichaListsAndCatalog: 10,
        fichaPatientReads: 72,
        fichaDiagnosisCoding: 3,
        captureGestionCamas: 450,
        captureHealthAfter: 20,
      });
    });
    it.each([-1, Infinity, NaN, 1.5, '120', null, Number.MAX_SAFE_INTEGER + 1])(
      'ignores invalid diagnostic duration %s',
      value => {
        const timings = { captureFichaMedico: value } as unknown as RayenCaptureTimings;
        expect(buildRayenCapturePerformance(snapshot, snapshot, 500, timings).stagesMs).toEqual({
          dualCapture: 500,
        });
      }
    );
  });
});

describe('rayenCensusPersistenceGuard.concurrency', () => {
  /**
   * Sello de la corrida tras un guardado ACEPTADO (visto en vivo el 02-09 con dos
   * pestañas de HHR sobre el mismo censo): otra corrida más reciente gana y esta
   * cede; un sello ausente o de una corrida más antigua es un conflicto de
   * concurrencia que el lazo de replan reintenta.
   */

  const buildResult = (overrides: Partial<DailyRecordWriteResult> = {}): DailyRecordWriteResult =>
    ({
      date: '2026-07-28',
      savedHere: true,
      state: 'confirmed',
      localCopy: 'current',
      ...overrides,
    }) as DailyRecordWriteResult;

  const buildRecord = (runId = 'run-1', overrides: Partial<DailyRecord> = {}): DailyRecord =>
    ({
      date: '2026-07-28',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '2026-07-28T10:00:00.000Z',
      activeExtraBeds: [],
      rayenSync: {
        at: '2026-07-28T10:00:00.000Z',
        by: 'Operador HHR',
        runId,
        status: 'applied',
      },
      rayenSyncHistory: [
        {
          id: runId,
          sourceDate: '2026-07-28',
          startedAt: '2026-07-28T09:59:00.000Z',
          completedAt: '2026-07-28T10:00:00.000Z',
          by: 'Operador HHR',
          status: 'applied',
          policy: { mode: 'preview', revision: 1, clinicalBatchMode: 'enforced' },
        },
      ],
      ...overrides,
    }) as DailyRecord;

  describe('rayenCensusPersistenceGuard · sello de la corrida tras un guardado aceptado', () => {
    it('rejects a clean write that confirms another day as a programming-level error (no retry)', () => {
      let thrown: unknown;
      try {
        resolveConfirmedRayenCensusHandoff(
          { record: buildRecord('run-1', { date: '2026-07-29' }), result: buildResult() },
          { date: '2026-07-28', runId: 'run-1' }
        );
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toMatchObject({ name: 'Error' });
      expect(String((thrown as Error).message)).toMatch(
        /no confirmó la versión de esta sincronización/i
      );
    });

    it('otra corrida MÁS RECIENTE ya selló el censo: esta cede sin reintento (no la pisa) y se archiva como conflicto', () => {
      // Reintentar re-sellaría el puntero rayenSync con esta corrida y dejaría
      // superada la fase clínica de la otra pestaña, que fue la que ganó.
      const record = buildRecord('run-2'); // run-2 aplicada a las 09:59
      let thrown: unknown;
      try {
        resolveConfirmedRayenCensusHandoff(
          { record, result: buildResult() },
          { date: '2026-07-28', runId: 'run-1', startedAt: '2026-07-28T09:50:00.000Z' }
        );
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toMatchObject({ name: 'RayenRunSupersededError' });
      expect(String((thrown as Error).message)).toMatch(/más reciente ya confirmó este censo/i);
      expect(classifyRayenApplyFailureReason(thrown)).toBe('apply_conflict');

      // Sin conocer el inicio de esta corrida, no se pisa a la otra: cede.
      let unknownStart: unknown;
      try {
        resolveConfirmedRayenCensusHandoff(
          { record, result: buildResult() },
          { date: '2026-07-28', runId: 'run-1' }
        );
      } catch (error) {
        unknownStart = error;
      }
      expect(unknownStart).toMatchObject({ name: 'RayenRunSupersededError' });
    });

    it.each([
      [
        'a stale stamp from an OLDER run',
        buildRecord('run-2'),
        '2026-07-28T10:30:00.000Z', // esta corrida es posterior a run-2 (09:59)
      ],
      [
        'a run without an applied event',
        buildRecord('run-1', {
          rayenSyncHistory: [
            {
              id: 'run-1',
              sourceDate: '2026-07-28',
              startedAt: '2026-07-28T09:59:00.000Z',
              by: 'Operador HHR',
              status: 'partial',
              policy: { mode: 'preview', revision: 1, clinicalBatchMode: 'enforced' },
            },
          ],
        }),
        '2026-07-28T09:59:00.000Z',
      ],
    ])(
      'un guardado aceptado cuyo sello no quedó en el servidor (%s) es un conflicto de concurrencia reintentable',
      (_label, record, startedAt) => {
        // Visto en vivo (02-09): dos pestañas de HHR sobre el mismo censo; otra
        // escritura pisó el sello y la corrida moría como apply_failed sin reintento.
        let thrown: unknown;
        try {
          resolveConfirmedRayenCensusHandoff(
            { record, result: buildResult() },
            { date: '2026-07-28', runId: 'run-1', startedAt }
          );
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toMatchObject({ name: 'ConcurrencyError' });
        expect(String((thrown as Error).message)).toMatch(/otra escritura cambió el censo/i);
        expect(classifyRayenApplyFailureReason(thrown)).toBe('apply_conflict');
      }
    );
  });
});

describe('rayenClinicalFillQueue', () => {
  afterEach(() => {
    resetRayenClinicalFillQueueForTests();
    vi.restoreAllMocks();
    logger.clearEntries();
  });

  describe('rayen clinical fill queue', () => {
    const complete = { status: 'complete' } as const;

    it('coalesces duplicate requests for the same applied run', async () => {
      let release!: () => void;
      const task = vi.fn(
        () => new Promise<typeof complete>(resolve => (release = () => resolve(complete)))
      );

      const first = enqueueLatestRayenClinicalFill('2026-07-27', '2026-07-27|run-1', task);
      const duplicate = enqueueLatestRayenClinicalFill('2026-07-27', '2026-07-27|run-1', task);
      expect(task).toHaveBeenCalledTimes(1);
      release();

      await expect(Promise.all([first, duplicate])).resolves.toEqual([
        { outcome: 'drained', result: complete },
        { outcome: 'drained', result: complete },
      ]);
    });

    it('keeps only the latest pending run while the active run finishes', async () => {
      let release!: () => void;
      const order: string[] = [];
      const active = enqueueLatestRayenClinicalFill('2026-07-27', 'run-1', async () => {
        order.push('run-1');
        await new Promise<void>(resolve => (release = resolve));
        return complete;
      });
      const superseded = enqueueLatestRayenClinicalFill('2026-07-27', 'run-2', async () => {
        order.push('run-2');
        return complete;
      });
      const latest = enqueueLatestRayenClinicalFill('2026-07-27', 'run-3', async () => {
        order.push('run-3');
        return complete;
      });

      await expect(superseded).resolves.toEqual({ outcome: 'superseded' });
      release();
      await expect(Promise.all([active, latest])).resolves.toEqual([
        { outcome: 'completed', result: complete },
        { outcome: 'drained', result: complete },
      ]);
      expect(order).toEqual(['run-1', 'run-3']);
    });

    it('tells a task whether it started immediately or after waiting in the queue', async () => {
      let release!: () => void;
      const immediateTask = vi.fn(
        () => new Promise<typeof complete>(resolve => (release = () => resolve(complete)))
      );
      const queuedTask = vi.fn().mockResolvedValue(complete);

      const immediate = enqueueLatestRayenClinicalFill('2026-07-27', 'run-1', immediateTask);
      const queued = enqueueLatestRayenClinicalFill('2026-07-27', 'run-2', queuedTask);

      expect(immediateTask).toHaveBeenCalledWith({ startedAfterQueue: false });
      expect(queuedTask).not.toHaveBeenCalled();

      release();
      await expect(Promise.all([immediate, queued])).resolves.toEqual([
        { outcome: 'completed', result: complete },
        { outcome: 'drained', result: complete },
      ]);
      expect(queuedTask).toHaveBeenCalledWith({ startedAfterQueue: true });
    });

    it('records synchronous task failures without leaking details or blocking the pending run', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      const failed = enqueueLatestRayenClinicalFill('2026-07-27', 'run-1', () => {
        throw new Error('sensitive provider detail');
      });
      const nextTask = vi.fn().mockResolvedValue(complete);
      const next = enqueueLatestRayenClinicalFill('2026-07-27', 'run-2', nextTask);

      await expect(Promise.all([failed, next])).resolves.toEqual([
        { outcome: 'completed' },
        { outcome: 'drained', result: complete },
      ]);

      expect(nextTask).toHaveBeenCalledTimes(1);
      expect(logger.getEntries()).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          message: 'clinical_fill_queue_task_failed',
          context: 'RayenSync',
          data: { date: '2026-07-27', errorKind: 'unexpected' },
        })
      );
      expect(JSON.stringify(logger.getEntries())).not.toContain('sensitive provider detail');
    });

    it('starts the pending run after the active asynchronous task rejects', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      let rejectActive!: (error: Error) => void;
      const failed = enqueueLatestRayenClinicalFill(
        '2026-07-27',
        'run-1',
        () =>
          new Promise<typeof complete>((_resolve, reject) => {
            rejectActive = reject;
          })
      );
      const nextTask = vi.fn().mockResolvedValue(complete);
      const next = enqueueLatestRayenClinicalFill('2026-07-27', 'run-2', nextTask);

      expect(nextTask).not.toHaveBeenCalled();
      rejectActive(new Error('another sensitive provider detail'));

      await expect(Promise.all([failed, next])).resolves.toEqual([
        { outcome: 'completed' },
        { outcome: 'drained', result: complete },
      ]);
      expect(nextTask).toHaveBeenCalledTimes(1);
      expect(logger.getEntries()).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          message: 'clinical_fill_queue_task_failed',
          context: 'RayenSync',
          data: { date: '2026-07-27', errorKind: 'unexpected' },
        })
      );
      expect(JSON.stringify(logger.getEntries())).not.toContain(
        'another sensitive provider detail'
      );
    });

    it('preserves pending fills for different census dates', async () => {
      let release!: () => void;
      const order: string[] = [];
      const active = enqueueLatestRayenClinicalFill('2026-07-27', 'run-active', async () => {
        order.push('2026-07-27');
        await new Promise<void>(resolve => (release = resolve));
        return complete;
      });
      const nextDateTask = vi.fn(async () => {
        order.push('2026-07-28');
        return complete;
      });
      const laterDateTask = vi.fn(async () => {
        order.push('2026-07-29');
        return complete;
      });
      const nextDate = enqueueLatestRayenClinicalFill('2026-07-28', 'run-next', nextDateTask);
      const laterDate = enqueueLatestRayenClinicalFill('2026-07-29', 'run-later', laterDateTask);

      expect(nextDateTask).not.toHaveBeenCalled();
      expect(laterDateTask).not.toHaveBeenCalled();

      release();

      await expect(Promise.all([active, nextDate, laterDate])).resolves.toEqual([
        { outcome: 'completed', result: complete },
        { outcome: 'completed', result: complete },
        { outcome: 'drained', result: complete },
      ]);
      expect(nextDateTask).toHaveBeenCalledTimes(1);
      expect(laterDateTask).toHaveBeenCalledTimes(1);
      expect(order).toEqual(['2026-07-27', '2026-07-28', '2026-07-29']);
    });

    it('does not coalesce an active key reused by a different census date', async () => {
      let release!: () => void;
      const order: string[] = [];
      const active = enqueueLatestRayenClinicalFill('2026-07-27', 'shared-key', async () => {
        order.push('2026-07-27');
        await new Promise<void>(resolve => (release = resolve));
        return complete;
      });
      const nextDate = enqueueLatestRayenClinicalFill('2026-07-28', 'shared-key', async () => {
        order.push('2026-07-28');
        return complete;
      });

      release();

      await expect(Promise.all([active, nextDate])).resolves.toEqual([
        { outcome: 'completed', result: complete },
        { outcome: 'drained', result: complete },
      ]);
      expect(order).toEqual(['2026-07-27', '2026-07-28']);
    });
  });
});
