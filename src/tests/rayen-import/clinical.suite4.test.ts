import { runClinicalFill } from './support/batchClinicalFill';
import type { ClinicalFillDeps } from './support/batchClinicalFill';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { RayenClinicalEnrichmentBatchPayload } from '@/features/rayen-import/bridge/rayenClinicalEnrichmentBatchClient';
import type { ClinicalFillPatchOperation } from '@/features/rayen-import/clinicalFillRunner';
import type { RayenPatientClinicalBundle } from '@/features/rayen-import/contracts/patientClinicalBundle';
import { buildClinicalPatientPatch } from '@/features/rayen-import/domain/clinicalPatientPatch';
import { applyClinicalEnrichmentBatch } from '@/features/rayen-import/hooks/applyClinicalEnrichmentBatch';
import { prepareClinicalEnrichmentBatchPayload } from '@/features/rayen-import/hooks/clinicalEnrichmentBatchPayload';
import { buildInitializedDayRecord } from '@/services/repositories/dailyRecordInitializationSupport';
import { docToRecord } from '@/services/storage/firestore/firestoreShared';
import { asStoredDailyRecordShape, DataFactory } from '@/tests/factories/DataFactory';
import type { PatientData } from '@/types/domain/patient';
import type { PatientVitalSigns } from '@/types/domain/vitalSigns';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('clinicalEnrichmentBatchPayload', () => {
  const record = asStoredDailyRecordShape({
    date: '2026-07-28',
    lastUpdated: '2026-07-28T10:00:00.000Z',
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    meta: { revision: 7 },
  });

  const prepare = (operations: ClinicalFillPatchOperation[]) =>
    prepareClinicalEnrichmentBatchPayload({
      record,
      runId: 'run-payload',
      mutationId: 'mutation-payload',
      operations,
    });

  describe('clinicalEnrichmentBatchPayload', () => {
    it('includes a numeric base revision', () => {
      const { payload } = prepare([
        {
          target: {
            censusDate: record.date,
            bedId: 'H2C1',
            clinicalEpisodeId: 'episode-1',
          },
          patch: { 'beds.H2C1.vitalSigns': { systolic: 120 } },
          clinicalFieldCount: 1,
        },
      ]);

      expect(payload).toMatchObject({ baseRevision: 7 });
    });

    it('omits baseRevision when the record revision is null', () => {
      const recordWithoutRevision = asStoredDailyRecordShape({
        ...record,
        meta: { revision: null },
      });
      const { payload } = prepareClinicalEnrichmentBatchPayload({
        record: recordWithoutRevision,
        runId: 'run-payload',
        mutationId: 'mutation-payload',
        operations: [
          {
            target: {
              censusDate: record.date,
              bedId: 'H2C1',
              clinicalEpisodeId: 'episode-1',
            },
            patch: { 'beds.H2C1.vitalSigns': { systolic: 120 } },
            clinicalFieldCount: 1,
          },
        ],
      });

      expect(payload).not.toHaveProperty('baseRevision');
    });

    it('keeps a checkpoint-only update inside the transactional fast path', () => {
      const { payload, evidence } = prepare([
        {
          target: {
            censusDate: record.date,
            bedId: 'H2C1',
            clinicalEpisodeId: 'episode-1',
          },
          patch: {
            'beds.H2C1.clinicalSyncCheckpoint': { version: 1, sources: { vitals: {} } },
          },
          clinicalFieldCount: 0,
          checkpointChanged: true,
        },
      ]);

      expect(payload).toMatchObject({
        fieldContractVersion: 2,
        patches: [],
        checkpoints: [
          {
            bedId: 'H2C1',
            clinicalEpisodeId: 'episode-1',
            checkpoint: { version: 1, sources: { vitals: {} } },
          },
        ],
      });
      expect(evidence).toMatchObject({
        clinicalTargets: 0,
        checkpointTargets: 1,
        checkpointOnlyTargets: 1,
        requestedFields: 1,
      });
    });

    it('separates clinical and checkpoint sections for an RN crib target', () => {
      const { payload, evidence } = prepare([
        {
          target: {
            censusDate: record.date,
            bedId: 'H4C1',
            clinicalEpisodeId: 'episode-rn-1',
            clinicalCrib: true,
          },
          patch: {
            'beds.H4C1.clinicalCrib.vitalSigns': { systolic: 72 },
            'beds.H4C1.clinicalCrib.clinicalSyncCheckpoint': { version: 1, sources: {} },
          },
          clinicalFieldCount: 1,
          checkpointChanged: true,
        },
      ]);

      expect(payload?.patches).toEqual([
        expect.objectContaining({
          bedId: 'H4C1',
          clinicalEpisodeId: 'episode-rn-1',
          clinicalCrib: true,
          fields: { vitalSigns: { systolic: 72 } },
        }),
      ]);
      expect(payload?.checkpoints).toEqual([
        expect.objectContaining({
          bedId: 'H4C1',
          clinicalCrib: true,
          checkpoint: { version: 1, sources: {} },
        }),
      ]);
      expect(evidence).toMatchObject({ clinicalTargets: 1, checkpointOnlyTargets: 0 });
    });

    it('does not create a callable payload when there is no effective operation', () => {
      const { payload, evidence } = prepare([]);

      expect(payload).toBeNull();
      expect(evidence).toMatchObject({
        clinicalTargets: 0,
        checkpointTargets: 0,
        requestedFields: 0,
      });
    });
  });
});

