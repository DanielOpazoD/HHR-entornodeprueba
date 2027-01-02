import { runClinicalFill } from './support/batchClinicalFill';
import type { ClinicalFillDeps } from './support/batchClinicalFill';
import { mapFluidBalancePayload } from '@/features/rayen-import/bridge/patientClinicalBundleChannel';
import type { RayenFluidBalanceResult } from '@/features/rayen-import/contracts/patientClinicalBundle';
import { buildClinicalPatientPatch } from '@/features/rayen-import/domain/clinicalPatientPatch';
import { logger } from '@/services/utils/loggerService';
import { asStoredDailyRecordShape, DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('clinicalFillRunner.domains', () => {
  describe('balance through the clinical synchronization owner', () => {
    const DAY = '2026-11-04';
    const STORED = {
      censusDate: DAY,
      day: { intakeMl: 900, urineOutputMl: 300, records: 2 },
      night: { intakeMl: 0, urineOutputMl: 0, records: 0 },
    };
    const patient = () =>
      DataFactory.createMockPatient('R1', { clinicalEpisodeId: '123456', fluidBalance: STORED });
    const record = (): DailyRecord =>
      DataFactory.createMockDailyRecord(DAY, {
        beds: { R1: patient() },
        discharges: [],
        transfers: [],
        cma: [],
        lastUpdated: '',
      });
    const deps = (fluidBalance?: RayenFluidBalanceResult): ClinicalFillDeps => ({
      fetchDeviceReport: vi.fn().mockResolvedValue({ entries: [], source: 'json', base64: '' }),
      extractDeviceItems: vi.fn().mockResolvedValue([]),
      fetchHistoryScales: vi.fn().mockResolvedValue({ events: [], nursingActivity: [] }),
      fetchScalesForms: vi.fn().mockResolvedValue({ forms: [] }),
      fetchCudyrCategories: vi
        .fn()
        .mockResolvedValue({ items: [], source: 'gestion_camas', historyAvailable: true }),
      fetchPatientClinicalBundle: vi.fn().mockResolvedValue({
        devices: { entries: [], base64: '' },
        history: { events: [], nursingActivity: [] },
        forms: { forms: [] },
        fluidBalance,
      }),
      applyPatch: vi.fn().mockResolvedValue(undefined),
      now: () => new Date('2026-11-04T21:00:00Z'),
      createId: () => 'synthetic',
    });
    const patches = (d: ClinicalFillDeps) =>
      vi
        .mocked(d.applyPatch)
        .mock.calls.map(([patch]) => patch['beds.R1.fluidBalance'])
        .filter(Boolean);

    it('replaces, never accumulates, a successful day snapshot and persists a confirmed empty snapshot', async () => {
      const d = deps({
        censusDate: DAY,
        entries: [
          {
            id: 1,
            hydBalType: 'IN',
            hydBalName: 'Oral',
            inputQuantity: 100,
            regDatetime: '2026-11-04T09:00:00-05:00',
          },
        ],
      });
      const archive = vi.fn();
      await runClinicalFill(record(), DAY, { ...d, archiveFluidBalance: archive });
      expect(archive).toHaveBeenCalledExactlyOnceWith(
        '123456',
        expect.objectContaining({ censusDate: DAY, entries: [expect.objectContaining({ id: 1 })] })
      );
      expect(patches(d)).toEqual([
        { ...STORED, day: { intakeMl: 100, urineOutputMl: 0, records: 1 } },
      ]);
      const empty = deps({ censusDate: DAY, entries: [] });
      await runClinicalFill(record(), DAY, empty);
      expect(patches(empty)).toEqual([{ censusDate: DAY, day: STORED.night, night: STORED.night }]);
    });

    it.each<RayenFluidBalanceResult | undefined>([
      undefined,
      { censusDate: DAY, entries: [], error: 'HTTP 500', errorCode: 'source_unavailable' },
      { censusDate: '2026-11-03', entries: [] },
      {
        censusDate: DAY,
        entries: [{ id: 1, hydBalType: 'IN', inputQuantity: 100, regDatetime: '2026-11-04' }],
      },
    ])('preserves stored totals on unsupported, failed or unverifiable reads: %j', async value => {
      const d = deps(value);
      const result = await runClinicalFill(record(), DAY, d);
      expect(patches(d)).toEqual([]);
      expect(result.errors.some(error => error.source === 'fluid_balance')).toBe(
        value !== undefined
      );
    });

    it('targets the newborn independently and does not include unchanged balances', () => {
      const p = patient();
      expect(buildClinicalPatientPatch(p, p, 'R1', true).patch).toEqual({});
      const changed = {
        ...p,
        fluidBalance: { ...STORED, night: { intakeMl: 100, urineOutputMl: 0, records: 1 } },
      };
      expect(buildClinicalPatientPatch(p, changed, 'R1', true).patch).toEqual({
        'beds.R1.clinicalCrib.fluidBalance': changed.fluidBalance,
      });
    });

    it('marks malformed bridge payloads as failures rather than successful zero totals', () => {
      expect(mapFluidBalancePayload({ censusDate: DAY, entries: null }).error).toBeTruthy();
      expect(mapFluidBalancePayload({ entries: [] }).error).toBeTruthy();
    });
  });

  // Ficha Médico writes these evolution stamps in mainland time: 12:15 there is 10:15 in Rapa Nui.
  describe('runClinicalFill staffing inference', () => {
    const staffingRecord = (beds: Record<string, { encId?: string }>): DailyRecord =>
      asStoredDailyRecordShape({
        date: '2026-07-10',
        beds: Object.fromEntries(
          Object.entries(beds).map(([bedId, { encId }]) => [
            bedId,
            { bedId, patientName: 'Paciente X', clinicalEpisodeId: encId, devices: [] },
          ])
        ),
        discharges: [],
        transfers: [],
        cma: [],
        lastUpdated: '',
      });

    const staffingDeps = (over: Partial<ClinicalFillDeps> = {}): ClinicalFillDeps => ({
      fetchDeviceReport: vi.fn().mockResolvedValue({ base64: '' }),
      extractDeviceItems: vi.fn().mockResolvedValue([]),
      fetchHistoryScales: vi.fn().mockResolvedValue({ events: [] }),
      fetchScalesForms: vi.fn().mockResolvedValue({ forms: [] }),
      fetchCudyrCategories: vi.fn().mockResolvedValue({
        items: [],
        source: 'gestion_camas',
        historyAvailable: true,
      }),
      applyPatch: vi.fn().mockResolvedValue(undefined),
      now: () => new globalThis.Date(Date.UTC(2026, 6, 10, 12, 0, 0)),
      createId: () => 'id-1',
      ...over,
    });

    it('registers discovered staff even when no shift can be inferred and reports a storage failure', async () => {
      const activity = {
        author: 'Ana Soto Rojas',
        role: 'Enfermera(o)',
        recordedAt: '2026-07-10T12:15:00',
        source: 'evolution',
      };
      const registerStaff = vi.fn().mockRejectedValue(new Error('storage unavailable'));
      const summary = await runClinicalFill(
        staffingRecord({ H1C2: { encId: 'E1' } }),
        '2026-07-10',
        staffingDeps({
          registerStaff,
          fetchHistoryScales: vi
            .fn()
            .mockResolvedValue({ events: [], nursingActivity: [activity] }),
        })
      );
      expect(registerStaff).toHaveBeenCalledWith([{ ...activity, encounterId: 'E1' }]);
      expect(summary.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ source: 'staffing', bedId: '*' })])
      );
    });

    it('aggregates text-free nursing activity across patients into a reviewable proposal', async () => {
      const fetchHistoryScales = vi.fn().mockImplementation(async (encId: string) => ({
        events: [],
        nursingActivity: [
          {
            author: 'Ana Enfermera',
            role: 'Enfermera(o)',
            recordedAt: encId === 'E1' ? '2026-07-10T12:15:00' : '2026-07-10T16:15:00',
            source: 'evolution',
          },
          {
            author: 'Jimena Yáñez',
            role: 'Paramédico',
            recordedAt: encId === 'E1' ? '2026-07-10T13:15:00' : '2026-07-10T17:15:00',
            source: 'evolution',
          },
        ],
      }));

      const summary = await runClinicalFill(
        staffingRecord({ H1C2: { encId: 'E1' }, H2C1: { encId: 'E2' } }),
        '2026-07-10',
        staffingDeps({ fetchHistoryScales })
      );

      expect(summary.staffingProposal?.day.names).toEqual(['Ana Enfermera']);
      expect(summary.staffingProposal?.night.names).toEqual([]);
      expect(summary.staffingProposal?.tensDay?.names).toEqual(['Jimena Yáñez']);
      expect(summary.staffingProposal?.day.candidates[0]).toMatchObject({
        records: 2,
        patients: 2,
        activeHours: 2,
      });
    });

    it('uses the HHR nurse catalog to accept and shorten one valid Eloísa observation', async () => {
      const summary = await runClinicalFill(
        staffingRecord({ H1C2: { encId: 'E1' } }),
        '2026-07-10',
        staffingDeps({
          nurseCatalog: ['Camila Soto'],
          fetchHistoryScales: vi.fn().mockResolvedValue({
            events: [],
            nursingActivity: [
              {
                author: 'Camila Soto Alegria',
                authorIdentity: { firstGivenName: 'Camila', firstSurname: 'Soto' },
                role: 'Enfermera(o)',
                recordedAt: '2026-07-10T12:20:00',
                source: 'evolution',
              },
            ],
          }),
        })
      );

      expect(summary.staffingProposal?.day.names).toEqual(['Camila Soto']);
    });

    it('uses the HHR TENS catalog to accept one authoritative Paramédico activity', async () => {
      const summary = await runClinicalFill(
        staffingRecord({ H1C2: { encId: 'E1' } }),
        '2026-07-10',
        staffingDeps({
          tensCatalog: ['Jimena Yáñez'],
          fetchHistoryScales: vi.fn().mockResolvedValue({
            events: [],
            nursingActivity: [
              {
                author: 'Jimena Yañez',
                role: 'Paramédico',
                recordedAt: '2026-07-10T17:20:00',
                source: 'vital-signs',
              },
            ],
          }),
        })
      );

      expect(summary.staffingProposal?.tensDay?.names).toEqual(['Jimena Yáñez']);
      expect(summary.staffingProposal?.tensDay?.candidates[0]).toMatchObject({
        records: 1,
        catalogMatched: true,
      });
    });

    it('preserves an ambiguity-only staffing result for human review', async () => {
      const fetchHistoryScales = vi.fn().mockImplementation(async (encId: string) => ({
        events: [],
        nursingActivity: ['Ana Pérez', 'Berta Soto', 'Carla Rojas'].map((author, index) => ({
          author,
          role: 'Enfermera(o)',
          recordedAt: `2026-07-10T${12 + index}:15:00`,
          source: 'evolution',
          encounterId: encId,
        })),
      }));

      const summary = await runClinicalFill(
        staffingRecord({ H1C2: { encId: 'E1' }, H2C1: { encId: 'E2' } }),
        '2026-07-10',
        staffingDeps({ fetchHistoryScales })
      );

      expect(summary.staffingProposal?.day.names).toEqual([]);
      expect(summary.staffingProposal?.day.ambiguous).toBe(true);
      expect(summary.staffingProposal?.day.candidates).toHaveLength(3);
    });
  });
});

