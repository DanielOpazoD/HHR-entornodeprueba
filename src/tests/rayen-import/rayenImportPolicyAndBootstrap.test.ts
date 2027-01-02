import { ensureDailyRecordClinicalEpisodeIds } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import {
  RAYEN_EXTENSION_PASSIVE_HEALTH_TIMEOUT_MS,
  RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS,
} from '@/features/rayen-import/bridge/extensionHealthBridge';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type {
  RayenCaptureTimings,
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import {
  applyCensusImportDiff,
  buildDischarge,
} from '@/features/rayen-import/domain/applyCensusImportDiff';
import { shouldPreservePostImportFlow } from '@/features/rayen-import/domain/rayenPreviewClosePolicy';
import { buildRayenCapturePerformance } from '@/features/rayen-import/domain/rayenSyncSourceQuality';
import {
  RAYEN_EXTENSION_HEALTH_LEASE_MS,
  RAYEN_EXTENSION_HEALTH_RECOVERY_BASE_DELAY_MS,
  RAYEN_EXTENSION_HEALTH_RECOVERY_MAX_DELAY_MS,
} from '@/features/rayen-import/hooks/useRayenExtensionHealth';
import { planRayenCensusImport } from '@/features/rayen-import/importRayenCensusUseCase';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import { classifyRayenApplyFailureReason } from '@/features/rayen-import/observability/rayenSyncDiagnostics';
import {
  DEFAULT_RAYEN_IMPORT_MODE,
  DEFAULT_RAYEN_IMPORT_POLICY,
  normalizeRayenImportPolicy,
} from '@/features/rayen-import/settings/rayenImportSettings';
import { resolveConfirmedRayenCensusHandoff } from '@/features/rayen-import/workflow/rayenCensusPersistenceGuard';
import {
  enqueueLatestRayenClinicalFill,
  resetRayenClinicalFillQueueForTests,
} from '@/features/rayen-import/workflow/rayenClinicalFillQueue';
import { buildRayenStructuralPersistenceBase } from '@/features/rayen-import/workflow/rayenStructuralPersistenceBase';
import {
  buildAppliedRayenSyncEvent,
  type RayenSyncRun,
} from '@/features/rayen-import/workflow/rayenSyncHistory';
import { RayenSyncEventSchema } from '@/schemas/zod/dailyRecord';
import { parseDailyRecordWithDefaultsReport } from '@/schemas/zodSafeParsers';
import { safeParseDailyRecord } from '@/schemas/zodSchemas';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import type { findPatientErasures } from '@/services/repositories/dailyRecordErasureGuard';
import { logger } from '@/services/utils/loggerService';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { Timestamp } from 'firebase/firestore';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveExtensionPath } from './extensionSourcePath';

