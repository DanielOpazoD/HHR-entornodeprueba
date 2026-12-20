import { historicalDay, now, patient, reportBytes } from './dailyCudyrRecovery.fixtures';
import { runClinicalFill } from './support/batchClinicalFill';
import type { ClinicalFillDeps } from './support/batchClinicalFill';
import { presentRayenCoverageIssue } from '@/features/rayen-import/components/rayenSyncPresentation';
import { captureClinicalCudyrSource } from '@/features/rayen-import/domain/clinicalCudyrPreflight';
import type { ClinicalCudyrSource } from '@/features/rayen-import/domain/clinicalCudyrPreflight';
import { buildCudyrCaptureParts } from '@/features/rayen-import/domain/cudyrCapturePlan';
import {
  CUDYR_ARCHIVE_CONCURRENCY,
  persistCudyrSyncCapture,
} from '@/features/rayen-import/domain/persistCudyrSyncCapture';
import { createDailyCudyrRecoveryReader } from '@/features/rayen-import/workflow/dailyCudyrRecoveryReader';
import {
  captureCudyrMonthlyReport,
  cudyrMonthlyReportPorts,
} from '@/services/cudyr/cudyrMonthlyReportCapture';
import { parseCudyrSupplementBinary } from '@/services/cudyr/cudyrSupplementBinary';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import { describe, expect, it, vi } from 'vitest';

