// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useRayenSyncAudit } from '@/features/rayen-import/hooks/useRayenSyncAudit';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';

const record = (): DailyRecord =>
  ({
    date: '2026-07-14',
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '2026-07-14T09:00:00.000Z',
    activeExtraBeds: [],
  }) as DailyRecord;

const diff = (): CensusImportDiff =>
  ({
    admissions: [],
    updates: [],
    moves: [],
    discharges: [],
    pendingAdministrativeDischarges: [],
    conflicts: [],
    unchangedCount: 2,
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 2,
    },
  }) as CensusImportDiff;

describe('useRayenSyncAudit', () => {
  it('updates the same applied event when clinical coverage completes', async () => {
    const patchDailyRecord = vi.fn().mockResolvedValue(undefined);
    const currentRecordRef = { current: record() };
    const times = [
      new Date('2026-07-14T10:00:00.000Z'),
      new Date('2026-07-14T10:01:00.000Z'),
      new Date('2026-07-14T10:03:00.000Z'),
    ];
    const { result } = renderHook(() =>
      useRayenSyncAudit({
        currentRecordRef,
        patchDailyRecord,
        actor: 'Operador HHR',
        now: () => times.shift() ?? new Date('2026-07-14T10:03:00.000Z'),
        createId: () => 'run-1',
      })
    );

    act(() => {
      result.current.startRun(
        undefined,
        {
          stagesMs: { preflight: 50 },
          counters: { requests: 1 },
        },
        { mode: 'preview', clinicalBatchMode: 'enforced', revision: 7 }
      );
      result.current.recordRunPerformance({
        stagesMs: { dualCapture: 200 },
        counters: { requests: 1, cacheHits: 1 },
      });
    });
    const stamped = result.current.applyRunToRecord(currentRecordRef.current, diff()).record;
    currentRecordRef.current = stamped;
    await act(async () => {
      await result.current.completeRun(stamped, {
        total: 2,
        patched: 1,
        errors: [],
        performance: {
          stagesMs: { clinicalReads: 900, persistence: 100 },
          counters: { requests: 4, cacheHits: 0, patches: 1, retries: 0, timeouts: 0 },
        },
      });
    });

    expect(stamped.rayenSyncHistory).toHaveLength(1);
    expect(patchDailyRecord.mock.calls[0]?.[0]?.partial).toEqual(
      expect.objectContaining({
        rayenSync: expect.objectContaining({ runId: 'run-1', status: 'complete' }),
        rayenSyncHistory: [
          expect.objectContaining({
            id: 'run-1',
            status: 'complete',
            policy: { mode: 'preview', clinicalBatchMode: 'enforced', revision: 7 },
            coverage: expect.any(Object),
            performance: {
              stagesMs: {
                preflight: 50,
                dualCapture: 200,
                clinicalReads: 900,
                persistence: 100,
              },
              counters: {
                requests: 6,
                cacheHits: 1,
                patches: 1,
                retries: 0,
                timeouts: 0,
              },
            },
          }),
        ],
      })
    );
    expect(patchDailyRecord.mock.calls[0][0].partial.rayenSync).not.toHaveProperty('performance');
  });

  it('records a sanitized failure but never replaces the latest applied sync projection', async () => {
    const patchDailyRecord = vi.fn().mockResolvedValue(undefined);
    const currentRecordRef = {
      current: {
        ...record(),
        rayenSync: { at: '2026-07-14T09:00:00.000Z', by: 'Anterior' },
      },
    };
    const { result } = renderHook(() =>
      useRayenSyncAudit({
        currentRecordRef,
        patchDailyRecord,
        actor: 'Operador HHR',
        now: () => new Date('2026-07-14T10:00:00.000Z'),
        createId: () => 'failed-run',
      })
    );

    act(() => {
      result.current.startRun();
    });
    await act(async () => {
      await result.current.failRun('snapshot_timeout');
    });

    expect(patchDailyRecord.mock.calls[0]?.[0]?.partial).toEqual({
      rayenSyncHistory: [
        expect.objectContaining({
          id: 'failed-run',
          status: 'failed',
          failureReason: 'snapshot_timeout',
        }),
      ],
    });
    expect(patchDailyRecord.mock.calls[0][0].partial).not.toHaveProperty('rayenSync');
  });

  it('completes the applied run even when a newer run becomes active', async () => {
    const patchDailyRecord = vi.fn().mockResolvedValue(undefined);
    const currentRecordRef = { current: record() };
    const ids = ['run-1', 'run-2'];
    const { result } = renderHook(() =>
      useRayenSyncAudit({
        currentRecordRef,
        patchDailyRecord,
        actor: 'Operador HHR',
        now: () => new Date('2026-07-14T10:00:00.000Z'),
        createId: () => ids.shift() ?? 'run-extra',
      })
    );

    act(() => {
      result.current.startRun();
    });
    const firstApplied = result.current.applyRunToRecord(currentRecordRef.current, diff()).record;
    currentRecordRef.current = firstApplied;
    act(() => {
      result.current.startRun();
    });
    const secondApplied = result.current.applyRunToRecord(currentRecordRef.current, diff()).record;
    currentRecordRef.current = secondApplied;

    await act(async () => {
      await result.current.completeRun(firstApplied, { total: 2, patched: 2, errors: [] });
    });

    expect(patchDailyRecord.mock.calls[0]?.[0]?.partial).toEqual(
      expect.objectContaining({
        rayenSyncHistory: expect.arrayContaining([
          expect.objectContaining({ id: 'run-1', status: 'complete' }),
          expect.objectContaining({ id: 'run-2', status: 'applied' }),
        ]),
      })
    );
    expect(patchDailyRecord.mock.calls[0][0].partial).not.toHaveProperty('rayenSync');
  });

  it('keeps applied-stage telemetry when only the persisted event remains at completion', async () => {
    const patchDailyRecord = vi.fn().mockResolvedValue(undefined);
    const currentRecordRef = { current: record() };
    const { result } = renderHook(() =>
      useRayenSyncAudit({
        currentRecordRef,
        patchDailyRecord,
        actor: 'Operador HHR',
        now: () => new Date('2026-07-14T10:00:00.000Z'),
        createId: () => 'persisted-run',
      })
    );

    act(() => {
      result.current.startRun(undefined, {
        stagesMs: { preflight: 25, reconciliation: 300 },
        counters: { requests: 2 },
      });
    });
    const applied = result.current.applyRunToRecord(currentRecordRef.current, diff()).record;
    currentRecordRef.current = applied;
    act(() => result.current.cancelRun());

    await act(async () => {
      await result.current.completeRun(applied, {
        total: 0,
        patched: 0,
        errors: [],
        performance: {
          stagesMs: { clinicalReads: 80 },
          counters: { requests: 1, cacheHits: 0, patches: 0, retries: 0, timeouts: 0 },
        },
      });
    });

    expect(patchDailyRecord.mock.calls[0]?.[0]?.partial).toEqual(
      expect.objectContaining({
        rayenSyncHistory: [
          expect.objectContaining({
            performance: {
              stagesMs: { preflight: 25, reconciliation: 300, clinicalReads: 80 },
              counters: {
                requests: 3,
                cacheHits: 0,
                patches: 0,
                retries: 0,
                timeouts: 0,
              },
            },
          }),
        ],
      })
    );
  });

  it('releases the terminal claim when its persisted audit event disappeared', async () => {
    const patchDailyRecord = vi.fn().mockResolvedValue(undefined);
    const currentRecordRef = { current: record() };
    const ids = ['missing-run', 'next-run'];
    const { result } = renderHook(() =>
      useRayenSyncAudit({
        currentRecordRef,
        patchDailyRecord,
        actor: 'Operador HHR',
        createId: () => ids.shift() ?? 'extra-run',
      })
    );

    act(() => {
      result.current.startRun();
    });
    const applied = result.current.applyRunToRecord(currentRecordRef.current, diff()).record;
    const withoutEvent = { ...applied, rayenSyncHistory: [] } as DailyRecord;
    currentRecordRef.current = withoutEvent;

    await act(async () => {
      await result.current.completeRun(withoutEvent, { total: 0, patched: 0, errors: [] });
    });
    const nextApplied = result.current.applyRunToRecord(currentRecordRef.current, diff()).record;

    expect(patchDailyRecord).not.toHaveBeenCalled();
    expect(nextApplied.rayenSync?.runId).toBe('missing-run');
  });

  it('does not persist a cancelled preview', async () => {
    const patchDailyRecord = vi.fn().mockResolvedValue(undefined);
    const currentRecordRef = { current: record() };
    const { result } = renderHook(() =>
      useRayenSyncAudit({ currentRecordRef, patchDailyRecord, actor: 'Operador HHR' })
    );

    act(() => {
      result.current.startRun();
      result.current.cancelRun();
    });
    await act(async () => {
      await result.current.failRun('apply_failed');
    });

    expect(patchDailyRecord).not.toHaveBeenCalled();
  });

  it('retries completion against the newer revision without losing another station’s history', async () => {
    const conflict = new Error('El registro ha sido modificado por otro usuario.');
    conflict.name = 'ConcurrencyError';
    const patchDailyRecord = vi
      .fn()
      .mockResolvedValueOnce({
        result: {
          date: '2026-07-14',
          savedHere: false,
          state: 'not_saved',
          reason: 'blocked',
          concurrencyConflict: true,
          blockingError: conflict,
        },
      })
      .mockResolvedValueOnce(undefined);
    const freshRecord = {
      ...record(),
      rayenSyncHistory: [
        {
          id: 'other-run',
          startedAt: '2026-07-14T09:30:00.000Z',
          completedAt: '2026-07-14T09:31:00.000Z',
          by: 'Otra estación',
          status: 'complete',
          changes: { admissions: 0, updates: 0, moves: 0, discharges: 0, unchanged: 1 },
        },
      ],
    } as DailyRecord;
    const loadDailyRecord = vi.fn().mockResolvedValue(freshRecord);
    const currentRecordRef = { current: record() };
    const { result } = renderHook(() =>
      useRayenSyncAudit({
        currentRecordRef,
        patchDailyRecord,
        loadDailyRecord,
        actor: 'Operador HHR',
        now: () => new Date('2026-07-14T10:00:00.000Z'),
        createId: () => 'run-1',
      })
    );

    act(() => {
      result.current.startRun();
    });
    const stamped = result.current.applyRunToRecord(currentRecordRef.current, diff()).record;
    freshRecord.rayenSyncHistory!.push(stamped.rayenSyncHistory![0]!);
    await act(async () => {
      await result.current.completeRun(stamped, { total: 1, patched: 1, errors: [] });
    });

    expect(loadDailyRecord).toHaveBeenCalledWith('2026-07-14');
    expect(patchDailyRecord).toHaveBeenCalledTimes(2);
    expect(patchDailyRecord.mock.calls[1][0].partial.rayenSync).toBeUndefined();
    expect(patchDailyRecord.mock.calls[1][0].partial.rayenSyncHistory).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'other-run' }),
        expect.objectContaining({ id: 'run-1', status: 'complete' }),
      ])
    );
  });

  it('targets the run census date when completing after switching to another day', async () => {
    const patchDailyRecord = vi.fn().mockResolvedValue(undefined);
    const runDay = record();
    const otherDay: DailyRecord = {
      ...record(),
      date: '2026-07-13',
      rayenSync: {
        at: '2026-07-13T10:00:00.000Z',
        by: 'Operador sintético',
        runId: 'prior-day-run',
        status: 'complete',
      },
      rayenSyncHistory: [
        {
          id: 'prior-day-run',
          sourceDate: '2026-07-13',
          startedAt: '2026-07-13T09:59:00.000Z',
          completedAt: '2026-07-13T10:00:00.000Z',
          by: 'Operador sintético',
          status: 'complete',
        },
      ],
    };
    const currentRecordRef = { current: runDay };
    const { result } = renderHook(() =>
      useRayenSyncAudit({
        currentRecordRef,
        patchDailyRecord,
        actor: 'Operador sintético',
        now: () => new Date('2026-07-14T10:05:00.000Z'),
        createId: () => 'run-day-switch',
      })
    );

    act(() => {
      result.current.startRun();
    });
    const applied = result.current.applyRunToRecord(runDay, diff()).record;
    // Operator navigates to the previous day before clinical fill completes.
    currentRecordRef.current = otherDay;

    await act(async () => {
      await result.current.completeRun(applied, { total: 1, patched: 1, errors: [] });
    });

    expect(patchDailyRecord).toHaveBeenCalledTimes(1);
    expect(patchDailyRecord.mock.calls[0]?.[0]).toMatchObject({
      date: '2026-07-14',
      options: { baseRecord: expect.objectContaining({ date: '2026-07-14' }) },
      partial: {
        rayenSync: expect.objectContaining({ runId: 'run-day-switch', status: 'complete' }),
        rayenSyncHistory: [
          expect.objectContaining({
            id: 'run-day-switch',
            sourceDate: '2026-07-14',
            status: 'complete',
          }),
        ],
      },
    });
  });

  it('reloads and patches the run date when failing after switching to another day', async () => {
    const patchDailyRecord = vi.fn().mockResolvedValue(undefined);
    const runDay = record();
    const otherDay: DailyRecord = { ...record(), date: '2026-07-13' };
    const loadDailyRecord = vi.fn().mockResolvedValue(runDay);
    const currentRecordRef = { current: runDay };
    const { result } = renderHook(() =>
      useRayenSyncAudit({
        currentRecordRef,
        patchDailyRecord,
        loadDailyRecord,
        actor: 'Operador sintético',
        now: () => new Date('2026-07-14T10:05:00.000Z'),
        createId: () => 'failed-after-switch',
      })
    );

    act(() => {
      result.current.startRun();
    });
    currentRecordRef.current = otherDay;

    await act(async () => {
      await result.current.failRun('apply_failed', 'failed-after-switch');
    });

    expect(loadDailyRecord).toHaveBeenCalledWith('2026-07-14');
    expect(patchDailyRecord).toHaveBeenCalledTimes(1);
    expect(patchDailyRecord.mock.calls[0]?.[0]).toMatchObject({
      date: '2026-07-14',
      options: { baseRecord: expect.objectContaining({ date: '2026-07-14' }) },
      partial: {
        rayenSyncHistory: [
          expect.objectContaining({
            id: 'failed-after-switch',
            sourceDate: '2026-07-14',
            status: 'failed',
            failureReason: 'apply_failed',
          }),
        ],
      },
    });
  });
});
