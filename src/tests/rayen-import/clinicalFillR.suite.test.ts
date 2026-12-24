import { runClinicalFill } from './support/batchClinicalFill';
import type { ClinicalFillDeps } from './support/batchClinicalFill';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { mapHistoryScalesPayload } from '@/features/rayen-import/bridge/patientClinicalBundleChannel';
import type {
  RayenClinicalAlertsResult,
  RayenPatientClinicalBundle,
} from '@/features/rayen-import/contracts/patientClinicalBundle';
import { readClinicalPatientSources } from '@/features/rayen-import/domain/clinicalPatientReaders';
import { buildInitializedDayRecord } from '@/services/repositories/dailyRecordInitializationSupport';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { PatientClinicalAlert } from '@/types/domain/clinicalAlerts';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('clinicalFillRequestBudget', () => {
  const DAY = '2026-09-20';
  const READ_MS = 25;

  const census = (count: number) => ({
    ...buildInitializedDayRecord(DAY, null),
    beds: Object.fromEntries(
      Array.from({ length: count }, (_, index) => {
        const bedId = `TEST-${index}`;
        return [
          bedId,
          {
            ...createEmptyPatient(bedId),
            patientName: `Paciente sintético ${index}`,
            clinicalEpisodeId: `test-episode-${index}`,
          },
        ];
      })
    ),
  });

  const makeSources = (bundled: boolean, deviceFailure?: 'transient' | 'persistent') => {
    const active = new Map<string, number>();
    const peaks = new Map<string, number>();
    const delayed = async <T>(source: string, result: T): Promise<T> => {
      const count = (active.get(source) ?? 0) + 1;
      active.set(source, count);
      peaks.set(source, Math.max(peaks.get(source) ?? 0, count));
      await new Promise<void>(resolve => setTimeout(resolve, READ_MS));
      active.set(source, (active.get(source) ?? 1) - 1);
      return result;
    };
    let failed = false;
    const devices = { base64: '', source: 'json' as const, entries: [] };
    const history = { events: [], nursingActivity: [] };
    const forms = { forms: [] };
    const deps: ClinicalFillDeps = {
      fetchDeviceReport: vi.fn(async encId => {
        if (
          encId === 'test-episode-0' &&
          deviceFailure &&
          (!failed || deviceFailure === 'persistent')
        ) {
          failed = true;
          return delayed('devices', { base64: '', error: 'Tiempo de espera agotado.' });
        }
        return delayed('devices', devices);
      }),
      extractDeviceItems: vi.fn().mockResolvedValue([]),
      fetchHistoryScales: vi.fn(() => delayed('history', history)),
      fetchScalesForms: vi.fn(() => delayed('forms', forms)),
      ...(bundled
        ? {
            fetchPatientClinicalBundle: vi.fn(() => delayed('bundle', { devices, history, forms })),
          }
        : {}),
      fetchCudyrCategories: vi.fn().mockResolvedValue({
        items: [],
        source: 'gestion_camas',
        historyAvailable: true,
      }),
      applyPatch: vi.fn().mockResolvedValue(undefined),
      now: () => new Date(`${DAY}T18:00:00Z`),
      createId: () => 'synthetic-device',
      monotonicNow: () => Date.now(),
    };
    return { deps, peaks, active };
  };

  describe('clinical census request budgets', () => {
    afterEach(() => vi.useRealTimers());

    it.each([13, 20, 30])(
      'keeps %i patients linear with bounded parallel reads in both protocols',
      async count => {
        vi.useFakeTimers();
        for (const bundled of [false, true]) {
          const { deps, peaks, active } = makeSources(bundled);
          const start = Date.now();
          const pending = runClinicalFill(census(count), DAY, deps);
          await vi.runAllTimersAsync();
          const summary = await pending;

          expect(summary).toMatchObject({ total: count, errors: [] });
          expect(deps.fetchCudyrCategories).toHaveBeenCalledTimes(1);
          expect(summary.performance?.counters.requests).toBe((bundled ? count : 3 * count) + 1);
          const expectedEpisodes = Array.from(
            { length: count },
            (_, index) => `test-episode-${index}`
          ).sort();
          if (bundled) {
            expect(deps.fetchPatientClinicalBundle).toHaveBeenCalledTimes(count);
            expect(
              vi
                .mocked(deps.fetchPatientClinicalBundle!)
                .mock.calls.map(call => call[0])
                .sort()
            ).toEqual(expectedEpisodes);
            expect(deps.fetchDeviceReport).not.toHaveBeenCalled();
            expect(deps.fetchHistoryScales).not.toHaveBeenCalled();
            expect(deps.fetchScalesForms).not.toHaveBeenCalled();
          } else {
            for (const reader of [
              deps.fetchDeviceReport,
              deps.fetchHistoryScales,
              deps.fetchScalesForms,
            ]) {
              expect(reader).toHaveBeenCalledTimes(count);
              expect(
                vi
                  .mocked(reader)
                  .mock.calls.map(call => call[0])
                  .sort()
              ).toEqual(expectedEpisodes);
            }
          }
          const limit = bundled ? 3 : 4;
          expect(peaks.size).toBe(bundled ? 1 : 3);
          for (const peak of peaks.values()) expect(peak).toBe(limit);
          expect([...active.values()].every(value => value === 0)).toBe(true);
          // Virtual latency detects serialization without depending on the host CPU or live Eloisa.
          expect(Date.now() - start).toBeLessThanOrEqual(Math.ceil(count / limit) * READ_MS);
          expect(vi.getTimerCount()).toBe(0);
        }
      }
    );

    it('reads the last bed’s full history first without widening the other 19 requests', async () => {
      vi.useFakeTimers();
      const day = census(20);
      for (const patient of Object.values(day.beds).slice(0, 19)) {
        patient.clinicalSyncCheckpoint = {
          version: 3,
          fingerprintVersion: 1,
          sources: {
            staffing: {
              lastFullValidationAt: DAY + 'T17:00:00Z',
              lastFullValidationLookbackDays: 14,
            },
          },
        };
      }
      const { deps } = makeSources(true);
      const read = vi.mocked(deps.fetchPatientClinicalBundle!);
      deps.fetchPatientClinicalBundle = async (id, date, options) => {
        const result = await read(id, date, options);
        if (options.lookbackDays === 14)
          await new Promise(resolve => setTimeout(resolve, READ_MS * 3));
        return result;
      };
      const start = Date.now();
      const pending = runClinicalFill(day, DAY, deps);
      await vi.runAllTimersAsync();
      expect(await pending).toMatchObject({ total: 20, errors: [] });
      // With concurrency 3, starting the 4x slow bed first overlaps 8 fast reads across the other 2 slots (8 * READ_MS total vs 10+ if queued last).
      expect(Date.now() - start).toBeLessThanOrEqual(8 * READ_MS);
      expect(read.mock.calls.map(([id]) => id)).toEqual([
        'test-episode-19',
        ...Array.from({ length: 19 }, (_, i) => 'test-episode-' + i),
      ]);
      expect(read.mock.calls.map(([, , options]) => options.lookbackDays).filter(Boolean)).toEqual([
        14,
      ]);
    });

    it('retries one failed source without rereading all patients or other sources', async () => {
      vi.useFakeTimers();
      const count = 13;
      const { deps } = makeSources(false, 'transient');
      const pending = runClinicalFill(census(count), DAY, deps);
      await vi.runAllTimersAsync();
      const summary = await pending;
      expect(summary).toMatchObject({ total: count, errors: [] });
      expect(deps.fetchDeviceReport).toHaveBeenCalledTimes(count + 1);
      expect(deps.fetchHistoryScales).toHaveBeenCalledTimes(count);
      expect(deps.fetchScalesForms).toHaveBeenCalledTimes(count);
      expect(deps.fetchCudyrCategories).toHaveBeenCalledTimes(1);
      expect(summary.performance?.counters).toMatchObject({ requests: 3 * count + 2, retries: 1 });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('stops retrying a persistently failing device source and completes the remaining census', async () => {
      vi.useFakeTimers({ loopLimit: 200 });
      const count = 13;
      const { deps, active } = makeSources(false, 'persistent');
      const pending = runClinicalFill(census(count), DAY, deps);
      await vi.runAllTimersAsync();
      const summary = await pending;
      expect(summary.total).toBe(count);
      expect(summary.errors).toEqual([
        expect.objectContaining({ bedId: 'TEST-0', source: 'devices' }),
      ]);
      const deviceEpisodes = vi.mocked(deps.fetchDeviceReport).mock.calls.map(call => call[0]);
      expect(deviceEpisodes.filter(id => id === 'test-episode-0')).toHaveLength(2);
      expect(deviceEpisodes).toHaveLength(count + 1);
      expect(new Set(deviceEpisodes).size).toBe(count);
      expect(deps.fetchHistoryScales).toHaveBeenCalledTimes(count);
      expect(deps.fetchScalesForms).toHaveBeenCalledTimes(count);
      expect(deps.fetchCudyrCategories).toHaveBeenCalledTimes(1);
      expect(summary.performance?.counters).toMatchObject({ requests: 3 * count + 2, retries: 1 });
      expect([...active.values()].every(value => value === 0)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe('clinicalFillRunner.alerts', () => {
  const STORED: PatientClinicalAlert = {
    id: 'alert-stored',
    text: 'Nota sintética guardada',
    recordedAt: '2026-07-09T10:00',
  };

  const record = (): DailyRecord =>
    DataFactory.createMockDailyRecord('2026-07-10', {
      beds: {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente 1',
          clinicalEpisodeId: 'E1',
          devices: [],
          clinicalAlerts: [STORED],
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '',
    });

  const eloisaAlert = {
    guid: 'alert-new',
    observation: 'Nota sintética nueva',
    startDateTime: '2026-07-10T09:30:00.0-06:00',
    endDateTime: null,
    archived: false,
    deleted: false,
    deletedDateTime: null,
    isSigned: true,
    authorHealthCarePractitionerName: 'Profesional Sintético',
    authorHealthCarePractitionerRoleName: 'Enfermera(o)',
  };

  const deps = (alerts?: RayenClinicalAlertsResult): ClinicalFillDeps => {
    const bundle: RayenPatientClinicalBundle = {
      devices: { entries: [], base64: '' },
      history: { events: [], nursingActivity: [] },
      forms: { forms: [] },
      ...(alerts ? { alerts } : {}),
    };
    return {
      fetchDeviceReport: vi.fn().mockResolvedValue({ base64: '' }),
      extractDeviceItems: vi.fn().mockResolvedValue([]),
      fetchHistoryScales: vi.fn().mockResolvedValue({ events: [], nursingActivity: [] }),
      fetchScalesForms: vi.fn().mockResolvedValue({ forms: [] }),
      fetchCudyrCategories: vi.fn().mockResolvedValue({
        items: [],
        source: 'gestion_camas',
        historyAvailable: true,
      }),
      fetchPatientClinicalBundle: vi.fn().mockResolvedValue(bundle),
      applyPatch: vi.fn().mockResolvedValue(undefined),
      now: () => new Date('2026-07-10T16:00:00.000Z'),
      createId: () => 'device-id',
    };
  };

  const alertPatches = (dependencies: ClinicalFillDeps) =>
    vi
      .mocked(dependencies.applyPatch)
      .mock.calls.map(([patch]) => patch['beds.R1.clinicalAlerts'])
      .filter(Boolean);

  describe('runClinicalFill · alertas de la ficha de Eloísa', () => {
    it('replaces the stored alerts with the active ones Eloísa lists today', async () => {
      const dependencies = deps({
        alerts: [eloisaAlert, { ...eloisaAlert, guid: 'x', archived: true }],
      });

      const summary = await runClinicalFill(record(), '2026-07-10', dependencies);

      expect(summary.errors).toEqual([]);
      expect(alertPatches(dependencies)).toEqual([
        [
          {
            id: 'alert-new',
            text: 'Nota sintética nueva',
            recordedAt: '2026-07-10T09:30',
            author: 'Profesional Sintético',
            role: 'Enfermera(o)',
          },
        ],
      ]);
    });

    it('writes an empty list when Eloísa confirms there are no active alerts', async () => {
      const dependencies = deps({ alerts: [] });
      await runClinicalFill(record(), '2026-07-10', dependencies);
      expect(alertPatches(dependencies)).toEqual([[]]);
    });

    it.each<[string, RayenClinicalAlertsResult | undefined, number]>([
      ['a failed read', { alerts: [], error: 'HTTP 500', errorCode: 'source_unavailable' }, 0],
      [
        'a timed-out read',
        {
          alerts: [],
          error: 'Tiempo de espera agotado consultando Ficha Médico.',
          errorCode: 'source_timeout',
        },
        1,
      ],
      ['a read skipped for another day', { alerts: [], skipped: true }, 0],
      ['an extension without alerts', undefined, 0],
      ['a refused read with no message', { alerts: [], errorCode: 'permission_denied' }, 0],
      ['an unknown format', { alerts: [{ unknown: true }] }, 0],
      ['an incomplete list', { alerts: [eloisaAlert, null] }, 0],
    ])('keeps the stored alerts after %s, silently', async (_case, alerts, timeouts) => {
      const dependencies = deps(alerts);
      const summary = await runClinicalFill(record(), '2026-07-10', dependencies);
      // No warning for a source the next sync reads again; a timeout still shows in the run metrics.
      expect(summary.errors).toEqual([]);
      expect(summary.performance?.counters.timeouts).toBe(timeouts);
      expect(alertPatches(dependencies)).toEqual([]);
    });
  });
});

describe('clinicalFillRunner.bundle', () => {
  const SCALE_EVENT = {
    publishDatetime: '2026-07-10T10:00:00',
    evaluationInstrumentsResume: [
      { FORM_NAME: 'Escala de riesgo UPP (Braden)', LABEL: 'Puntaje', VALUE: '17' },
    ],
  };

  const record = (): DailyRecord =>
    DataFactory.createMockDailyRecord('2026-07-10', {
      beds: {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente 1',
          clinicalEpisodeId: 'E1',
          devices: [],
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '',
    });

  const bundle = (
    overrides: Partial<RayenPatientClinicalBundle> = {}
  ): RayenPatientClinicalBundle => ({
    devices: { entries: [], base64: '' },
    history: { events: [SCALE_EVENT], nursingActivity: [] },
    forms: { forms: [] },
    ...overrides,
  });

  const deps = (overrides: Partial<ClinicalFillDeps> = {}): ClinicalFillDeps => ({
    fetchDeviceReport: vi.fn().mockResolvedValue({ base64: '' }),
    extractDeviceItems: vi.fn().mockResolvedValue([]),
    fetchHistoryScales: vi.fn().mockResolvedValue({ events: [SCALE_EVENT], nursingActivity: [] }),
    fetchScalesForms: vi.fn().mockResolvedValue({ forms: [] }),
    fetchCudyrCategories: vi.fn().mockResolvedValue({
      items: [],
      source: 'gestion_camas',
      historyAvailable: true,
    }),
    applyPatch: vi.fn().mockResolvedValue(undefined),
    now: () => new Date('2026-07-10T12:00:00.000Z'),
    createId: () => 'device-id',
    ...overrides,
  });

  describe('runClinicalFill · paquete clínico por paciente', () => {
    afterEach(() => vi.restoreAllMocks());

    it('con el bundle completo no toca los canales individuales (1 request por paciente)', async () => {
      const dependencies = deps({
        fetchPatientClinicalBundle: vi.fn().mockResolvedValue(bundle()),
      });

      const summary = await runClinicalFill(record(), '2026-07-10', dependencies);

      expect(dependencies.fetchPatientClinicalBundle).toHaveBeenCalledWith('E1', '2026-07-10', {
        censusDate: '2026-07-10',
        lookbackDays: expect.anything(),
      });
      expect(dependencies.fetchDeviceReport).not.toHaveBeenCalled();
      expect(dependencies.fetchHistoryScales).not.toHaveBeenCalled();
      expect(dependencies.fetchScalesForms).not.toHaveBeenCalled();
      // 1 bundle + 1 preflight CUDYR (antes: 3 lecturas + CUDYR = 4).
      expect(summary.performance?.counters.requests).toBe(2);
      expect(summary.errors).toEqual([]);
    });

    it('una sección fallida del bundle se reintenta UNA vez por su canal individual', async () => {
      const dependencies = deps({
        fetchPatientClinicalBundle: vi.fn().mockResolvedValue(
          bundle({
            history: { events: [], nursingActivity: [], error: 'timeout historia' },
          })
        ),
      });

      const summary = await runClinicalFill(record(), '2026-07-10', dependencies);

      expect(dependencies.fetchHistoryScales).toHaveBeenCalledTimes(1);
      expect(dependencies.fetchDeviceReport).not.toHaveBeenCalled();
      expect(dependencies.fetchScalesForms).not.toHaveBeenCalled();
      expect(summary.performance?.counters.retries).toBe(1);
      expect(summary.errors.filter(e => e.source === 'scales')).toEqual([]);
    });

    it.each([true, false])('keeps malformed history retryable, recovery=%s', async recovered => {
      const malformed = mapHistoryScalesPayload({});
      const dependencies = deps({
        fetchPatientClinicalBundle: vi.fn().mockResolvedValue(bundle({ history: malformed })),
        fetchHistoryScales: vi
          .fn()
          .mockResolvedValue(
            recovered ? { events: [SCALE_EVENT], nursingActivity: [] } : malformed
          ),
      });
      const summary = await runClinicalFill(record(), '2026-07-10', dependencies);
      expect(dependencies.fetchHistoryScales).toHaveBeenCalledTimes(1);
      expect(dependencies.fetchDeviceReport).not.toHaveBeenCalled();
      expect(dependencies.fetchScalesForms).not.toHaveBeenCalled();
      expect(summary.errors.filter(error => error.source === 'scales')).toHaveLength(
        recovered ? 0 : 1
      );
    });

    it.each([
      new Error('Message port closed'),
      { error: 'HTTP 403 from stale proxy', errorCode: 'source_unavailable' },
      Object.assign(new Error('HTTP 403 from stale proxy'), { errorCode: 'source_timeout' }),
    ])('recovers an interrupted bundle preserving its stable failure code: %j', async failure => {
      const dependencies = deps({
        fetchPatientClinicalBundle: vi.fn().mockRejectedValue(failure),
      });
      const summary = await runClinicalFill(record(), '2026-07-10', dependencies);
      expect(dependencies.fetchDeviceReport).toHaveBeenCalledTimes(1);
      expect(dependencies.fetchHistoryScales).toHaveBeenCalledTimes(1);
      expect(dependencies.fetchScalesForms).toHaveBeenCalledTimes(1);
      expect(summary.performance?.counters.retries).toBe(3);
      expect(summary.errors).toEqual([]);
    });

    it('keeps a denied section visible without repeating it or discarding successful siblings', async () => {
      const dependencies = deps({
        fetchPatientClinicalBundle: vi.fn().mockResolvedValue(
          bundle({
            forms: { forms: [], error: 'Forbidden', errorCode: 'permission_denied' },
          })
        ),
      });
      const summary = await runClinicalFill(record(), '2026-07-10', dependencies);
      expect(dependencies.fetchScalesForms).not.toHaveBeenCalled();
      expect(dependencies.fetchHistoryScales).not.toHaveBeenCalled();
      expect(dependencies.fetchDeviceReport).not.toHaveBeenCalled();
      expect(summary.errors.some(error => error.source === 'vitals')).toBe(true);
      expect(summary.performance?.counters.retries).toBe(0);
    });

    it('keeps persistent source failures explicit and preserves existing patient data', async () => {
      const original = record();
      original.beds.R1.pathology = 'Diagnóstico local conservado';
      const before = structuredClone(original);
      const unavailable = () => Promise.reject(new Error('Source unavailable'));
      const dependencies = deps({
        fetchPatientClinicalBundle: vi.fn(unavailable),
        fetchDeviceReport: vi.fn(unavailable),
        fetchHistoryScales: vi.fn(unavailable),
        fetchScalesForms: vi.fn(unavailable),
      });
      const summary = await runClinicalFill(original, '2026-07-10', dependencies);
      expect(summary.errors.length).toBeGreaterThan(0);
      expect(dependencies.fetchDeviceReport).toHaveBeenCalledTimes(1);
      expect(dependencies.fetchHistoryScales).toHaveBeenCalledTimes(1);
      expect(dependencies.fetchScalesForms).toHaveBeenCalledTimes(1);
      expect(original).toEqual(before);
      expect(dependencies.fetchHistoryScales).toHaveBeenCalledWith('E1', '2026-07-10', {
        lookbackDays: expect.anything(),
      });
    });

    it('does not read individual sources after cancellation of the aggregate', async () => {
      const controller = new AbortController();
      const dependencies = deps({
        signal: controller.signal,
        fetchPatientClinicalBundle: vi.fn(async () => {
          controller.abort(new DOMException('Cancelled', 'AbortError'));
          throw controller.signal.reason;
        }),
      });
      const result = await runClinicalFill(record(), '2026-07-10', dependencies);
      expect(result.errors.length).toBeGreaterThan(0);
      expect(dependencies.fetchDeviceReport).not.toHaveBeenCalled();
      expect(dependencies.fetchHistoryScales).not.toHaveBeenCalled();
      expect(dependencies.fetchScalesForms).not.toHaveBeenCalled();
      expect(dependencies.applyPatch).not.toHaveBeenCalled();
    });

    it('sin capability (bundle null) usa el camino legado de tres canales', async () => {
      const dependencies = deps({
        fetchPatientClinicalBundle: vi.fn().mockResolvedValue(null),
      });

      await runClinicalFill(record(), '2026-07-10', dependencies);

      expect(dependencies.fetchDeviceReport).toHaveBeenCalledTimes(1);
      expect(dependencies.fetchHistoryScales).toHaveBeenCalledTimes(1);
      expect(dependencies.fetchScalesForms).toHaveBeenCalledTimes(1);
    });

    it('rejects a recovery response that arrives after cancellation', async () => {
      const controller = new AbortController();
      const run = <T>(operation: () => Promise<T>) => operation();
      const dependencies = deps({
        signal: controller.signal,
        fetchPatientClinicalBundle: vi.fn().mockRejectedValue(new Error('Message port closed')),
        fetchDeviceReport: vi.fn(() => new Promise<never>(() => {})),
        fetchHistoryScales: vi.fn(async () => {
          await Promise.resolve();
          controller.abort();
          return { events: [SCALE_EVENT], nursingActivity: [] };
        }),
      });
      await expect(
        readClinicalPatientSources({
          encId: 'E1',
          fecha: '2026-07-10',
          lookbackDays: 1,
          deps: dependencies,
          slots: { bundle: run, devices: run, history: run, forms: run },
          performance: { trackRequest: run, recordTimeout: vi.fn(), recordRetries: vi.fn() },
        })
      ).resolves.toEqual([
        expect.objectContaining({
          status: 'rejected',
          reason: expect.objectContaining({ name: 'AbortError' }),
        }),
        expect.objectContaining({
          status: 'rejected',
          reason: expect.objectContaining({ name: 'AbortError' }),
        }),
        expect.objectContaining({
          status: 'rejected',
          reason: expect.objectContaining({ name: 'AbortError' }),
        }),
        // Cancellation exposes neither alerts nor balance, preserving both stored sections.
        undefined,
        undefined,
      ]);
    });

    it.each([true, false])(
      'reintenta una vez si falla el parser PDF; recuperación=%s',
      async recovered => {
        const dependencies = deps({
          fetchPatientClinicalBundle: vi
            .fn()
            .mockResolvedValue(bundle({ devices: { base64: 'invalid-pdf', source: 'pdf' } })),
          extractDeviceItems: vi.fn().mockRejectedValue(new Error('Invalid PDF structure')),
          fetchDeviceReport: recovered
            ? vi.fn().mockResolvedValue({ base64: '', source: 'json', entries: [] })
            : vi.fn().mockRejectedValue(new Error('Device source unavailable')),
        });
        const summary = await runClinicalFill(record(), '2026-07-10', dependencies);
        expect(dependencies.fetchDeviceReport).toHaveBeenCalledTimes(1);
        expect(dependencies.fetchHistoryScales).not.toHaveBeenCalled();
        expect(dependencies.fetchScalesForms).not.toHaveBeenCalled();
        expect(summary.performance?.counters.retries).toBe(1);
        expect(summary.errors.filter(error => error.source === 'devices')).toHaveLength(
          recovered ? 0 : 1
        );
      }
    );
  });
});