describe('cudyrSyncArchive', () => {
  const history = [
    {
      id: 'event-test',
      category: 'C2',
      recordedAt: '2026-10-03T03:00:00-05:00',
      authorId: 'professional-test',
      author: 'Profesional sintético',
      sourceVersion: 'opaque-1',
      isDeleted: true,
    },
  ];
  const source: ClinicalCudyrSource = {
    historyAvailable: true,
    observedEpisodeIds: ['episode-test'],
    metadataStatus: 'complete',
    map: new Map([
      [
        'episode-test',
        {
          encId: 'episode-test',
          crdValue: '',
          crdDateTime: '',
          source: 'gestion_camas',
          history: [],
          observations: history,
          metadataComplete: true,
        },
      ],
    ]),
  };
  const input = {
    authorityDate: '2026-10-06',
    censusDate: '2026-10-06',
    runId: 'run-test',
    captureId: '00000000-0000-4000-8000-000000000001',
    observedAt: '2026-10-06T20:00:00.000Z',
    clinicalEpisodeId: 'episode-test',
    source,
  };

  describe('ordinary sync permanent CUDYR archive', () => {
    it('archives an old source version and its tombstone without changing attribution', () => {
      const [part] = buildCudyrCaptureParts(input);
      expect(part.evaluations).toEqual([
        {
          ...history[0],
          id: undefined,
          sourceEvaluationId: 'event-test',
          source: 'gestion_camas',
          clinicalEpisodeId: 'episode-test',
        },
      ]);
      expect(part.capture).toMatchObject({
        status: 'observed',
        sourceRunId: 'run-test',
        totalParts: 1,
      });
    });

    it('distinguishes an observed empty history from a missing episode and unavailable source', () => {
      const status = (next: ClinicalCudyrSource) =>
        buildCudyrCaptureParts({ ...input, source: next })[0].capture?.status;
      expect(status({ ...source, map: new Map() })).toBe('observed');
      expect(status({ ...source, map: new Map(), observedEpisodeIds: [] })).toBe('not_observed');
      expect(status({ ...source, historyAvailable: false })).toBe('unavailable');
    });

    it('splits history into complete numbered parts without truncating or inventing source IDs', () => {
      const entries = Array.from({ length: 65 }, (_, index) => ({
        ...history[0],
        id: `event-${index}`,
      }));
      const row = { ...source.map.get('episode-test')!, observations: entries };
      const parts = buildCudyrCaptureParts({
        ...input,
        source: { ...source, map: new Map([['episode-test', row]]) },
      });
      expect(parts.map(part => part.evaluations.length)).toEqual([32, 32, 1]);
      expect(parts.map(part => part.capture?.part)).toEqual([0, 1, 2]);
      expect(
        parts.every(part => part.capture?.totalEvaluations === 65 && part.capture.totalParts === 3)
      ).toBe(true);
    });

    it('keeps queued writes visibly incomplete instead of declaring remote persistence', async () => {
      const errors = await persistCudyrSyncCapture({
        ...input,
        episodes: ['episode-test'],
        write: vi.fn().mockResolvedValue('queued'),
      });
      expect(errors).toMatchObject([
        { clinicalEpisodeId: 'episode-test', source: 'cudyr', reason: 'historical_archive_failed' },
      ]);
      expect(errors[0].message).toContain('pendiente de confirmación');
    });

    it('archives episodes with bounded concurrency of 6 to avoid serializing closeWait', async () => {
      const episodes = Array.from({ length: 10 }, (_, index) => `episode-${index + 1}`);
      let inFlight = 0;
      let maxInFlight = 0;
      const releases: Array<() => void> = [];
      const write = vi.fn(
        () =>
          new Promise<'persisted'>(resolve => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            releases.push(() => {
              inFlight -= 1;
              resolve('persisted');
            });
          })
      );

      const pending = persistCudyrSyncCapture({
        ...input,
        episodes,
        source: { ...source, observedEpisodeIds: episodes },
        write,
      });

      await vi.waitFor(() => expect(inFlight).toBe(CUDYR_ARCHIVE_CONCURRENCY));
      expect(CUDYR_ARCHIVE_CONCURRENCY).toBe(6);
      expect(maxInFlight).toBe(6);

      let released = 0;
      while (released < episodes.length) {
        await vi.waitFor(() => expect(releases.length).toBeGreaterThan(0));
        const batch = releases.splice(0, releases.length);
        released += batch.length;
        batch.forEach(release => release());
      }

      expect(await pending).toEqual([]);
      expect(write).toHaveBeenCalledTimes(10);
      expect(maxInFlight).toBe(6);
    });

    it('captures during sync even when only an egreso remains, with one shared source fetch', async () => {
      const archiveCudyrCapture = vi.fn().mockResolvedValue('persisted');
      const fetchCudyrCategories = vi.fn().mockResolvedValue({
        items: [...source.map.values()],
        source: 'gestion_camas',
        historyAvailable: true,
        observedEpisodeIds: source.observedEpisodeIds,
        metadataStatus: 'complete',
      });
      const deps: ClinicalFillDeps = {
        diagnosticRunId: input.runId,
        fetchCudyrCategories,
        archiveCudyrCapture,
        now: () => new Date(input.observedAt),
        createId: () => input.captureId,
        fetchDeviceReport: vi.fn(),
        extractDeviceItems: vi.fn(),
        fetchHistoryScales: vi.fn(),
        fetchScalesForms: vi.fn(),
        applyPatch: vi.fn(),
      };
      const record = asStoredDailyRecordShape({
        date: input.censusDate,
        beds: {},
        discharges: [{ originalData: { clinicalEpisodeId: 'episode-test' } }],
        transfers: [],
        cma: [],
      });
      const before = structuredClone(record);
      const result = await runClinicalFill(record, input.censusDate, deps);
      expect(result.errors).toEqual([]);
      expect(fetchCudyrCategories).toHaveBeenCalledOnce();
      expect(archiveCudyrCapture).toHaveBeenCalledWith(
        expect.objectContaining({ evaluations: [expect.objectContaining({ isDeleted: true })] })
      );
      expect(deps.applyPatch).not.toHaveBeenCalled();
      expect(record).toEqual(before);
    });

    it.each(['failed', 'unavailable', 'partial'])(
      'reports %s source exactly once when only an egreso remains',
      async mode => {
        const fetchCudyrCategories = vi.fn().mockImplementation(async () => {
          if (mode === 'failed') throw new Error('Source unavailable');
          return {
            items: [],
            source: 'gestion_camas',
            historyAvailable: mode !== 'unavailable',
            observedEpisodeIds: ['episode-test'],
            metadataStatus: mode === 'partial' ? 'partial' : 'complete',
          };
        });
        const archiveCudyrCapture = vi.fn().mockResolvedValue('persisted');
        const deps: ClinicalFillDeps = {
          diagnosticRunId: input.runId,
          fetchCudyrCategories,
          archiveCudyrCapture,
          now: () => new Date(input.observedAt),
          createId: () => input.captureId,
          fetchDeviceReport: vi.fn(),
          extractDeviceItems: vi.fn(),
          fetchHistoryScales: vi.fn(),
          fetchScalesForms: vi.fn(),
          applyPatch: vi.fn(),
        };
        const record = asStoredDailyRecordShape({
          date: input.censusDate,
          beds: {},
          discharges: [{ originalData: { clinicalEpisodeId: 'episode-test' } }],
          transfers: [],
          cma: [],
        });
        const result = await runClinicalFill(record, input.censusDate, deps);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0].source).toBe('cudyr');
        expect(archiveCudyrCapture).toHaveBeenCalledOnce();
        expect(deps.applyPatch).not.toHaveBeenCalled();
      }
    );
  });

  describe('archive metadata warnings in compatible sync modes', () => {
    it('requires complete provenance only when permanent capture is enabled', async () => {
      const fetch = async () => ({
        items: [],
        source: 'gestion_camas' as const,
        historyAvailable: true,
        metadataStatus: 'partial' as const,
      });
      const dependencies = {
        fetch,
        trackRequest: <T>(operation: () => Promise<T>) => operation(),
        recordTimeout: vi.fn(),
      };
      expect((await captureClinicalCudyrSource(dependencies)).unavailableError).toBeUndefined();
      expect(
        (await captureClinicalCudyrSource({ ...dependencies, requireCompleteMetadata: true }))
          .unavailableError?.message
      ).toContain('incompleta');
    });
  });

  it('carries source placement evidence unchanged in every archived part', () => {
    const sourcePlacements = [
      {
        clinicalEpisodeId: 'episode-test',
        sourceMappingId: 'mapping',
        sourceBedId: 'bed',
        sourceBedLabel: 'CH1C1',
        sourceDepartmentId: 'department',
        sourceDepartmentLabel: 'Cuna',
        sourceVersion: 'opaque',
        sourceStartAt: '2026-10-01T10:00:00-05:00',
        sourceEndAt: '0001-01-01T00:00:00Z',
        currentAssignment: true,
        isDeleted: false,
        bedId: 'H1C1',
        modality: 'cuna' as const,
      },
    ];
    const row = {
      ...source.map.get('episode-test')!,
      sourcePlacements,
      observations: Array.from({ length: 33 }, (_, index) => ({
        ...history[0],
        id: `event-${index}`,
      })),
    };
    const parts = buildCudyrCaptureParts({
      ...input,
      source: { ...source, map: new Map([['episode-test', row]]) },
    });
    expect(parts).toHaveLength(2);
    expect(parts.every(part => part.capture?.sourcePlacements === sourcePlacements)).toBe(true);
  });
});

