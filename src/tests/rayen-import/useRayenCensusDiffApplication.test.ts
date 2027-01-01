// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { describe, expect, it, vi } from 'vitest';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { RayenSyncRun } from '@/features/rayen-import/workflow/rayenSyncHistory';
import type { RayenCensusPersistencePayload } from '@/features/rayen-import/workflow/rayenCensusPersistenceGuard';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import type { DailyRecordWriteLease } from '@/services/repositories/dailyRecordWriteCoordinator';
import { createRayenCensusDiffApplication } from '@/features/rayen-import/workflow/rayenCensusDiffApplication';
import { QueryClient } from '@tanstack/react-query';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';

const queryClient = new QueryClient();

type SaveDailyRecordFn = (
  record: DailyRecord,
  expectedLastUpdated: string,
  writeLease: DailyRecordWriteLease,
  baseRecord: DailyRecord
) => Promise<RayenCensusPersistencePayload>;

type CheckpointDailyRecordFn = DailyRecordRepositoryPort['updatePartial'];

const makeConfirmedResult = (confirmedRecord: DailyRecord): DailyRecordWriteResult => ({
  date: confirmedRecord.date,
  savedHere: true,
  state: 'confirmed',
  localCopy: 'current',
  confirmedRecord,
});

const baseRecord = {
  date: '2026-08-07',
  beds: {},
  discharges: [],
  transfers: [],
  cma: [],
  activeExtraBeds: [],
  lastUpdated: '2026-08-07T23:00:00.000Z',
} as DailyRecord;

const diff = {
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
} as CensusImportDiff;