describe('clinicalEnrichmentBatchRollingCompatibility', () => {
  const record = asStoredDailyRecordShape({
    date: '2026-07-28',
    lastUpdated: '2026-07-28T10:00:00.000Z',
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    meta: { revision: 7 },
  });

  describe('clinical enrichment rolling compatibility', () => {
    it('routes checkpoint-only writes through the deployed callable without clinical history', async () => {
      const operation: ClinicalFillPatchOperation = {
        target: {
          censusDate: record.date,
          bedId: 'H2C1',
          clinicalEpisodeId: 'episode-1',
        },
        patch: {
          'beds.H2C1.clinicalSyncCheckpoint': { version: 2, sources: { vitalSigns: 'cursor-2' } },
        },
        clinicalFieldCount: 0,
        checkpointChanged: true,
      };
      const invoke = vi.fn(async (payload: RayenClinicalEnrichmentBatchPayload) => ({
        success: true,
        authorityStatus: 'ok' as const,
        date: payload.date,
        mode: payload.mode,
        targetCount: 1,
        fieldCount: 1,
        resultParity: 'matched' as const,
        patientWrites: 1,
        historySnapshots: 0,
      }));

      const applyPatch = vi.fn().mockResolvedValue(undefined);
      const result = await applyClinicalEnrichmentBatch({
        record,
        runId: 'run-checkpoint-only',
        operations: [operation],
        refreshRecord: vi.fn().mockResolvedValue(record),
        invoke,
        createMutationId: () => 'mutation-fixed',
      });

      expect(invoke).toHaveBeenCalledWith(
        expect.objectContaining({
          patches: [],
          checkpoints: [
            expect.objectContaining({
              bedId: 'H2C1',
              checkpoint: expect.objectContaining({ version: 2 }),
            }),
          ],
        })
      );
      expect(applyPatch).not.toHaveBeenCalled();
      expect(result).toMatchObject({ patientWrites: 1, historySnapshots: 0 });
    });
  });
});

