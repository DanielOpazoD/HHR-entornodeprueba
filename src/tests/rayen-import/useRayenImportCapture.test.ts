// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { createExecutionHarness } from './support/executionHarness';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRayenImportCapture } from '@/features/rayen-import/hooks/useRayenImportCapture';
import { INITIAL_RAYEN_IMPORT_STATE } from '@/features/rayen-import/workflow/rayenImportState';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  INITIAL_RAYEN_SYNC_EXECUTION_STATE,
  rayenSyncExecutionReducer,
  type RayenSyncExecutionAction,
  type RayenSyncExecutionState,
} from '@/features/rayen-import/workflow/rayenSyncExecutionState';
import {
  createRayenSyncRunRegistry,
  stepRayenSyncExecution,
} from '@/features/rayen-import/workflow/rayenSyncRunRegistry';

const bridge = vi.hoisted(() => ({
  subscribeSnapshots: vi.fn(() => vi.fn()),
  subscribeErrors: vi.fn(() => vi.fn()),
}));

vi.mock('@/features/rayen-import/bridge/rayenSnapshotBridge', () => ({
  subscribeToRayenSnapshots: bridge.subscribeSnapshots,
  subscribeToRayenImportErrors: bridge.subscribeErrors,
}));

vi.mock('@/features/rayen-import/workflow/reportDateHelpers', () => ({
  HISTORICAL_SYNC_UNSUPPORTED_MESSAGE:
    'La sincronización con Eloísa solo está disponible para el censo del día actual. Para corregir egresos de días previos, sincroniza desde el censo de hoy.',
  toIsoReportDate: (candidate: DailyRecord) => candidate.date,
  resolveSyncReportRequest: (candidate: DailyRecord) =>
    candidate.date === '2026-08-03'
      ? {
          target: {
            kind: 'unsupported',
            calendarDay: '2026-08-02',
            clinicalDay: '2026-08-02',
            lookbackDays: -1,
          },
          range: { dateStart: candidate.date, dateEnd: candidate.date },
        }
      : {
          target: {
            kind: 'current',
            calendarDay: '2026-08-02',
            clinicalDay: '2026-08-02',
            lookbackDays: 0,
          },
          range: { dateStart: '2026-08-02', dateEnd: '2026-08-02' },
        },
}));

const record = {
  date: '2026-08-02',
  beds: {},
  discharges: [],
  transfers: [],
  cma: [],
  lastUpdated: '2026-08-02T09:00:00.000Z',
  activeExtraBeds: [],
} as DailyRecord;
const policy = { mode: 'preview' as const, clinicalBatchMode: 'enforced' as const, revision: 3 };