describe('useRayenCensusDiffApplication', () => {
  it('persists a historical census with the revision of its base, not its new timestamp', async () => {
    const run: RayenSyncRun = {
      id: 'run-x-minus-one',
      startedAt: '2026-08-08T01:00:00.000Z',
      by: 'Operador HHR',
      sourceDate: '2026-08-07',
    };
    const saveDailyRecord = vi.fn<SaveDailyRecordFn>(
      async (record, _expectedLastUpdated, _writeLease, _baseRecord) => ({
        record,
        result: makeConfirmedResult(record),
      })
    );
    const applyRunToRecord = vi.fn((record: DailyRecord) => ({
      record: {
        ...record,
        rayenSync: {
          at: run.startedAt,
          by: run.by,
          runId: run.id,
          status: 'applied',
        },
        rayenSyncHistory: [
          {
            id: run.id,
            sourceDate: run.sourceDate,
            startedAt: run.startedAt,
            completedAt: '2026-08-08T01:00:05.000Z',
            by: run.by,
            status: 'applied',
            policy: { mode: 'preview', revision: 1, clinicalBatchMode: 'enforced' },
          },
        ],
      } as DailyRecord,
    }));
    const { result } = renderHook(() =>
      createRayenCensusDiffApplication({
        ensureRun: () => run,
        applyRunToRecord,
        saveDailyRecord,
        checkpointRepository: { updatePartial: vi.fn<CheckpointDailyRecordFn>() },
        queryClient,
        loadAuthoritativeRecord: vi.fn().mockResolvedValue(baseRecord),
        loadLocalRecord: vi.fn().mockResolvedValue({
          record: null,
          hasPendingWrites: true,
          hasPendingWritesForDate: true,
          writeState: 'active',
        }),
        recordRunPerformance: vi.fn(),
      })
    );

    await act(async () => {
      await result.current(baseRecord, diff, undefined, guardAuthoringSession());
    });

    const [savedRecord, expectedLastUpdated] = saveDailyRecord.mock.calls[0];
    expect(savedRecord.lastUpdated).not.toBe(baseRecord.lastUpdated);
    expect(expectedLastUpdated).toBe(baseRecord.lastUpdated);
    expect(saveDailyRecord.mock.calls[0].at(3)).toBe(baseRecord);
  });

  it('hands the server-confirmed revision to the clinical stage in the same execution', async () => {
    const run: RayenSyncRun = {
      id: 'run-first-pass-clinical',
      startedAt: '2026-08-08T01:00:00.000Z',
      by: 'Operador HHR',
      sourceDate: baseRecord.date,
    };
    const confirmedAt = '2026-08-08T01:00:05.000Z';
    const applyRunToRecord = vi.fn((record: DailyRecord) => ({
      record: {
        ...record,
        rayenSync: {
          at: run.startedAt,
          by: run.by,
          runId: run.id,
          status: 'applied',
        },
        rayenSyncHistory: [
          {
            id: run.id,
            sourceDate: run.sourceDate,
            startedAt: run.startedAt,
            completedAt: confirmedAt,
            by: run.by,
            status: 'applied',
            policy: { mode: 'preview', revision: 1, clinicalBatchMode: 'enforced' },
          },
        ],
      } as DailyRecord,
    }));
    const saveDailyRecord = vi.fn<SaveDailyRecordFn>();
    const checkpointDailyRecord = vi.fn<CheckpointDailyRecordFn>(async (_date, patch) => {
      const base = baseRecord;
      const confirmedRecord = {
        ...base,
        lastUpdated: confirmedAt,
        meta: { revision: 9 },
      } as DailyRecord;
      Object.assign(confirmedRecord, patch);
      return makeConfirmedResult(confirmedRecord);
    });
    const loadAuthoritativeRecord = vi.fn().mockResolvedValue(baseRecord);
    const { result } = renderHook(() =>
      createRayenCensusDiffApplication({
        ensureRun: () => run,
        applyRunToRecord,
        saveDailyRecord,
        checkpointRepository: { updatePartial: checkpointDailyRecord },
        queryClient,
        loadAuthoritativeRecord,
        loadLocalRecord: vi.fn().mockResolvedValue({
          record: null,
          hasPendingWrites: false,
          hasPendingWritesForDate: false,
          writeState: 'none',
        }),
        recordRunPerformance: vi.fn(),
      })
    );

    let applied: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      applied = await result.current(baseRecord, diff, undefined, guardAuthoringSession());
    });

    expect(applied?.record.lastUpdated).toBe(confirmedAt);
    expect(applied?.confirmedHandoff.acceptedRevision).toBe(confirmedAt);
    expect(applied?.confirmedHandoff.record).toBe(applied?.record);
    expect(applied?.confirmedHandoff.serverRevision).toBe(9);
    expect(applied?.structuralStage.status).toBe('confirmed');
    expect(applyRunToRecord).toHaveBeenCalledTimes(1);
    expect(checkpointDailyRecord).toHaveBeenCalledTimes(1);
    expect(loadAuthoritativeRecord).not.toHaveBeenCalled();
    expect(saveDailyRecord).not.toHaveBeenCalled();
  });

  it('relee la versión autoritativa cuando la confirmación del checkpoint llega sin el sello del run', async () => {
    const run: RayenSyncRun = {
      id: 'run-stale-confirmation',
      startedAt: '2026-08-08T01:00:00.000Z',
      by: 'Operador HHR',
      sourceDate: baseRecord.date,
    };
    const confirmedAt = '2026-08-08T01:00:05.000Z';
    const applyRunToRecord = vi.fn((record: DailyRecord) => ({
      record: {
        ...record,
        rayenSync: { at: run.startedAt, by: run.by, runId: run.id, status: 'applied' },
        rayenSyncHistory: [
          {
            id: run.id,
            sourceDate: run.sourceDate,
            startedAt: run.startedAt,
            completedAt: confirmedAt,
            by: run.by,
            status: 'applied',
          },
        ],
      } as DailyRecord,
    }));
    // El commit ocurrió, pero la confirmación devuelta es una lectura ANTERIOR
    // sin el sello (reproducido en vivo el 31-08: la verificación del handoff
    // marcaba fallida una corrida realmente commiteada).
    const staleConfirmation = {
      ...baseRecord,
      rayenSync: { runId: 'run-anterior', status: 'applied' },
    } as DailyRecord;
    const checkpointDailyRecord = vi.fn<CheckpointDailyRecordFn>(async () =>
      makeConfirmedResult(staleConfirmation)
    );
    const stampedAuthoritative = {
      ...applyRunToRecord(baseRecord).record,
      meta: { revision: 10 },
      lastUpdated: confirmedAt,
    } as DailyRecord;
    const loadAuthoritativeRecord = vi.fn().mockResolvedValueOnce(stampedAuthoritative);
    const { result } = renderHook(() =>
      createRayenCensusDiffApplication({
        ensureRun: () => run,
        applyRunToRecord,
        saveDailyRecord: vi.fn<SaveDailyRecordFn>(),
        checkpointRepository: { updatePartial: checkpointDailyRecord },
        queryClient,
        loadAuthoritativeRecord,
        loadLocalRecord: vi.fn().mockResolvedValue({
          record: null,
          hasPendingWrites: false,
          hasPendingWritesForDate: false,
          writeState: 'none',
        }),
        recordRunPerformance: vi.fn(),
      })
    );

    let applied: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      applied = await result.current(baseRecord, diff, undefined, guardAuthoringSession());
    });

    expect(loadAuthoritativeRecord).toHaveBeenCalledTimes(1);
    expect(applied?.confirmedHandoff.serverRevision).toBeUndefined();
    expect(applied?.confirmedHandoff.acceptedRevision).toBe(confirmedAt);
    expect(applied?.record.rayenSync?.runId).toBe(run.id);
    expect(applied?.structuralStage.status).toBe('confirmed');
  });

  it('rebases a metadata checkpoint on the latest server revision after CAS conflict and preserves newer audit history', async () => {
    const run: RayenSyncRun = {
      id: 'run-rebased-checkpoint',
      startedAt: '2026-08-08T01:00:00.000Z',
      by: 'Operador HHR',
      sourceDate: baseRecord.date,
    };
    const priorEvent = {
      id: 'run-prior-failure',
      sourceDate: baseRecord.date,
      startedAt: '2026-08-08T00:55:00.000Z',
      completedAt: '2026-08-08T00:55:04.000Z',
      by: run.by,
      status: 'failed',
      policy: { mode: 'preview', revision: 1, clinicalBatchMode: 'enforced' },
    };
    const authoritativeRecord = {
      ...baseRecord,
      lastUpdated: '2026-08-08T00:55:04.000Z',
      rayenSyncHistory: [priorEvent],
    } as DailyRecord;
    const applyRunToRecord = vi.fn((record: DailyRecord) => ({
      record: {
        ...record,
        rayenSync: {
          at: run.startedAt,
          by: run.by,
          runId: run.id,
          status: 'applied',
        },
        rayenSyncHistory: [
          ...(record.rayenSyncHistory ?? []),
          {
            id: run.id,
            sourceDate: run.sourceDate,
            startedAt: run.startedAt,
            completedAt: '2026-08-08T01:00:04.000Z',
            by: run.by,
            status: 'applied',
            policy: { mode: 'preview', revision: 1, clinicalBatchMode: 'enforced' },
          },
        ],
      } as DailyRecord,
    }));
    const checkpointDailyRecord = vi.fn<CheckpointDailyRecordFn>(async (_date, patch, options) => {
      if (options?.baseRecord?.lastUpdated !== authoritativeRecord.lastUpdated) {
        const conflict = new Error('Versión desactualizada');
        conflict.name = 'ConcurrencyError';
        throw conflict;
      }
      return makeConfirmedResult({
        ...(options?.baseRecord ?? baseRecord),
        ...patch,
        lastUpdated: '2026-08-08T01:00:05.000Z',
      } as DailyRecord);
    });
    const loadAuthoritativeRecord = vi.fn().mockResolvedValue(authoritativeRecord);
    const { result } = renderHook(() =>
      createRayenCensusDiffApplication({
        ensureRun: () => run,
        applyRunToRecord,
        saveDailyRecord: vi.fn<SaveDailyRecordFn>(),
        checkpointRepository: { updatePartial: checkpointDailyRecord },
        queryClient,
        loadAuthoritativeRecord,
        loadLocalRecord: vi.fn().mockResolvedValue({
          record: baseRecord,
          hasPendingWrites: false,
          hasPendingWritesForDate: false,
          writeState: 'none',
        }),
        recordRunPerformance: vi.fn(),
      })
    );

    await act(async () => {
      await result.current(baseRecord, diff, undefined, guardAuthoringSession());
    });

    expect(applyRunToRecord).toHaveBeenCalledTimes(2);
    expect(checkpointDailyRecord).toHaveBeenCalledTimes(2);
    const [, patch, options] = checkpointDailyRecord.mock.calls[1];
    expect(options?.baseRecord).toBe(authoritativeRecord);
    expect((patch as { rayenSyncHistory: unknown[] }).rayenSyncHistory).toEqual([
      priorEvent,
      expect.objectContaining({ id: run.id, status: 'applied' }),
    ]);
    // Reloads only once on conflict; committed receipt carries the run stamp so no defence reread.
    expect(loadAuthoritativeRecord).toHaveBeenCalledOnce();
  });

  it('rejects a metadata checkpoint when the authoritative structure changed after planning', async () => {
    const changedRemote = asStoredDailyRecordShape({
      ...baseRecord,
      beds: { R1: { id: 'R1', name: 'R1', status: 'available' } },
      lastUpdated: '2026-08-08T00:59:00.000Z',
    });
    const checkpointDailyRecord = vi.fn<CheckpointDailyRecordFn>(async () => {
      const conflict = new Error('Versión desactualizada');
      conflict.name = 'ConcurrencyError';
      throw conflict;
    });
    const { result } = renderHook(() =>
      createRayenCensusDiffApplication({
        ensureRun: (): RayenSyncRun => ({
          id: 'run-stale-plan',
          startedAt: '2026-08-08T01:00:00.000Z',
          by: 'Operador HHR',
          sourceDate: baseRecord.date,
        }),
        applyRunToRecord: record => ({ record }),
        saveDailyRecord: vi.fn<SaveDailyRecordFn>(),
        checkpointRepository: { updatePartial: checkpointDailyRecord },
        queryClient,
        loadAuthoritativeRecord: vi.fn().mockResolvedValue(changedRemote),
        loadLocalRecord: vi.fn().mockResolvedValue({
          record: baseRecord,
          hasPendingWrites: false,
          hasPendingWritesForDate: false,
          writeState: 'none',
        }),
        recordRunPerformance: vi.fn(),
      })
    );

    let rejection: unknown;
    await act(async () => {
      try {
        await result.current(baseRecord, diff, undefined, guardAuthoringSession());
      } catch (error) {
        rejection = error;
      }
    });

    expect(rejection).toMatchObject({ name: 'ConcurrencyError' });
    expect(checkpointDailyRecord).toHaveBeenCalledTimes(1);
  });

  it('keeps the full structural save when a local write remains queued', async () => {
    const run: RayenSyncRun = {
      id: 'run-pending-local',
      startedAt: '2026-08-08T01:00:00.000Z',
      by: 'Operador HHR',
      sourceDate: baseRecord.date,
    };
    const stamped = {
      ...baseRecord,
      rayenSync: {
        at: run.startedAt,
        by: run.by,
        runId: run.id,
        status: 'applied',
      },
      rayenSyncHistory: [
        {
          id: run.id,
          sourceDate: run.sourceDate,
          startedAt: run.startedAt,
          by: run.by,
          status: 'applied',
          policy: { mode: 'preview', revision: 1, clinicalBatchMode: 'enforced' },
        },
      ],
    } as DailyRecord;
    const saveDailyRecord = vi.fn<SaveDailyRecordFn>(async () => ({
      record: stamped,
      result: makeConfirmedResult(stamped),
    }));
    const checkpointDailyRecord = vi.fn<CheckpointDailyRecordFn>();
    const { result } = renderHook(() =>
      createRayenCensusDiffApplication({
        ensureRun: () => run,
        applyRunToRecord: () => ({ record: stamped }),
        saveDailyRecord,
        checkpointRepository: { updatePartial: checkpointDailyRecord },
        queryClient,
        loadAuthoritativeRecord: vi.fn().mockResolvedValue(baseRecord),
        loadLocalRecord: vi.fn().mockResolvedValue({
          record: baseRecord,
          hasPendingWrites: true,
          hasPendingWritesForDate: true,
          writeState: 'none',
        }),
        recordRunPerformance: vi.fn(),
      })
    );

    await act(async () => {
      await result.current(baseRecord, diff, undefined, guardAuthoringSession());
    });

    expect(saveDailyRecord).toHaveBeenCalledTimes(1);
    expect(checkpointDailyRecord).not.toHaveBeenCalled();
  });

  it('keeps the full save when another revision for the date remains queued', async () => {
    const run: RayenSyncRun = {
      id: 'run-date-pending',
      startedAt: '2026-08-08T01:00:00.000Z',
      by: 'Operador HHR',
      sourceDate: baseRecord.date,
    };
    const stamped = {
      ...baseRecord,
      rayenSync: {
        at: run.startedAt,
        by: run.by,
        runId: run.id,
        status: 'applied',
      },
      rayenSyncHistory: [
        {
          id: run.id,
          sourceDate: run.sourceDate,
          startedAt: run.startedAt,
          by: run.by,
          status: 'applied',
          policy: { mode: 'preview', revision: 1, clinicalBatchMode: 'enforced' },
        },
      ],
    } as DailyRecord;
    const saveDailyRecord = vi.fn<SaveDailyRecordFn>(async record => ({
      record,
      result: makeConfirmedResult(record),
    }));
    const checkpointDailyRecord = vi.fn<CheckpointDailyRecordFn>();
    const { result } = renderHook(() =>
      createRayenCensusDiffApplication({
        ensureRun: () => run,
        applyRunToRecord: () => ({ record: stamped }),
        saveDailyRecord,
        checkpointRepository: { updatePartial: checkpointDailyRecord },
        queryClient,
        loadAuthoritativeRecord: vi.fn().mockResolvedValue(baseRecord),
        loadLocalRecord: vi.fn().mockResolvedValue({
          record: baseRecord,
          hasPendingWrites: false,
          hasPendingWritesForDate: true,
          writeState: 'none',
        }),
        recordRunPerformance: vi.fn(),
      })
    );

    await act(async () => {
      await result.current(baseRecord, diff, undefined, guardAuthoringSession());
    });

    expect(saveDailyRecord).toHaveBeenCalledTimes(1);
    expect(checkpointDailyRecord).not.toHaveBeenCalled();
  });
});
