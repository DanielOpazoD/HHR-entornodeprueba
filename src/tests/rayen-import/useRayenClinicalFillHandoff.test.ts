// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import { resetRayenClinicalFillQueueForTests } from '@/features/rayen-import/workflow/rayenClinicalFillQueue';
import {
  markRayenHistoricalCorrectionsPending,
  markRayenHistoricalCorrectionsRequireFreshCapture,
  resolveConfirmedRayenCensusHandoff,
} from '@/features/rayen-import/workflow/rayenCensusPersistenceGuard';
import {
  resolveClinicalFillDay,
  createRayenClinicalFill,
} from '@/features/rayen-import/workflow/rayenClinicalFill';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import { DataFactory, asStoredDailyRecordShape } from '@/tests/factories/DataFactory';

const mocks = vi.hoisted(() => ({
  beginRayenFill: vi.fn(),
  endRayenFill: vi.fn(),
  getRayenFillAttemptId: vi.fn(),
  reportRayenFillProgress: vi.fn(),
}));

vi.mock('@/features/rayen-import/hooks/useRayenFillStatus', () => ({
  beginRayenFill: mocks.beginRayenFill,
  endRayenFill: mocks.endRayenFill,
  getRayenFillAttemptId: mocks.getRayenFillAttemptId,
  reportRayenFillProgress: mocks.reportRayenFillProgress,
  registerRayenFillAbort: vi.fn(),
}));

vi.mock('@/features/rayen-import/bridge/clinicalFillReaders', () => ({
  createClinicalFillReaders: () => ({
    fetchCudyrCategories: async () => ({
      items: [],
      source: 'gestion_camas',
      historyAvailable: true,
    }),
  }),
}));
vi.mock('@/features/rayen-import/services/cudyrArchiveQueue', () => ({
  persistCudyrArchivePart: async () => 'persisted',
}));

const enforcedRunEvidence = (runId = 'legacy-run') => ({
  rayenSync: { runId },
  rayenSyncHistory: [
    {
      id: runId,
      startedAt: '2026-07-14T10:00:00.000Z',
      by: 'Operador HHR',
      status: 'applied' as const,
      sourceDate: '2026-07-14',
      policy: { mode: 'preview' as const, clinicalBatchMode: 'enforced' as const, revision: 1 },
    },
  ],
});

const confirmedHandoff = (
  record: DailyRecord,
  clinicalDay = record.date,
  diff?: Pick<CensusImportDiff, 'conflicts' | 'deferredHistoricalAdmissionBedIds'>
) =>
  resolveConfirmedRayenCensusHandoff(
    {
      record,
      result: {
        date: record.date,
        savedHere: true,
        state: 'confirmed',
        localCopy: 'current',
      } as DailyRecordWriteResult,
    },
    { date: record.date, clinicalDay, runId: record.rayenSync?.runId ?? '', diff }
  );