describe('clinicalFieldCanonicalization', () => {
  const vital = (sourceEventId: string, heartRate: number): PatientVitalSigns => ({
    sourceEventId,
    recordedDate: '2026-07-10',
    recordedAt: `2026-07-10 0${sourceEventId}:00`,
    systolic: null,
    diastolic: null,
    heartRate,
    spo2: null,
    temperature: null,
    respiratoryRate: null,
    painEva: null,
    hgt: null,
    insulinUnits: null,
    insulinQuadrant: null,
    observations: null,
    author: '',
    authorRole: '',
  });

  const score = (encounterEventId: number) => ({
    code: 'BRADEN' as const,
    name: 'Braden',
    encounterEventId,
    total: 17,
    severity: 'Riesgo bajo',
    recordedDate: '2026-07-10',
    recordedAt: `2026-07-10T08:00:0${encounterEventId}`,
  });

  describe('clinical field canonicalization', () => {
    it('ignores collection ordering without hiding a real clinical correction', () => {
      const olderVital = vital('1', 70);
      const newerVital = vital('2', 80);
      const patient = {
        devices: ['VVP', 'CUP'],
        vitalSigns: newerVital,
        vitalSignsHistory: [newerVital, olderVital],
        evaluationScores: { history: [score(2), score(1)] },
      } as unknown as PatientData;
      const reordered = {
        ...patient,
        devices: ['CUP', 'VVP'],
        vitalSignsHistory: [olderVital, newerVital],
        evaluationScores: { history: [score(1), score(2)] },
      } as unknown as PatientData;

      expect(buildClinicalPatientPatch(patient, reordered, 'H1C2', false).patch).toEqual({});

      const corrected = {
        ...reordered,
        vitalSigns: { ...newerVital, heartRate: 84 },
      } as PatientData;
      expect(buildClinicalPatientPatch(patient, corrected, 'H1C2', false).patch).toHaveProperty(
        'beds.H1C2.vitalSigns'
      );
    });
    it('sends Eloísa alerts only when a note changes, not when the read reorders them', () => {
      const first = { id: 'a-1', text: 'Nota sintética uno', recordedAt: '2026-07-09T10:00' };
      const second = { id: 'a-2', text: 'Nota sintética dos', recordedAt: '2026-07-10T09:30' };
      const withAlerts = (clinicalAlerts?: PatientData['clinicalAlerts']) =>
        ({ clinicalAlerts }) as PatientData;
      const patient = withAlerts([second, first]);

      expect(
        buildClinicalPatientPatch(patient, withAlerts([first, second]), 'H1C2', false).patch
      ).toEqual({});
      expect(buildClinicalPatientPatch(withAlerts(), withAlerts([]), 'H1C2', false).patch).toEqual(
        {}
      );
      expect(buildClinicalPatientPatch(patient, withAlerts([second]), 'H1C2', false).patch).toEqual(
        {
          'beds.H1C2.clinicalAlerts': [second],
        }
      );
    });
    it('ignores a reorder even when distinct readings tie in locale collation', () => {
      const a = { ...vital('1', 70), observations: 'Café' };
      const b = { ...a, observations: 'Cafe\u0301' };
      const patient = { vitalSignsHistory: [a, b] } as PatientData;
      const changes = (vitalSignsHistory: PatientData['vitalSignsHistory']) =>
        buildClinicalPatientPatch(patient, { vitalSignsHistory } as PatientData, 'R1', false)
          .clinicalFieldCount;

      expect(changes([b, a])).toBe(0);
      expect(changes([a, a])).toBe(1);
      expect(changes([a])).toBe(1);
      expect(changes([b, { ...a, heartRate: 0 }])).toBe(1);
    });

    it('does not resend nullable vital fields after the authoritative Firestore hydration', () => {
      const reading = vital('2', 80);
      const source = DataFactory.createMockDailyRecord('2026-07-10', {
        beds: {
          H1C2: {
            ...createEmptyPatient('H1C2'),
            patientName: 'Paciente sintético',
            devices: [],
            vitalSigns: reading,
            vitalSignsHistory: [reading],
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
        lastUpdated: '',
      });
      const hydrated = docToRecord(JSON.parse(JSON.stringify(source)), source.date).beds.H1C2;
      expect(hydrated.vitalSigns?.hgt).toBeUndefined();
      const incoming = { ...hydrated, vitalSigns: reading, vitalSignsHistory: [reading] };
      expect(buildClinicalPatientPatch(hydrated, incoming, 'H1C2', false).patch).toEqual({});

      for (const heartRate of [0, null]) {
        const corrected = { ...reading, heartRate };
        expect(
          Object.keys(
            buildClinicalPatientPatch(
              hydrated,
              {
                ...incoming,
                vitalSigns: corrected,
                vitalSignsHistory: [corrected],
              },
              'H1C2',
              false
            ).patch
          )
        ).toEqual(['beds.H1C2.vitalSigns', 'beds.H1C2.vitalSignsHistory']);
      }
      expect(
        buildClinicalPatientPatch(
          hydrated,
          {
            ...incoming,
            vitalSigns: undefined,
            vitalSignsHistory: [],
          },
          'H1C2',
          false
        ).clinicalFieldCount
      ).toBe(2);
    });
  });
});

describe('clinicalFillBundleFailureBudget', () => {
  const DAY = '2026-09-21';
  const READ_MS = 25;
  const FAILED_EPISODE = 'synthetic-episode-0';

  const census = (count: number) => ({
    ...buildInitializedDayRecord(DAY, null),
    beds: Object.fromEntries(
      Array.from({ length: count }, (_, index) => {
        const bedId = `SYNTHETIC-${index}`;
        return [
          bedId,
          {
            ...createEmptyPatient(bedId),
            patientName: `Paciente sintético ${index}`,
            clinicalEpisodeId: `synthetic-episode-${index}`,
          },
        ];
      })
    ),
  });

  const expectedEpisodes = (count: number) =>
    Array.from({ length: count }, (_, index) => `synthetic-episode-${index}`).sort();

  const makeDependencies = (persistentFailure: boolean) => {
    let activeBundles = 0;
    let activeReads = 0;
    let bundlePeak = 0;
    let totalPeak = 0;
    const wait = async (source: 'bundle' | 'devices'): Promise<void> => {
      activeReads += 1;
      if (source === 'bundle') activeBundles += 1;
      bundlePeak = Math.max(bundlePeak, activeBundles);
      totalPeak = Math.max(totalPeak, activeReads);
      await new Promise<void>(resolve => setTimeout(resolve, READ_MS));
      activeReads -= 1;
      if (source === 'bundle') activeBundles -= 1;
    };
    const completeBundle = (): RayenPatientClinicalBundle => ({
      devices: { base64: '', source: 'json', entries: [] },
      history: { events: [], nursingActivity: [] },
      forms: { forms: [] },
    });
    const fetchPatientClinicalBundle = vi.fn(async (episodeId: string) => {
      await wait('bundle');
      const result = completeBundle();
      return episodeId === FAILED_EPISODE
        ? { ...result, devices: { ...result.devices, error: 'timeout sintético de dispositivos' } }
        : result;
    });
    const fetchDeviceReport = vi.fn(async (episodeId: string) => {
      await wait('devices');
      return persistentFailure && episodeId === FAILED_EPISODE
        ? { base64: '', error: 'timeout sintético persistente de dispositivos' }
        : { base64: '', source: 'json' as const, entries: [] };
    });
    const deps: ClinicalFillDeps = {
      fetchPatientClinicalBundle,
      fetchDeviceReport,
      extractDeviceItems: vi.fn().mockResolvedValue([]),
      fetchHistoryScales: vi.fn().mockResolvedValue({ events: [], nursingActivity: [] }),
      fetchScalesForms: vi.fn().mockResolvedValue({ forms: [] }),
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
    return {
      deps,
      observedConcurrency: () => ({ activeBundles, activeReads, bundlePeak, totalPeak }),
    };
  };

  const expectIsolatedReads = (deps: ClinicalFillDeps, count: number) => {
    expect(deps.fetchPatientClinicalBundle).toHaveBeenCalledTimes(count);
    expect(
      vi
        .mocked(deps.fetchPatientClinicalBundle!)
        .mock.calls.map(([episodeId]) => episodeId)
        .sort()
    ).toEqual(expectedEpisodes(count));
    expect(deps.fetchDeviceReport).toHaveBeenCalledTimes(1);
    expect(deps.fetchDeviceReport).toHaveBeenCalledWith(FAILED_EPISODE, DAY);
    expect(deps.fetchHistoryScales).not.toHaveBeenCalled();
    expect(deps.fetchScalesForms).not.toHaveBeenCalled();
    expect(deps.fetchCudyrCategories).toHaveBeenCalledTimes(1);
  };

  const expectSettledConcurrency = (
    observedConcurrency: () => {
      activeBundles: number;
      activeReads: number;
      bundlePeak: number;
      totalPeak: number;
    }
  ) => {
    const observed = observedConcurrency();
    expect(observed.bundlePeak).toBeGreaterThan(1);
    expect(observed.bundlePeak).toBeLessThanOrEqual(4);
    expect(observed.totalPeak).toBeLessThanOrEqual(5);
    expect(observed.activeBundles).toBe(0);
    expect(observed.activeReads).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  };

  describe('clinical bundle section failure budgets', () => {
    afterEach(() => vi.useRealTimers());

    it.each([13, 30])(
      'retries only the failed device section once across %i bundled patients',
      async count => {
        vi.useFakeTimers({ loopLimit: 200 });
        const { deps, observedConcurrency } = makeDependencies(false);
        const onProgress = vi.fn();

        const pending = runClinicalFill(census(count), DAY, deps, onProgress);
        await vi.runAllTimersAsync();
        const summary = await pending;

        expect(summary).toMatchObject({ total: count, errors: [] });
        expect(summary.performance?.counters).toMatchObject({ requests: count + 2, retries: 1 });
        expect(onProgress).toHaveBeenCalledTimes(count);
        expect(onProgress).toHaveBeenLastCalledWith({ done: count, total: count });
        expectIsolatedReads(deps, count);
        expectSettledConcurrency(observedConcurrency);
      }
    );

    it.each([13, 30])(
      'reports only the affected patient and source after a persistent failure in %i bundles',
      async count => {
        vi.useFakeTimers({ loopLimit: 200 });
        const { deps, observedConcurrency } = makeDependencies(true);
        const onProgress = vi.fn();

        const pending = runClinicalFill(census(count), DAY, deps, onProgress);
        await vi.runAllTimersAsync();
        const summary = await pending;

        expect(summary.total).toBe(count);
        expect(summary.errors).toEqual([
          expect.objectContaining({
            bedId: 'SYNTHETIC-0',
            clinicalEpisodeId: FAILED_EPISODE,
            source: 'devices',
            message: 'timeout sintético persistente de dispositivos',
          }),
        ]);
        expect(summary.performance?.counters).toMatchObject({ requests: count + 2, retries: 1 });
        expect(onProgress).toHaveBeenCalledTimes(count);
        expect(onProgress).toHaveBeenLastCalledWith({ done: count, total: count });
        expectIsolatedReads(deps, count);
        expectSettledConcurrency(observedConcurrency);
      }
    );
  });
});