describe('rayenBootstrapReviewRequirement', () => {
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
      const record = buildRecord('run-2');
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
      ['a stale stamp from an OLDER run', buildRecord('run-2'), '2026-07-28T10:30:00.000Z'],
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
    expect(JSON.stringify(logger.getEntries())).not.toContain('another sensitive provider detail');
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

describe('rayenConnectionTimingContract', () => {
  const readExtensionSource = (file: string): string =>
    readFileSync(resolveExtensionPath(file), 'utf8');

  const readNumericConstant = (source: string, name: string): number => {
    const match = source.match(new RegExp(`${name}\\s*=\\s*([\\d_]+)`));
    expect(match, `No se encontró la constante ${name} en la extensión.`).toBeTruthy();
    return Number(String(match?.[1]).replace(/_/g, ''));
  };

  const backgroundSource = readExtensionSource('background.js');
  const heartbeatSource = readExtensionSource('salud/health-worker-runtime.js');

  const healthProbeTimeoutMs = readNumericConstant(backgroundSource, 'HEALTH_PROBE_TIMEOUT_MS');
  const configuredPeriodMatch = backgroundSource.match(/periodMinutes\s*:\s*([\d_]+)/);
  const heartbeatPeriodMinutes = configuredPeriodMatch
    ? Number(configuredPeriodMatch[1].replace(/_/g, ''))
    : readNumericConstant(heartbeatSource, 'periodMinutes');
  const heartbeatPeriodMs = heartbeatPeriodMinutes * 60_000;

  describe('contrato de tiempos de la conexión Eloísa', () => {
    it('reserva al diagnóstico pasivo al menos dos presupuestos de sondeo', () => {
      expect(RAYEN_EXTENSION_PASSIVE_HEALTH_TIMEOUT_MS).toBeGreaterThanOrEqual(
        healthProbeTimeoutMs * 2
      );
    });

    it('permite completar una renovación GC con cuatro etapas y margen del relé', () => {
      expect(RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS).toBeGreaterThan(healthProbeTimeoutMs * 4);
    });

    it('mantiene el diagnóstico pasivo por debajo del presupuesto de sincronización', () => {
      expect(RAYEN_EXTENSION_PASSIVE_HEALTH_TIMEOUT_MS).toBeLessThan(
        RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS
      );
    });

    it('concede al arriendo de confianza al menos dos latidos completos', () => {
      expect(heartbeatPeriodMs).toBeGreaterThan(0);
      expect(RAYEN_EXTENSION_HEALTH_LEASE_MS).toBeGreaterThan(heartbeatPeriodMs * 2);
    });

    it('reintenta varias veces antes de que venza la confianza en el último diagnóstico', () => {
      expect(RAYEN_EXTENSION_HEALTH_RECOVERY_BASE_DELAY_MS).toBeGreaterThan(0);
      expect(RAYEN_EXTENSION_HEALTH_RECOVERY_BASE_DELAY_MS).toBeLessThan(
        RAYEN_EXTENSION_HEALTH_RECOVERY_MAX_DELAY_MS
      );
      expect(RAYEN_EXTENSION_HEALTH_RECOVERY_MAX_DELAY_MS).toBeLessThan(
        RAYEN_EXTENSION_HEALTH_LEASE_MS
      );

      let elapsed = 0;
      let attempts = 0;
      while (elapsed < RAYEN_EXTENSION_HEALTH_LEASE_MS) {
        elapsed += Math.min(
          RAYEN_EXTENSION_HEALTH_RECOVERY_MAX_DELAY_MS,
          RAYEN_EXTENSION_HEALTH_RECOVERY_BASE_DELAY_MS * 2 ** attempts
        );
        attempts += 1;
      }
      expect(attempts).toBeGreaterThanOrEqual(3);
    });

    it('deja que el sondeo de una fuente quepa holgadamente en el mensaje a la pestaña', () => {
      const tabMessageTimeoutMs = readNumericConstant(backgroundSource, 'TAB_MESSAGE_TIMEOUT_MS');
      expect(healthProbeTimeoutMs).toBeLessThan(tabMessageTimeoutMs);
    });
  });
});

describe('rayenEpisodeReferenceCompatibility', () => {
  const require = createRequire(import.meta.url);
  const serverGuard: typeof findPatientErasures =
    require('../../../functions/lib/generated/sharedDailyRecordContracts.cjs').findPatientErasures;
  const downgradeGuard: (remote: DailyRecord, local: DailyRecord) => unknown[] =
    require('../../../functions/lib/generated/sharedDailyRecordContracts.cjs').findPersistedEpisodeDowngrades;
  const reference = new Date('2026-07-08T20:00:00Z');
  const context = {
    idFactory: () => 'synthetic-movement',
    now: reference,
    actor: 'Test sintético',
    syncRunId: 'synthetic-run',
  };
  const encounter = (extra: Partial<RayenEncounter> = {}): RayenEncounter => ({
    encounterId: 'EloisaEncounter',
    run: '111111111',
    firstGivenName: 'Persona',
    firstFamilyName: 'Sintetica',
    birthDate: '1980-01-01',
    administrativeSex: 'Mujer',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'H5',
    bed: 'C1',
    admissionDatetime: '2026-07-08T10:00:00-06:00',
    diagnosis: 'Control sintético',
    ...extra,
  });
  const record = (beds: DailyRecord['beds']): DailyRecord => ({
    date: '2026-07-08',
    lastUpdated: '2026-07-08T19:00:00Z',
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    activeExtraBeds: [],
  });
  const applySnapshot = (current: DailyRecord, encounters: RayenEncounter[]) => {
    const { diff } = planRayenCensusImport({
      current,
      snapshot: { capturedAt: reference.toISOString(), facilityId: 1342, encounters },
      reference,
    });
    const base = buildRayenStructuralPersistenceBase(current, current, diff, {
      localWriteState: 'none',
    });
    const applied = applyCensusImportDiff(base, diff, context);
    return { diff, base, applied, candidate: ensureDailyRecordClinicalEpisodeIds(applied.record) };
  };

  describe('current Rayen episode reference compatibility, pure client composition', () => {
    it('conflicts instead of overwriting a principal manual episode at the same admission', () => {
      const incoming = encounter();
      const mapped = rayenToPatientData(incoming, reference).patient;
      const current = record({ H5C1: { ...mapped, clinicalEpisodeId: 'ep_manual' } });
      const { diff, base, applied, candidate } = applySnapshot(current, [incoming]);

      expect(mapped.clinicalEpisodeId).toBe('EloisaEncounter');
      expect(base.beds.H5C1.clinicalEpisodeId).toBe('ep_manual');
      expect(diff.conflicts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'occupied-local-bed', bedId: 'H5C1' }),
        ])
      );
      expect(diff.updates).toHaveLength(0);
      expect(diff.admissions).toHaveLength(0);
      expect(applied.applied).toEqual({ admissions: 0, moves: 0, updates: 0, discharges: 0 });
      expect(candidate.beds.H5C1.clinicalEpisodeId).toBe('ep_manual');
      expect(serverGuard(current, candidate)).toEqual([]);
      expect(downgradeGuard(current, candidate)).toEqual([]);
    });

    it('relocates the known episode while retaining its reference and local note', () => {
      const original = rayenToPatientData(encounter(), reference).patient;
      const current = record({ H5C1: { ...original, medicalHandoffNote: 'Nota sintética' } });
      const incoming = encounter({ room: 'H1', bed: 'C2' });
      const { diff, applied, candidate } = applySnapshot(current, [incoming]);

      expect(rayenToPatientData(incoming, reference).patient.clinicalEpisodeId).toBe(
        'EloisaEncounter'
      );
      expect(diff.conflicts).toHaveLength(0);
      expect(applied.applied.moves).toBe(1);
      expect(candidate.beds.H5C1).toEqual(createEmptyPatient('H5C1'));
      expect(candidate.beds.H1C2).toMatchObject({
        clinicalEpisodeId: 'EloisaEncounter',
        medicalHandoffNote: 'Nota sintética',
      });
      expect(serverGuard(current, candidate)).toEqual([]);
      expect(downgradeGuard(current, candidate)).toEqual([]);
    });

    it('admits a later hospitalization after a recorded closure of the manual episode', () => {
      const previous = {
        ...rayenToPatientData(encounter(), reference).patient,
        clinicalEpisodeId: 'ep_manual',
      };
      const current = record({});
      current.discharges = [
        buildDischarge(
          previous,
          {
            bedId: 'H5C1',
            rut: previous.rut,
            patientName: previous.patientName,
            kind: 'alta',
            status: 'Vivo',
            reason: 'administrative-discharge',
            correctedTime: '11:00',
          },
          current,
          context
        ),
      ];
      const incoming = encounter({
        encounterId: 'EloisaReadmission',
        admissionDatetime: '2026-07-08T12:00:00-06:00',
      });
      const { diff, applied, candidate } = applySnapshot(current, [incoming]);

      expect(rayenToPatientData(incoming, reference).patient.clinicalEpisodeId).toBe(
        'EloisaReadmission'
      );
      expect(diff.conflicts).toHaveLength(0);
      expect(applied.applied.admissions).toBe(1);
      expect(candidate.beds.H5C1).toMatchObject({
        clinicalEpisodeId: 'EloisaReadmission',
        admissionTime: '12:00',
      });
      expect(candidate.discharges[0]).toMatchObject({
        clinicalEpisodeId: 'ep_manual',
        originalData: { clinicalEpisodeId: 'ep_manual' },
      });
      expect(serverGuard(current, candidate)).toEqual([]);
      expect(downgradeGuard(current, candidate)).toEqual([]);
    });

    it('currently replaces an attached newborn manual ID by RUN without a closing movement', () => {
      const mother = encounter({ encounterId: 'EloisaMother' });
      const child = encounter({
        encounterId: 'EloisaNewborn',
        run: '222222222',
        firstGivenName: 'RN de Persona',
        birthDate: '2026-07-08',
        room: 'Cunas',
        bed: 'CH5C1',
        clinicalCribParentBedId: 'H5C1',
      });
      const mappedChild = rayenToPatientData(child, reference).patient;
      const manualChild = {
        ...mappedChild,
        clinicalEpisodeId: 'ep_manual_rn',
        medicalHandoffNote: 'Nota RN sintética',
      };
      const current = record({
        H5C1: { ...rayenToPatientData(mother, reference).patient, clinicalCrib: manualChild },
      });
      const { diff, base, applied, candidate } = applySnapshot(current, [mother, child]);

      expect(mappedChild.clinicalEpisodeId).toBe('EloisaNewborn');
      expect(base.beds.H5C1.clinicalCrib?.clinicalEpisodeId).toBe('ep_manual_rn');
      expect(diff.conflicts).toHaveLength(0);
      expect(diff.updates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            bedId: 'H5C1',
            changes: expect.arrayContaining([
              expect.objectContaining({
                field: 'clinicalCrib',
                from: expect.objectContaining({ clinicalEpisodeId: 'ep_manual_rn' }),
                to: expect.objectContaining({ clinicalEpisodeId: 'EloisaNewborn' }),
              }),
            ]),
          }),
        ])
      );
      expect(applied.applied.updates).toBe(1);
      expect(candidate.beds.H5C1.clinicalCrib).toMatchObject({
        clinicalEpisodeId: 'EloisaNewborn',
        medicalHandoffNote: 'Nota RN sintética',
        rut: manualChild.rut,
        patientName: manualChild.patientName,
        admissionDate: manualChild.admissionDate,
        admissionTime: manualChild.admissionTime,
      });
      expect(candidate.discharges).toEqual([]);
      expect(candidate.transfers).toEqual([]);
      expect(candidate.cma).toEqual([]);
      expect(serverGuard(current, candidate)).toEqual([]);
      expect(downgradeGuard(current, candidate)).toEqual([]);
    });
  });
});