describe('useRayenImportCapture', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([false, true])('reads the selected day once (early=%s)', async early => {
    const setState = vi.fn();
    const setStaffingProposal = vi.fn();
    const setStaffingProposalError = vi.fn();
    const startRequest = vi.fn();
    const startRun = vi.fn(() => ({
      id: 'run-1',
      startedAt: '2026-08-02T10:00:00.000Z',
      by: 'Operador HHR',
      sourceDate: '2026-08-02',
    }));
    const recordRunPerformance = vi.fn();
    const getRunId = vi.fn().mockReturnValue('run-1');
    const freshRecord = { ...record, lastUpdated: '2026-08-02T09:30:00.000Z' };
    const loadFreshRecord = vi.fn().mockResolvedValue(freshRecord);
    const previewSnapshot = vi.fn();
    const execution = createExecutionHarness();
    const preparedSyncContextRef = execution.run.prepared;
    const { result } = renderHook(() =>
      useRayenImportCapture({
        execution: execution.execution,
        currentRecord: record,
        policy,
        policyStatus: 'ready',
        setState,
        setStaffingProposal,
        setStaffingProposalError,
        syncRequestController: { start: startRequest, cancel: vi.fn(), getRunId },
        loadFreshRecord,
        startRun,
        failRun: vi.fn().mockResolvedValue(undefined),
        recordRunPerformance,
        previewSnapshot,
      })
    );

    await act(async () => {
      await result.current(
        { connection: 'ready', report: null, message: 'ok', canSync: true },
        undefined,
        early ? { census: Promise.resolve(freshRecord) } : undefined
      );
    });

    expect(execution.executionRef.current.stage).toEqual({ type: 'capturing' });
    expect(bridge.subscribeSnapshots).toHaveBeenCalledWith(expect.any(Function));
    // Sin exigencia propia del intento, la política global gobierna sola.
    expect(startRun).toHaveBeenCalledWith(
      { connection: 'ready', report: null, message: 'ok', canSync: true },
      undefined,
      policy,
      undefined
    );
    expect(startRequest).toHaveBeenCalledWith(
      '2026-08-02',
      '2026-08-02',
      'run-1',
      expect.any(Function)
    );
    expect(recordRunPerformance).toHaveBeenCalledWith({ counters: { requests: 1 } }, 'run-1');
    if (early) expect(loadFreshRecord).not.toHaveBeenCalled();
    else expect(loadFreshRecord).toHaveBeenCalledWith('2026-08-02');
    expect(preparedSyncContextRef.current).toEqual(
      expect.objectContaining({
        record: freshRecord,
        target: expect.objectContaining({ clinicalDay: '2026-08-02' }),
      })
    );
    const stateUpdater = setState.mock.calls.at(-1)?.[0] as (
      state: typeof INITIAL_RAYEN_IMPORT_STATE
    ) => typeof INITIAL_RAYEN_IMPORT_STATE;
    expect(stateUpdater(INITIAL_RAYEN_IMPORT_STATE)).toEqual(
      expect.objectContaining({ error: null })
    );

    const [onSnapshot] = bridge.subscribeSnapshots.mock.calls[0] as unknown as [
      (snapshot: unknown, bundle: unknown, requestId: string) => void,
    ];
    act(() => onSnapshot('snapshot', 'bundle', 'request-1'));
    expect(getRunId).toHaveBeenCalledWith('request-1');
    expect(previewSnapshot).toHaveBeenCalledWith('snapshot', 'bundle', 'run-1', 'request-1');
  });

  it('ignores a second start while the freshest census is still loading', async () => {
    let resolveFreshRecord!: (value: DailyRecord) => void;
    const loadFreshRecord = vi.fn(
      () => new Promise<DailyRecord>(resolve => (resolveFreshRecord = resolve))
    );
    const startRun = vi.fn(() => ({
      id: 'run-1',
      startedAt: '2026-08-02T10:00:00.000Z',
      by: 'Operador HHR',
      sourceDate: '2026-08-02',
    }));
    const startRequest = vi.fn();
    const { result } = renderHook(() =>
      useRayenImportCapture({
        execution: createExecutionHarness().execution,
        currentRecord: record,
        policy,
        policyStatus: 'ready',
        setState: vi.fn(),
        setStaffingProposal: vi.fn(),
        setStaffingProposalError: vi.fn(),
        syncRequestController: {
          start: startRequest,
          cancel: vi.fn(),
          getRunId: vi.fn().mockReturnValue('run-1'),
        },
        loadFreshRecord,
        startRun,
        failRun: vi.fn().mockResolvedValue(undefined),
        recordRunPerformance: vi.fn(),
        previewSnapshot: vi.fn(),
      })
    );

    let firstStart!: Promise<unknown>;
    await act(async () => {
      firstStart = result.current({
        connection: 'ready',
        report: null,
        message: 'ok',
        canSync: true,
      });
      await result.current({ connection: 'ready', report: null, message: 'ok', canSync: true });
    });
    resolveFreshRecord(record);
    await act(async () => firstStart);

    expect(startRun).toHaveBeenCalledOnce();
    expect(loadFreshRecord).toHaveBeenCalledOnce();
    expect(startRequest).toHaveBeenCalledOnce();
  });

  it('does not supersede an active correlated capture on a repeated click', async () => {
    const activeContext = {
      runId: 'run-active',
      requestId: 'request-active',
      selectedDate: record.date,
      clinicalDay: record.date,
      timeZone: 'Pacific/Easter' as const,
      target: 'current' as const,
      lookbackDays: 0,
      baseRevision: record.lastUpdated,
      policy,
      policyRevision: policy.revision,
      queryRange: { dateStart: record.date, dateEnd: record.date },
      preparedAt: '2026-08-02T10:00:00.000Z',
    };
    const executionRef: { current: RayenSyncExecutionState } = {
      current: rayenSyncExecutionReducer(
        rayenSyncExecutionReducer(INITIAL_RAYEN_SYNC_EXECUTION_STATE, {
          type: 'prepare',
          runId: activeContext.runId,
          selectedDate: activeContext.selectedDate,
        }),
        { type: 'activate', context: activeContext }
      ),
    };
    const startRun = vi.fn();
    const startRequest = vi.fn();
    const { result } = renderHook(() =>
      useRayenImportCapture({
        currentRecord: record,
        policy,
        policyStatus: 'ready',
        execution: {
          ref: executionRef,
          dispatch: vi.fn(),
          run: createRayenSyncRunRegistry(),
        },
        setState: vi.fn(),
        setStaffingProposal: vi.fn(),
        setStaffingProposalError: vi.fn(),
        syncRequestController: {
          start: startRequest,
          cancel: vi.fn(),
          getRunId: vi.fn().mockReturnValue(activeContext.runId),
        },
        loadFreshRecord: vi.fn().mockResolvedValue(record),
        startRun,
        failRun: vi.fn().mockResolvedValue(undefined),
        recordRunPerformance: vi.fn(),
        previewSnapshot: vi.fn(),
      })
    );

    await act(async () => {
      await result.current({ connection: 'ready', report: null, message: 'ok', canSync: true });
    });

    expect(startRun).not.toHaveBeenCalled();
    expect(startRequest).not.toHaveBeenCalled();
    expect(executionRef.current.context?.runId).toBe(activeContext.runId);
    expect(executionRef.current.stage).toEqual({ type: 'capturing' });
  });

  it('does not start an obsolete extension request when the execution is cancelled while loading', async () => {
    let resolveFreshRecord!: (value: DailyRecord) => void;
    const loadFreshRecord = vi.fn(
      () => new Promise<DailyRecord>(resolve => (resolveFreshRecord = resolve))
    );
    const startRequest = vi.fn();
    const executionRef: { current: RayenSyncExecutionState } = {
      current: INITIAL_RAYEN_SYNC_EXECUTION_STATE,
    };
    const runRegistry = createRayenSyncRunRegistry();
    const dispatchExecution = vi.fn((action: RayenSyncExecutionAction) => {
      executionRef.current = stepRayenSyncExecution(executionRef.current, action, runRegistry);
    });
    const preparedSyncContextRef = runRegistry.prepared;
    const failRun = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() =>
      useRayenImportCapture({
        currentRecord: record,
        policy,
        policyStatus: 'ready',
        execution: {
          ref: executionRef,
          dispatch: dispatchExecution,
          run: runRegistry,
        },
        setState: vi.fn(),
        setStaffingProposal: vi.fn(),
        setStaffingProposalError: vi.fn(),
        syncRequestController: {
          start: startRequest,
          cancel: vi.fn(),
          getRunId: vi.fn().mockReturnValue('run-1'),
        },
        loadFreshRecord,
        startRun: vi.fn(() => ({
          id: 'run-1',
          startedAt: '2026-08-02T10:00:00.000Z',
          by: 'Operador HHR',
          sourceDate: '2026-08-02',
        })),
        failRun,
        recordRunPerformance: vi.fn(),
        previewSnapshot: vi.fn(),
      })
    );

    let pendingStart!: Promise<unknown>;
    await act(async () => {
      pendingStart = result.current({
        connection: 'ready',
        report: null,
        message: 'ok',
        canSync: true,
      });
      await Promise.resolve();
    });
    act(() => dispatchExecution({ type: 'cancel', runId: 'run-1' }));
    resolveFreshRecord(record);
    await act(async () => pendingStart);

    expect(executionRef.current.stage).toEqual({ type: 'cancelled' });
    expect(startRequest).not.toHaveBeenCalled();
    expect(preparedSyncContextRef.current).toBeNull();
    expect(failRun).not.toHaveBeenCalled();
  });

  it.each([false, true])('fails a refused day read (early=%s)', async early => {
    const failRun = vi.fn().mockResolvedValue(undefined);
    const setState = vi.fn();
    const startRequest = vi.fn();
    const { result } = renderHook(() =>
      useRayenImportCapture({
        execution: createExecutionHarness().execution,
        currentRecord: record,
        policy,
        policyStatus: 'ready',
        setState,
        setStaffingProposal: vi.fn(),
        setStaffingProposalError: vi.fn(),
        syncRequestController: {
          start: startRequest,
          cancel: vi.fn(),
          getRunId: vi.fn().mockReturnValue('run-1'),
        },
        loadFreshRecord: vi.fn().mockRejectedValue(new Error('lectura fallida')),
        startRun: vi.fn(() => ({
          id: 'run-1',
          startedAt: '2026-08-02T10:00:00.000Z',
          by: 'Operador HHR',
          sourceDate: '2026-08-02',
        })),
        failRun,
        recordRunPerformance: vi.fn(),
        previewSnapshot: vi.fn(),
      })
    );

    await act(async () => {
      await result.current(
        { connection: 'ready', report: null, message: 'ok', canSync: true },
        undefined,
        early ? { census: Promise.reject(new Error('lectura inicial fallida')) } : undefined
      );
    });

    expect(startRequest).not.toHaveBeenCalled();
    expect(failRun).toHaveBeenCalledWith('snapshot_error', 'run-1');
    const stateUpdater = setState.mock.calls.at(-1)?.[0] as (
      state: typeof INITIAL_RAYEN_IMPORT_STATE
    ) => typeof INITIAL_RAYEN_IMPORT_STATE;
    expect(stateUpdater(INITIAL_RAYEN_IMPORT_STATE)).toEqual(
      expect.objectContaining({ error: early ? 'lectura inicial fallida' : 'lectura fallida' })
    );
  });

  it('rejects a future target before starting an extension request', async () => {
    const unsupportedRecord = { ...record, date: '2026-08-03' };
    const failRun = vi.fn().mockResolvedValue(undefined);
    const setState = vi.fn();
    const startRequest = vi.fn();
    const { result } = renderHook(() =>
      useRayenImportCapture({
        execution: createExecutionHarness().execution,
        currentRecord: unsupportedRecord,
        policy,
        policyStatus: 'ready',
        setState,
        setStaffingProposal: vi.fn(),
        setStaffingProposalError: vi.fn(),
        syncRequestController: {
          start: startRequest,
          cancel: vi.fn(),
          getRunId: vi.fn().mockReturnValue('run-unsupported'),
        },
        loadFreshRecord: vi.fn().mockResolvedValue(unsupportedRecord),
        startRun: vi.fn(() => ({
          id: 'run-unsupported',
          startedAt: '2026-08-02T10:00:00.000Z',
          by: 'Operador HHR',
          sourceDate: unsupportedRecord.date,
        })),
        failRun,
        recordRunPerformance: vi.fn(),
        previewSnapshot: vi.fn(),
      })
    );

    await act(async () => {
      await result.current({ connection: 'ready', report: null, message: 'ok', canSync: true });
    });

    expect(startRequest).not.toHaveBeenCalled();
    expect(failRun).toHaveBeenCalledWith('snapshot_error', 'run-unsupported');
    const stateUpdater = setState.mock.calls.at(-1)?.[0] as (
      state: typeof INITIAL_RAYEN_IMPORT_STATE
    ) => typeof INITIAL_RAYEN_IMPORT_STATE;
    expect(stateUpdater(INITIAL_RAYEN_IMPORT_STATE)).toEqual(
      expect.objectContaining({
        error: expect.stringContaining('Selecciona una fecha de censo válida para el día actual.'),
      })
    );
  });

  it('terminalizes the correlated run when its extension request times out', async () => {
    const setState = vi.fn();
    const startRequest = vi.fn();
    const failRun = vi.fn().mockResolvedValue(undefined);
    const recordRunPerformance = vi.fn();
    const harness = createExecutionHarness();
    const preparedSyncContextRef = harness.run.prepared;
    const { result } = renderHook(() =>
      useRayenImportCapture({
        execution: harness.execution,
        currentRecord: record,
        policy,
        policyStatus: 'ready',
        setState,
        setStaffingProposal: vi.fn(),
        setStaffingProposalError: vi.fn(),
        syncRequestController: {
          start: startRequest,
          cancel: vi.fn(),
          getRunId: vi.fn().mockReturnValue('run-1'),
        },
        loadFreshRecord: vi.fn().mockResolvedValue(record),
        startRun: vi.fn(() => ({
          id: 'run-1',
          startedAt: '2026-08-02T10:00:00.000Z',
          by: 'Operador HHR',
          sourceDate: '2026-08-02',
        })),
        failRun,
        recordRunPerformance,
        previewSnapshot: vi.fn(),
      })
    );

    await act(async () => {
      await result.current({ connection: 'ready', report: null, message: 'ok', canSync: true });
    });
    const onTimeout = startRequest.mock.calls[0]?.[3] as () => void;

    act(() => onTimeout());

    expect(preparedSyncContextRef.current).toBeNull();
    expect(recordRunPerformance).toHaveBeenCalledWith({ counters: { timeouts: 1 } }, 'run-1');
    expect(failRun).toHaveBeenCalledWith(
      'snapshot_timeout',
      'run-1',
      undefined,
      'capture_no_answer'
    );
    const stateUpdater = setState.mock.calls.at(-1)?.[0] as (
      state: typeof INITIAL_RAYEN_IMPORT_STATE
    ) => typeof INITIAL_RAYEN_IMPORT_STATE;
    expect(stateUpdater(INITIAL_RAYEN_IMPORT_STATE)).toEqual(
      expect.objectContaining({ error: expect.any(String) })
    );
  });
});