describe('dailyCudyrRecoveryCapture', () => {
  const ports = () => ({
    fetchReport: vi.fn<typeof cudyrMonthlyReportPorts.fetchReport>().mockResolvedValue({
      month: '2026-10',
      base64: btoa(String.fromCharCode(...new Uint8Array(reportBytes()))),
      capturedAt: now().toISOString(),
    }),
    readFile: vi.fn<typeof cudyrMonthlyReportPorts.readFile>().mockImplementation(async file => {
      const parsed = parseCudyrSupplementBinary(await file.arrayBuffer());
      if (!parsed.ok) throw new Error('Invalid synthetic XLS');
      return {
        report: parsed.report,
        file: { name: file.name, base64: 'synthetic-bytes' },
        operationId: '00000000-0000-4000-8000-000000000001',
      };
    }),
    save: vi.fn<typeof cudyrMonthlyReportPorts.save>().mockResolvedValue({
      persisted: true,
      captureStored: true,
      id: 'synthetic-content-id',
      status: 'ok',
    }),
  });

  const read = (
    dependencies: ReturnType<typeof ports>,
    loadDay: Parameters<typeof createDailyCudyrRecoveryReader>[0]['loadDay'] = async () => null,
    signal = new AbortController().signal
  ) =>
    createDailyCudyrRecoveryReader({
      signal,
      now,
      loadDay,
      capture: (month, abort, guard) =>
        captureCudyrMonthlyReport(month, abort, guard, dependencies),
    })(historicalDay(), [patient().clinicalEpisodeId], {
      map: new Map(),
      historyAvailable: true,
    });

  describe('daily CUDYR recovery distinguishes reading from archiving', () => {
    it.each(['download', 'parse', 'month mismatch'])(
      'reports a %s failure as an unavailable source without attempting an archive',
      async failure => {
        const dependencies = ports();
        if (failure === 'download')
          dependencies.fetchReport.mockRejectedValue(new Error('synthetic unavailable source'));
        if (failure === 'parse')
          dependencies.readFile.mockRejectedValue(new Error('synthetic unreadable report'));
        if (failure === 'month mismatch') {
          const parse = dependencies.readFile.getMockImplementation()!;
          dependencies.readFile.mockImplementation(async (...args) => {
            const parsed = await parse(...args);
            parsed.report.month = '2026-09';
            return parsed;
          });
        }
        const result = await read(dependencies);
        expect(result.current.size).toBe(0);
        expect(result.previous).toEqual([]);
        expect(dependencies.save).not.toHaveBeenCalled();
        expect(result.errors).toEqual([
          expect.objectContaining({ source: 'cudyr', reason: 'source_unavailable' }),
        ]);
        expect(presentRayenCoverageIssue(result.errors[0])).not.toContain('guardado');
      }
    );

    it.each(['rejected', 'unconfirmed', 'missing bytes', 'missing id'])(
      'keeps a %s archive unresolved after attempting to save the real source bytes',
      async failure => {
        const dependencies = ports();
        if (failure === 'rejected')
          dependencies.save.mockRejectedValue(new Error('synthetic archive failed'));
        else
          dependencies.save.mockResolvedValue({
            persisted: failure !== 'unconfirmed',
            captureStored: failure !== 'missing bytes',
            id: failure === 'missing id' ? '' : 'synthetic-content-id',
            status: 'ok',
          });
        const result = await read(dependencies);
        expect(dependencies.save).toHaveBeenCalledOnce();
        expect(result.current.size).toBe(0);
        expect(result.previous).toEqual([]);
        expect(result.errors).toEqual([
          expect.objectContaining({ source: 'cudyr', reason: 'historical_archive_failed' }),
        ]);
      }
    );

    it('reports an unreadable census before requesting or saving a monthly report', async () => {
      const dependencies = ports();
      const result = await read(dependencies, async () => {
        throw new Error('synthetic census read failed');
      });
      expect(result.errors).toEqual([
        expect.objectContaining({ source: 'cudyr', reason: 'record_load_failed' }),
      ]);
      expect(result.current.size).toBe(0);
      expect(result.previous).toEqual([]);
      expect(dependencies.fetchReport).not.toHaveBeenCalled();
      expect(dependencies.save).not.toHaveBeenCalled();
    });

    it('propagates cancellation instead of recording a failed archive', async () => {
      const dependencies = ports();
      const controller = new AbortController();
      dependencies.save.mockImplementation(async () => {
        controller.abort();
        throw new Error('synthetic cancelled save');
      });
      await expect(read(dependencies, undefined, controller.signal)).rejects.toThrow();
      expect(dependencies.save).toHaveBeenCalledOnce();
    });
  });
});