describe('rayenImportPolicy', () => {
  it('defaults globally to the safe preview policy', () => {
    expect(DEFAULT_RAYEN_IMPORT_MODE).toBe('preview');
    expect(DEFAULT_RAYEN_IMPORT_POLICY).toEqual({
      mode: 'preview',
      clinicalBatchMode: 'enforced',
      revision: 0,
    });
  });

  it('normalizes the global server policy with independent clinical authority', () => {
    expect(
      normalizeRayenImportPolicy({
        schemaVersion: 2,
        mode: 'preview',
        clinicalBatchMode: 'enforced',
        revision: 4,
        updatedAt: Timestamp.fromDate(new Date(1_000)),
        updatedByUid: 'admin-1',
      })
    ).toEqual({ mode: 'preview', clinicalBatchMode: 'enforced', revision: 4 });
  });

  it('parses a valid v1 policy only as the safe source for an explicit migration', () => {
    expect(
      normalizeRayenImportPolicy({
        schemaVersion: 1,
        mode: 'preview',
        revision: 4,
        updatedAt: Timestamp.fromDate(new Date(1_000)),
        updatedByUid: 'admin-1',
      })
    ).toEqual({ mode: 'preview', clinicalBatchMode: 'enforced', revision: 4 });
  });

  it.each([1, 2])('rejects the retired auto mode in global policy v%s', schemaVersion => {
    expect(
      normalizeRayenImportPolicy({
        schemaVersion,
        mode: 'auto',
        ...(schemaVersion === 2 ? { clinicalBatchMode: 'enforced' } : {}),
        revision: 4,
        updatedAt: Timestamp.fromDate(new Date(1_000)),
        updatedByUid: 'synthetic-admin',
      })
    ).toBeNull();
  });

  it('rejects malformed or unversioned policies', () => {
    expect(normalizeRayenImportPolicy({ mode: 'preview', revision: 1 })).toBeNull();
    expect(
      normalizeRayenImportPolicy({
        schemaVersion: 2,
        mode: 'preview',
        clinicalBatchMode: 'enforced',
        revision: 1,
        updatedAt: {},
        updatedByUid: 'admin-1',
      })
    ).toBeNull();
    expect(
      normalizeRayenImportPolicy({
        schemaVersion: 2,
        mode: 'automatic',
        clinicalBatchMode: 'enforced',
        revision: 1,
        updatedAt: {},
        updatedByUid: 'admin-1',
      })
    ).toBeNull();
    expect(
      normalizeRayenImportPolicy({
        schemaVersion: 2,
        mode: 'preview',
        clinicalBatchMode: 'enforced',
        revision: 1,
        updatedAt: Timestamp.fromDate(new Date(1_000)),
        updatedByUid: 'admin-1',
        unexpected: true,
      })
    ).toBeNull();
    expect(
      normalizeRayenImportPolicy({
        schemaVersion: 2,
        mode: 'preview',
        clinicalBatchMode: 'enforced',
        revision: 0,
        updatedAt: {},
        updatedByUid: 'admin-1',
      })
    ).toBeNull();
    expect(
      normalizeRayenImportPolicy({
        schemaVersion: 2,
        mode: 'preview',
        clinicalBatchMode: 'fallback',
        revision: 1,
        updatedAt: Timestamp.fromDate(new Date(1_000)),
        updatedByUid: 'admin-1',
      })
    ).toBeNull();
    expect(
      normalizeRayenImportPolicy({
        schemaVersion: 2,
        mode: 'preview',
        clinicalBatchMode: ['enforced'],
        revision: 1,
        updatedAt: Timestamp.fromDate(new Date(1_000)),
        updatedByUid: 'admin-1',
      })
    ).toBeNull();
  });

  it.each(['off', 'shadow', undefined])(
    'rejects retired or absent global clinical mode %s',
    clinicalBatchMode => {
      expect(
        normalizeRayenImportPolicy({
          schemaVersion: 2,
          mode: 'preview',
          clinicalBatchMode,
          revision: 7,
          updatedAt: Timestamp.fromDate(new Date(1_000)),
          updatedByUid: 'synthetic-admin',
        })
      ).toBeNull();
    }
  );
});