describe('useRayenClinicalFill confirmed census handoff', () => {
  beforeEach(() => {
    resetRayenClinicalFillQueueForTests();
    vi.clearAllMocks();
    mocks.beginRayenFill.mockReturnValue(true);
    mocks.getRayenFillAttemptId.mockReturnValue(7);
  });

  it('uses the clinical day frozen in the confirmed handoff', () => {
    const record = asStoredDailyRecordShape({
      date: '2026-07-15',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      ...enforcedRunEvidence('run-historical'),
    });
    const handoff = confirmedHandoff(record, '2026-07-14');

    expect(resolveClinicalFillDay(handoff, record)).toBe('2026-07-14');
    expect(resolveClinicalFillDay(record, record)).toBe('2026-07-15');
  });

  it('uses the confirmed census handoff without a redundant policy read', async () => {
    const confirmedRecord = asStoredDailyRecordShape({
      date: '2026-07-14',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      ...enforcedRunEvidence('run-confirmed'),
    });
    const loadDailyRecord = vi.fn();
    const completeRun = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      createRayenClinicalFill({
        nurseCatalog: [],
        tensCatalog: [],
        loadDailyRecord,
        completeRun,
        onStaffingProposal: vi.fn(),
        createId: () => 'id',
      })
    );

    await act(async () =>
      result.current(
        confirmedHandoff(confirmedRecord, confirmedRecord.date, {
          conflicts: [],
          deferredHistoricalAdmissionBedIds: ['H5C2'],
        })
      )
    );

    expect(loadDailyRecord).not.toHaveBeenCalled();
    expect(completeRun).toHaveBeenCalledWith(
      confirmedRecord,
      expect.any(Object),
      expect.anything(),
      'run-confirmed',
      expect.objectContaining({
        structuralReview: expect.objectContaining({
          structureConfirmed: true,
          deferredHistoricalAdmissionBedIds: ['H5C2'],
        }),
      })
    );
  });

  it('keeps pending structural corrections out of the clinical result', async () => {
    const record = asStoredDailyRecordShape({
      date: '2026-07-14',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      ...enforcedRunEvidence('run-historical-pending'),
    });
    const completeRun = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      createRayenClinicalFill({
        nurseCatalog: [],
        tensCatalog: [],
        loadDailyRecord: vi.fn(),
        completeRun,
        onStaffingProposal: vi.fn(),
        createId: () => 'id',
      })
    );
    const handoff = markRayenHistoricalCorrectionsPending(confirmedHandoff(record));

    let clinicalResult;
    await act(async () => {
      clinicalResult = await result.current(handoff);
    });

    expect(completeRun).toHaveBeenCalledWith(
      record,
      expect.objectContaining({
        errors: [],
      }),
      expect.anything(),
      'run-historical-pending',
      {
        checkSession: expect.any(Function),
        retry: false,
        structuralReview: {
          structureConfirmed: true,
          snapshotComplete: false,
          historicalCorrectionsPending: true,
          historicalCorrectionsRequireFreshCapture: false,
          isolatedConflicts: 0,
        },
      }
    );
    expect(clinicalResult).toEqual({ status: 'complete' });
  });

  it('keeps fresh structural evidence requirements out of the clinical result', async () => {
    const record = asStoredDailyRecordShape({
      date: '2026-07-14',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      ...enforcedRunEvidence('run-historical-failed'),
    });
    const completeRun = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      createRayenClinicalFill({
        nurseCatalog: [],
        tensCatalog: [],
        loadDailyRecord: vi.fn(),
        completeRun,
        onStaffingProposal: vi.fn(),
        createId: () => 'id',
      })
    );
    const handoff = markRayenHistoricalCorrectionsRequireFreshCapture(confirmedHandoff(record));

    let clinicalResult;
    await act(async () => {
      clinicalResult = await result.current(handoff);
    });

    expect(completeRun).toHaveBeenCalledWith(
      record,
      expect.objectContaining({
        errors: [],
      }),
      expect.anything(),
      'run-historical-failed',
      {
        checkSession: expect.any(Function),
        retry: false,
        structuralReview: {
          structureConfirmed: true,
          snapshotComplete: false,
          historicalCorrectionsPending: false,
          historicalCorrectionsRequireFreshCapture: true,
          isolatedConflicts: 0,
        },
      }
    );
    expect(clinicalResult).toEqual({ status: 'complete' });
  });

  it('does not convert an isolated structural conflict into a clinical failure', async () => {
    const record = asStoredDailyRecordShape({
      date: '2026-07-14',
      beds: {
        R1: { bedId: 'R1', patientName: 'Paciente', clinicalEpisodeId: 'episode-blocked' },
      },
      discharges: [],
      transfers: [],
      cma: [],
      ...enforcedRunEvidence('run-structural-conflict'),
    });
    const handoff = resolveConfirmedRayenCensusHandoff(
      {
        record,
        result: {
          date: record.date,
          savedHere: true,
          state: 'confirmed',
          localCopy: 'current',
        } as DailyRecordWriteResult,
      },
      {
        date: record.date,
        runId: 'run-structural-conflict',
        diff: {
          conflicts: [{ bedId: 'R1', reason: 'Identidad ambigua en la cama.' }],
        } as CensusImportDiff,
      }
    );
    const completeRun = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      createRayenClinicalFill({
        nurseCatalog: [],
        tensCatalog: [],
        loadDailyRecord: vi.fn(),
        completeRun,
        onStaffingProposal: vi.fn(),
        createId: () => 'id',
      })
    );

    let clinicalResult;
    await act(async () => {
      clinicalResult = await result.current(handoff);
    });

    expect(completeRun).toHaveBeenCalledWith(
      record,
      expect.objectContaining({
        total: 0,
        errors: [],
      }),
      null,
      'run-structural-conflict',
      {
        checkSession: expect.any(Function),
        retry: false,
        structuralReview: {
          structureConfirmed: true,
          snapshotComplete: false,
          historicalCorrectionsPending: false,
          historicalCorrectionsRequireFreshCapture: false,
          isolatedConflicts: 1,
          issues: [expect.objectContaining({ bedId: 'R1', reason: 'unclassified' })],
        },
      }
    );
    expect(clinicalResult).toEqual({ status: 'complete' });
  });

  it('revalidates a confirmed handoff once when the fill actually waited in the queue', async () => {
    let releaseFirstCompletion!: () => void;
    const firstRecord = asStoredDailyRecordShape({
      date: '2026-07-14',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      ...enforcedRunEvidence('run-first'),
    });
    const queuedRecord = asStoredDailyRecordShape({
      ...firstRecord,
      ...enforcedRunEvidence('run-queued'),
    });
    const authoritativeQueuedRecord = DataFactory.createMockDailyRecord('2026-01-01', {
      ...queuedRecord,
      nursesDayShift: ['Profesional vigente'],
    });
    const loadDailyRecord = vi.fn().mockResolvedValue(authoritativeQueuedRecord);
    const completeRun = vi.fn((record: DailyRecord) => {
      if (record.rayenSync?.runId !== 'run-first') return Promise.resolve();
      return new Promise<void>(resolve => {
        releaseFirstCompletion = resolve;
      });
    });
    const { result } = renderHook(() =>
      createRayenClinicalFill({
        nurseCatalog: [],
        tensCatalog: [],
        loadDailyRecord,
        completeRun,
        onStaffingProposal: vi.fn(),
        createId: () => 'id',
      })
    );

    const firstFill = result.current(confirmedHandoff(firstRecord));
    await vi.waitFor(() => expect(completeRun).toHaveBeenCalledOnce());
    const queuedFill = result.current(confirmedHandoff(queuedRecord));
    expect(loadDailyRecord).not.toHaveBeenCalled();

    releaseFirstCompletion();
    await act(async () => Promise.all([firstFill, queuedFill]));

    expect(loadDailyRecord).toHaveBeenCalledTimes(1);
    expect(loadDailyRecord).toHaveBeenCalledWith('2026-07-14');
    expect(completeRun).toHaveBeenLastCalledWith(
      authoritativeQueuedRecord,
      expect.objectContaining({ total: 0 }),
      expect.anything(),
      'run-queued',
      expect.objectContaining({
        structuralReview: expect.objectContaining({ structureConfirmed: true }),
      })
    );
  });

  it('keeps the revalidated record in a retry without losing the confirmed handoff', async () => {
    let releaseFirstCompletion!: () => void;
    const firstRecord = asStoredDailyRecordShape({
      date: '2026-07-14',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      ...enforcedRunEvidence('run-first'),
    });
    const queuedRecord = asStoredDailyRecordShape({
      ...firstRecord,
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente',
          clinicalEpisodeId: 'episode-queued',
        },
      },
      ...enforcedRunEvidence('run-queued'),
    });
    const authoritativeQueuedRecord = asStoredDailyRecordShape({
      date: queuedRecord.date,
      beds: queuedRecord.beds,
      discharges: [],
      transfers: [],
      cma: [],
      rayenSync: { runId: 'run-queued' },
      nursesDayShift: ['Profesional vigente'],
    });
    const loadDailyRecord = vi.fn().mockResolvedValue(authoritativeQueuedRecord);
    const completeRun = vi.fn((record: DailyRecord) => {
      if (record.rayenSync?.runId === 'run-first') {
        return new Promise<void>(resolve => {
          releaseFirstCompletion = resolve;
        });
      }
      return Promise.resolve();
    });
    const { result } = renderHook(() =>
      createRayenClinicalFill({
        nurseCatalog: [],
        tensCatalog: [],
        loadDailyRecord,
        completeRun,
        onStaffingProposal: vi.fn(),
        createId: () => 'id',
      })
    );

    const firstFill = result.current(confirmedHandoff(firstRecord));
    await vi.waitFor(() => expect(completeRun).toHaveBeenCalledOnce());
    const queuedHandoff = confirmedHandoff(queuedRecord);
    const queuedFill = result.current(queuedHandoff);

    releaseFirstCompletion();
    let queuedResult;
    await act(async () => {
      [, queuedResult] = await Promise.all([firstFill, queuedFill]);
    });

    expect(queuedResult).toEqual({
      status: 'failed',
      retry: expect.objectContaining({
        pendingClinicalEpisodeIds: ['episode-queued'],
        source: expect.objectContaining({
          record: authoritativeQueuedRecord,
          runId: 'run-queued',
        }),
      }),
    });
  });

  it('does not let a queued old run enrich a newer authoritative census', async () => {
    let releaseFirstCompletion!: () => void;
    const firstRecord = asStoredDailyRecordShape({
      date: '2026-07-14',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      ...enforcedRunEvidence('run-first'),
    });
    const queuedRecord = asStoredDailyRecordShape({
      ...firstRecord,
      ...enforcedRunEvidence('run-queued'),
    });
    const newerRecord = asStoredDailyRecordShape({
      ...queuedRecord,
      ...enforcedRunEvidence('run-newer'),
    });
    const loadDailyRecord = vi.fn().mockResolvedValue(newerRecord);
    const completeRun = vi.fn((record: DailyRecord) => {
      if (record.rayenSync?.runId !== 'run-first') return Promise.resolve();
      return new Promise<void>(resolve => {
        releaseFirstCompletion = resolve;
      });
    });
    const { result } = renderHook(() =>
      createRayenClinicalFill({
        nurseCatalog: [],
        tensCatalog: [],
        loadDailyRecord,
        completeRun,
        onStaffingProposal: vi.fn(),
        createId: () => 'id',
      })
    );

    const firstFill = result.current(confirmedHandoff(firstRecord));
    await vi.waitFor(() => expect(completeRun).toHaveBeenCalledOnce());
    const queuedFill = result.current(confirmedHandoff(queuedRecord));

    releaseFirstCompletion();
    await act(async () => Promise.all([firstFill, queuedFill]));

    expect(loadDailyRecord).toHaveBeenCalledTimes(1);
    expect(completeRun).toHaveBeenCalledTimes(1);
    expect(mocks.beginRayenFill).toHaveBeenCalledTimes(1);
  });
});
