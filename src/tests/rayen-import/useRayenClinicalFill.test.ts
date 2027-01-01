// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRayenClinicalFill } from '@/features/rayen-import/workflow/rayenClinicalFill';
import {
  mergeClinicalRetrySummary,
  resolveClinicalStageResult,
} from '@/features/rayen-import/domain/clinicalStageResolution';
import { resetRayenClinicalFillQueueForTests } from '@/features/rayen-import/workflow/rayenClinicalFillQueue';
import { DataFactory, asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import { createEmptyPatient } from '@/domain/patient/patientFactory';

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

describe('useRayenClinicalFill', () => {
  beforeEach(() => {
    resetRayenClinicalFillQueueForTests();
    vi.clearAllMocks();
    mocks.beginRayenFill.mockReturnValue(true);
    mocks.getRayenFillAttemptId.mockReturnValue(7);
  });

  it('terminalizes an applied run when another fill already owns the shared progress slot', async () => {
    mocks.beginRayenFill.mockReturnValue(false);
    const completeRun = vi.fn().mockRejectedValue(new Error('audit unavailable'));
    const record = asStoredDailyRecordShape({
      date: '2026-07-14',
      beds: {
        R1: { bedId: 'R1', patientName: 'Paciente', clinicalEpisodeId: 'episode-1' },
      },
      discharges: [],
      transfers: [],
      cma: [],
      ...enforcedRunEvidence(),
    });
    const { result } = renderHook(() =>
      createRayenClinicalFill({
        nurseCatalog: [],
        tensCatalog: [],
        loadDailyRecord: vi.fn().mockResolvedValue(record),
        completeRun,
        onStaffingProposal: vi.fn(),
        createId: () => 'id',
      })
    );

    let clinicalResult;
    await act(async () => {
      clinicalResult = await result.current(record);
    });

    expect(completeRun).toHaveBeenCalledWith(
      record,
      expect.objectContaining({
        total: 1,
        patched: 0,
        errors: [
          expect.objectContaining({
            source: 'patch',
            reason: 'sync_already_running',
            message: 'clinical_fill_busy',
          }),
        ],
      }),
      null,
      'legacy-run',
      { checkSession: expect.any(Function) }
    );
    expect(clinicalResult).toEqual({
      status: 'failed',
      retry: expect.objectContaining({
        type: 'clinical_retry',
        pendingClinicalEpisodeIds: ['episode-1'],
      }),
    });
    expect(mocks.endRayenFill).not.toHaveBeenCalled();
  });

  it('terminalizes an applied run when the fresh census cannot be loaded', async () => {
    const completeRun = vi.fn().mockRejectedValue(new Error('audit unavailable'));
    const record = asStoredDailyRecordShape({
      date: '2026-07-14',
      beds: {
        R1: { bedId: 'R1', patientName: 'Paciente', clinicalEpisodeId: 'episode-1' },
      },
      discharges: [],
      transfers: [],
      cma: [],
      rayenSync: { runId: 'run-load-failed' },
    });
    const { result } = renderHook(() =>
      createRayenClinicalFill({
        nurseCatalog: [],
        tensCatalog: [],
        loadDailyRecord: vi.fn().mockRejectedValue(new Error('offline')),
        completeRun,
        onStaffingProposal: vi.fn(),
        createId: () => 'id',
      })
    );

    let clinicalResult;
    await act(async () => {
      clinicalResult = await result.current(record);
    });

    expect(completeRun).toHaveBeenCalledWith(
      record,
      expect.objectContaining({
        total: 1,
        patched: 0,
        errors: [
          expect.objectContaining({
            source: 'census',
            reason: 'record_load_failed',
            message: 'clinical_record_load_failed',
          }),
        ],
      }),
      null,
      'run-load-failed',
      { checkSession: expect.any(Function) }
    );
    expect(mocks.beginRayenFill).not.toHaveBeenCalled();
    expect(mocks.endRayenFill).not.toHaveBeenCalled();
    expect(clinicalResult).toEqual({
      status: 'failed',
      retry: expect.objectContaining({
        type: 'clinical_retry',
        pendingClinicalEpisodeIds: ['episode-1'],
      }),
    });
  });

  it('reports an explicit no-data nursing result in the same settled flow', async () => {
    const onStaffingProposal = vi.fn();
    const record = asStoredDailyRecordShape({
      date: '2026-07-14',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      ...enforcedRunEvidence(),
    });
    const { result } = renderHook(() =>
      createRayenClinicalFill({
        nurseCatalog: ['Camila Soto'],
        tensCatalog: [],
        loadDailyRecord: vi.fn().mockResolvedValue(record),
        completeRun: vi.fn().mockResolvedValue(undefined),
        onStaffingProposal,
        createId: () => 'id',
      })
    );

    await act(async () => {
      await result.current(record);
    });

    expect(onStaffingProposal).toHaveBeenCalledWith(
      expect.objectContaining({
        censusDate: '2026-07-14',
        day: expect.objectContaining({ names: [], ambiguous: false }),
        night: expect.objectContaining({ names: [], ambiguous: false }),
      }),
      7
    );
    expect(mocks.endRayenFill).toHaveBeenCalledWith(0, false, 7);
  });

  it('does not publish terminal UI state until run completion persistence settles', async () => {
    let resolveCompletion: (() => void) | undefined;
    const completeRun = vi.fn(
      () =>
        new Promise<void>(resolve => {
          resolveCompletion = resolve;
        })
    );
    const onStaffingProposal = vi.fn();
    const record = asStoredDailyRecordShape({
      date: '2026-07-14',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      ...enforcedRunEvidence(),
    });
    const { result } = renderHook(() =>
      createRayenClinicalFill({
        nurseCatalog: [],
        tensCatalog: [],
        loadDailyRecord: vi.fn().mockResolvedValue(record),
        completeRun,
        onStaffingProposal,
        createId: () => 'id',
      })
    );

    const fillPromise = result.current(record);
    await vi.waitFor(() => expect(completeRun).toHaveBeenCalledOnce());
    expect(mocks.endRayenFill).not.toHaveBeenCalled();
    expect(onStaffingProposal).not.toHaveBeenCalled();

    resolveCompletion?.();
    await act(async () => fillPromise);
    expect(mocks.endRayenFill).toHaveBeenCalledWith(0, false, 7);
    expect(onStaffingProposal).toHaveBeenCalledOnce();
  });

  it('settles as partial when run completion persistence fails', async () => {
    const record = asStoredDailyRecordShape({
      date: '2026-07-14',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      ...enforcedRunEvidence(),
    });
    const { result } = renderHook(() =>
      createRayenClinicalFill({
        nurseCatalog: [],
        tensCatalog: [],
        loadDailyRecord: vi.fn().mockResolvedValue(record),
        completeRun: vi.fn().mockRejectedValue(new Error('audit unavailable')),
        onStaffingProposal: vi.fn(),
        createId: () => 'id',
      })
    );

    await act(async () => result.current(record));
    expect(mocks.endRayenFill).toHaveBeenCalledWith(0, true, 7);
  });

  it('replaces retried failures while preserving aggregate evidence from the run', () => {
    const merged = mergeClinicalRetrySummary(
      {
        total: 2,
        patched: 1,
        errors: [
          {
            bedId: 'R2',
            source: 'patch',
            reason: 'concurrent_write',
            message: 'concurrent_write',
          },
          {
            bedId: '*',
            source: 'patch',
            reason: 'unexpected',
            message: 'temporary_summary',
          },
        ],
        incremental: {
          received: 3,
          newFacts: 2,
          duplicates: 1,
          corrections: 0,
          patientWrites: 1,
          historySnapshots: 1,
        },
      },
      {
        total: 1,
        patched: 1,
        errors: [],
        incremental: {
          received: 1,
          newFacts: 1,
          duplicates: 0,
          corrections: 0,
          patientWrites: 1,
          historySnapshots: 0,
        },
      },
      new Set(['R2']),
      new Set(['episode-2'])
    );

    expect(merged).toMatchObject({
      total: 2,
      patched: 2,
      errors: [],
      incremental: {
        received: 4,
        newFacts: 3,
        duplicates: 1,
        patientWrites: 2,
        historySnapshots: 1,
      },
    });
  });

  it('reports failure when every episode candidate on the same bed failed', () => {
    const record = asStoredDailyRecordShape({
      date: '2026-07-14',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente',
          clinicalEpisodeId: 'episode-mother',
          clinicalCrib: {
            patientName: 'RN Paciente',
            clinicalEpisodeId: 'episode-newborn',
          },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });

    expect(
      resolveClinicalStageResult(
        record,
        record,
        undefined,
        {
          total: 2,
          patched: 0,
          errors: [
            {
              bedId: 'R1',
              clinicalEpisodeId: 'episode-mother',
              source: 'patch',
              reason: 'write_failed',
              message: 'mother_failed',
            },
            {
              bedId: 'R1',
              clinicalEpisodeId: 'episode-newborn',
              source: 'patch',
              reason: 'write_failed',
              message: 'newborn_failed',
            },
          ],
        },
        false
      )
    ).toEqual({
      status: 'failed',
      retry: expect.objectContaining({
        pendingClinicalEpisodeIds: ['episode-mother', 'episode-newborn'],
      }),
    });
  });

  it('reports partial when one of two episode candidates on the same bed completes', () => {
    const record = asStoredDailyRecordShape({
      date: '2026-07-14',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente',
          clinicalEpisodeId: 'episode-mother',
          clinicalCrib: {
            patientName: 'RN Paciente',
            clinicalEpisodeId: 'episode-newborn',
          },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });

    expect(
      resolveClinicalStageResult(
        record,
        record,
        undefined,
        {
          total: 2,
          patched: 0,
          errors: [
            {
              bedId: 'R1',
              clinicalEpisodeId: 'episode-mother',
              source: 'patch',
              reason: 'write_failed',
              message: 'mother_failed',
            },
          ],
        },
        false
      )
    ).toEqual({
      status: 'partial',
      retry: expect.objectContaining({
        pendingClinicalEpisodeIds: ['episode-mother', 'episode-newborn'],
        pendingReads: { 'episode-newborn': ['history'] },
      }),
    });
  });

  it('reports failure when duplicate candidate representations of one episode all fail', () => {
    const record = DataFactory.createMockDailyRecord('2026-07-14', {
      beds: {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente',
          clinicalEpisodeId: 'episode-moved',
        },
        R2: {
          ...createEmptyPatient('R2'),
          patientName: 'Paciente',
          clinicalEpisodeId: 'episode-moved',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });

    expect(
      resolveClinicalStageResult(
        record,
        record,
        undefined,
        {
          total: 2,
          patched: 0,
          errors: [
            {
              bedId: 'R1',
              clinicalEpisodeId: 'episode-moved',
              source: 'patch',
              reason: 'write_failed',
              message: 'episode_failed',
            },
          ],
        },
        false
      )
    ).toEqual({
      status: 'failed',
      retry: expect.objectContaining({ pendingClinicalEpisodeIds: ['episode-moved'] }),
    });
  });

  it('does not count a clinically successful target twice when only audit completion is retried', () => {
    const merged = mergeClinicalRetrySummary(
      {
        total: 1,
        patched: 1,
        errors: [],
      },
      {
        total: 1,
        patched: 1,
        errors: [],
      },
      new Set(['R2']),
      new Set(['episode-2'])
    );

    expect(merged).toMatchObject({ total: 1, patched: 1, errors: [] });
  });
});