describe('rayenPreviewClosePolicy', () => {
  const diff = (changes: Partial<CensusImportDiff> = {}): CensusImportDiff => ({
    admissions: [],
    updates: [],
    moves: [],
    discharges: [],
    pendingAdministrativeDischarges: [],
    conflicts: [],
    unchangedCount: 0,
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 0,
    },
    ...changes,
  });

  it('keeps detached clinical and staffing work alive for a conflict-only review', () => {
    expect(
      shouldPreservePostImportFlow(
        diff({
          conflicts: [{ bedId: 'H4C1', code: 'historical-admission-evidence', reason: 'Revisar' }],
          summary: {
            admissions: 0,
            updates: 0,
            moves: 0,
            discharges: 0,
            pendingAdministrativeDischarges: 0,
            conflicts: 1,
            unchanged: 10,
          },
        }),
        null
      )
    ).toBe(true);
  });

  it('cancels a preview whose unapplied census mutations were dismissed', () => {
    expect(
      shouldPreservePostImportFlow(
        diff({ admissions: [{ bedId: 'R1', isCma: false, patient: {} as never }] }),
        null
      )
    ).toBe(false);
  });

  it('cancels a preview whose only unapplied changes target the previous census day', () => {
    expect(
      shouldPreservePostImportFlow(
        diff({
          previousDayAdmissionCandidates: [{ bedId: 'H4C1', isCma: false, patient: {} as never }],
        }),
        null
      )
    ).toBe(false);
  });

  it('cancels a report-egreso-only preview because confirming adds it to census discharges', () => {
    expect(
      shouldPreservePostImportFlow(
        diff({
          reportEgresos: [
            {
              run: '11111111-1',
              patientName: 'Paciente egresado',
              kind: 'alta',
            } as never,
          ],
        }),
        null
      )
    ).toBe(false);
  });

  it('keeps post-import work alive after an applied result', () => {
    expect(shouldPreservePostImportFlow(diff(), {} as never)).toBe(true);
  });
});