describe('clinicalFillRunner.performance', () => {
  const SCALE_EVENT = {
    publishDatetime: '2026-07-10T10:00:00',
    evaluationInstrumentsResume: [
      { FORM_NAME: 'Escala de riesgo UPP (Braden)', LABEL: 'Puntaje', VALUE: '17' },
    ],
  };

  const record = (patientCount: number): DailyRecord =>
    asStoredDailyRecordShape({
      date: '2026-07-10',
      beds: Object.fromEntries(
        Array.from({ length: patientCount }, (_, index) => {
          const position = index + 1;
          return [
            `R${position}`,
            {
              bedId: `R${position}`,
              patientName: `Paciente ${position}`,
              clinicalEpisodeId: `E${position}`,
              devices: [],
            },
          ];
        })
      ),
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '',
    });

  const deps = (overrides: Partial<ClinicalFillDeps> = {}): ClinicalFillDeps => ({
    fetchDeviceReport: vi.fn().mockResolvedValue({ base64: '' }),
    extractDeviceItems: vi.fn().mockResolvedValue([]),
    fetchHistoryScales: vi.fn().mockResolvedValue({ events: [SCALE_EVENT] }),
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

  describe('runClinicalFill performance pipeline', () => {
    afterEach(() => {
      vi.restoreAllMocks();
      logger.clearEntries();
    });

    it('starts devices, history and forms together so slow source waits are not additive', async () => {
      let releaseDevice: ((value: { base64: string }) => void) | undefined;
      const fetchDeviceReport = vi.fn(
        () =>
          new Promise<{ base64: string }>(resolve => {
            releaseDevice = resolve;
          })
      );
      const fetchHistoryScales = vi.fn().mockResolvedValue({ events: [] });
      const fetchScalesForms = vi.fn().mockResolvedValue({ forms: [] });
      const dependencies = deps({ fetchDeviceReport, fetchHistoryScales, fetchScalesForms });

      const pending = runClinicalFill(record(1), '2026-07-10', dependencies);

      await vi.waitFor(() => {
        expect(fetchDeviceReport).toHaveBeenCalledTimes(1);
        expect(fetchHistoryScales).toHaveBeenCalledTimes(1);
        expect(fetchHistoryScales).toHaveBeenCalledWith('E1', '2026-07-10', {
          lookbackDays: 14,
        });
        expect(fetchScalesForms).toHaveBeenCalledTimes(1);
      });
      releaseDevice?.({ base64: '' });

      await expect(pending).resolves.toMatchObject({ total: 1, errors: [] });
    });

    it('reports aggregate stage and request metrics without patient identifiers', async () => {
      let clock = 0;
      const summary = await runClinicalFill(
        record(1),
        '2026-07-10',
        deps({ monotonicNow: () => (clock += 10) })
      );

      expect(summary.performance).toMatchObject({
        stagesMs: {
          clinicalReads: expect.any(Number),
          writeQueueWait: expect.any(Number),
          persistence: expect.any(Number),
        },
        counters: {
          requests: 4,
          cacheHits: 0,
          patches: 1,
          retries: 0,
          timeouts: 0,
        },
      });
      expect(summary.performance?.stagesMs.clinicalReads).toBeGreaterThan(0);
      expect(summary.performance?.stagesMs.writeQueueWait).toBeGreaterThan(0);
      expect(summary.performance?.stagesMs.persistence).toBeGreaterThan(0);
      expect(JSON.stringify(summary.performance)).not.toMatch(/Paciente 1|E1|R1|rut|encounter/i);
    });

    it('counts source timeouts as sanitized aggregates (incluye el reintento único)', async () => {
      const fetchDeviceReport = vi
        .fn()
        .mockResolvedValue({ base64: '', error: 'Tiempo de espera agotado leyendo PDF.' });
      const summary = await runClinicalFill(record(1), '2026-07-10', deps({ fetchDeviceReport }));

      // La lectura fallida se reintenta UNA vez: dos intentos, dos timeouts, un retry.
      expect(fetchDeviceReport).toHaveBeenCalledTimes(2);
      expect(summary.performance?.counters.timeouts).toBe(2);
      expect(summary.performance?.counters.retries).toBe(1);
      expect(summary.performance).not.toHaveProperty('errors');
    });

    it('una lectura que falla y luego responde queda completa sin error de paciente', async () => {
      const fetchDeviceReport = vi
        .fn()
        .mockResolvedValueOnce({ base64: '', error: 'Tiempo de espera agotado leyendo PDF.' })
        .mockResolvedValue({ entries: [], base64: '', source: 'json' });
      const summary = await runClinicalFill(record(1), '2026-07-10', deps({ fetchDeviceReport }));

      expect(fetchDeviceReport).toHaveBeenCalledTimes(2);
      expect(summary.errors.filter(e => e.source === 'devices')).toEqual([]);
    });

    it('counts one timed-out request once even when it affects multiple clinical sources', async () => {
      const summary = await runClinicalFill(
        record(1),
        '2026-07-10',
        deps({
          fetchScalesForms: vi.fn().mockResolvedValue({
            forms: [],
            error: 'Tiempo de espera agotado leyendo formularios.',
          }),
        })
      );

      expect(summary.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ source: 'scales' }),
          expect.objectContaining({ source: 'vitals' }),
        ])
      );
      expect(summary.performance?.counters.timeouts).toBe(1);
    });

    it('records zero-valued clinical stages when no patient needs enrichment', async () => {
      const summary = await runClinicalFill(record(0), '2026-07-10', deps());

      expect(summary.performance).toEqual({
        stagesMs: { clinicalReads: 0, writeQueueWait: 0, persistence: 0 },
        counters: { requests: 0, cacheHits: 0, patches: 0, retries: 0, timeouts: 0 },
      });
    });

    it('preserves a zero-millisecond scoped stage when persistence was observed', async () => {
      const applyBatch = vi.fn().mockResolvedValue({
        patientWrites: 1,
        historySnapshots: 1,
        persistence: {
          scope: 'current' as const,
          callableAttempts: 1,
          clientRetries: 0,
          transactionRetries: 0,
        },
      });

      const summary = await runClinicalFill(
        record(1),
        '2026-07-10',
        deps({
          monotonicNow: () => 0,
          persistBatch: applyBatch,
        })
      );

      expect(summary.performance).toMatchObject({
        stagesMs: { persistence: 0, currentClinicalPersistence: 0 },
        persistenceTrace: { current: { callableAttempts: 1 } },
      });
      expect(summary.performance?.stagesMs).not.toHaveProperty('historicalCudyrPersistence');
    });

    it('starts the next patient read as soon as a slot is free without waiting for a slow write', async () => {
      let releaseWrite: (() => void) | undefined;
      const writeBarrier = new Promise<void>(resolve => {
        releaseWrite = resolve;
      });
      const fetchScalesForms = vi.fn().mockResolvedValue({ forms: [] });
      const applyPatch = vi.fn(() => writeBarrier);
      const dependencies = deps({ fetchScalesForms, applyPatch });

      const pending = runClinicalFill(record(5), '2026-07-10', dependencies);

      await vi.waitFor(() => {
        expect(applyPatch).toHaveBeenCalledTimes(1);
        expect(fetchScalesForms).toHaveBeenCalledTimes(5);
      });
      releaseWrite?.();

      await expect(pending).resolves.toMatchObject({ total: 5, patched: 5, errors: [] });
      expect(applyPatch).toHaveBeenCalledTimes(5);
    });

    it('persists all prepared patients through one optional transactional batch', async () => {
      const applyBatch = vi.fn().mockResolvedValue({
        patientWrites: 1,
        historySnapshots: 1,
        retries: 1,
      });
      const dependencies = deps({ persistBatch: applyBatch });

      const summary = await runClinicalFill(record(5), '2026-07-10', dependencies);

      expect(applyBatch).toHaveBeenCalledTimes(1);
      expect(applyBatch.mock.calls[0]?.[0]).toHaveLength(5);
      expect(dependencies.applyPatch).not.toHaveBeenCalled();
      expect(summary).toMatchObject({
        total: 5,
        patched: 5,
        errors: [],
        incremental: {
          patientWrites: 1,
          historySnapshots: 1,
        },
        performance: {
          counters: { cacheHits: 4, patches: 1, retries: 1 },
        },
      });
    });

    it('counts a failed transactional retry in aggregate performance', async () => {
      const failure = Object.assign(new Error('backend no disponible'), {
        clinicalBatchRetries: 1,
      });
      const applyBatch = vi.fn().mockRejectedValue(failure);

      const summary = await runClinicalFill(
        record(2),
        '2026-07-10',
        deps({ persistBatch: applyBatch })
      );

      expect(summary).toMatchObject({
        total: 2,
        patched: 0,
        performance: {
          counters: { retries: 1 },
        },
      });
      expect(summary.performance).not.toHaveProperty('persistenceTrace');
      expect(summary.errors).toHaveLength(2);
    });

    it('bounds each source independently so slow PDFs do not block history or forms', async () => {
      const releaseReads: Array<() => void> = [];
      const fetchDeviceReport = vi.fn(
        () =>
          new Promise<{ base64: string }>(resolve => {
            releaseReads.push(() => resolve({ base64: '' }));
          })
      );
      const fetchHistoryScales = vi.fn().mockResolvedValue({ events: [] });
      const fetchScalesForms = vi.fn().mockResolvedValue({ forms: [] });
      const dependencies = deps({ fetchDeviceReport, fetchHistoryScales, fetchScalesForms });

      const pending = runClinicalFill(record(5), '2026-07-10', dependencies);

      await vi.waitFor(() => expect(fetchDeviceReport).toHaveBeenCalledTimes(4));
      expect(releaseReads).toHaveLength(4);
      await vi.waitFor(() => {
        expect(fetchHistoryScales).toHaveBeenCalledTimes(5);
        expect(fetchScalesForms).toHaveBeenCalledTimes(5);
      });
      releaseReads[0]();
      await vi.waitFor(() => expect(fetchDeviceReport).toHaveBeenCalledTimes(5));
      releaseReads.slice(1).forEach(release => release());

      await expect(pending).resolves.toMatchObject({ total: 5, errors: [] });
      // CUDYR is one shared bulk promise for the whole census, never a request per patient.
      expect(dependencies.fetchCudyrCategories).toHaveBeenCalledTimes(1);
    });
  });
});
