// @vitest-environment jsdom
import type { RefObject } from 'react';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { RayenSyncBundle } from '@/features/rayen-import/contracts/rayenSnapshot';
import type { ApplyResult, SkippedOp } from '@/features/rayen-import/domain/applyCensusImportDiff';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RayenImportState } from '@/features/rayen-import/workflow/rayenImportState';
import {
  RayenHistoricalCorrectionAfterCommitError,
  RayenStructuralPlanChangedError,
  type ConfirmedRayenImportResult,
} from '@/features/rayen-import/workflow/confirmRayenImport';
import type { ApplyRayenCensusDiff } from '@/features/rayen-import/workflow/rayenCensusDiffApplication';
import type { PreparedRayenSyncContext } from '@/features/rayen-import/workflow/rayenSyncTemporalContext';
import {
  RAYEN_SYNC_TIME_ZONE,
  type RayenSyncExecutionAction,
  type RayenSyncExecutionState,
} from '@/features/rayen-import/workflow/rayenSyncExecutionState';
import {
  stepRayenSyncExecution,
  type RayenSyncRunRegistry,
} from '@/features/rayen-import/workflow/rayenSyncRunRegistry';
import { RayenPlanningStop } from '@/features/rayen-import/domain/rayenPlanningStop';
import { createRayenSnapshotPreview } from '@/features/rayen-import/workflow/rayenSnapshotPreview';
import { useTreatingPhysicianCatalogSync } from '@/features/rayen-import/hooks/useTreatingPhysicianCatalogSync';
import { createMockDailyRecordRepositoryPort } from '@/tests/factories/dailyRecordPortMocks';

const mocks = vi.hoisted(() => ({
  savePhysicians: vi.fn(),
  validateEvidence: vi.fn(),
  applyConfirmedRayenImport: vi.fn(),
  prepareRayenStructuralPlan: vi.fn(),
}));

vi.mock('@/features/rayen-import/workflow/confirmRayenImport', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/rayen-import/workflow/confirmRayenImport')>()),
  applyConfirmedRayenImport: mocks.applyConfirmedRayenImport,
}));

vi.mock('@/features/rayen-import/workflow/prepareRayenStructuralPlan', () => ({
  prepareRayenStructuralPlan: mocks.prepareRayenStructuralPlan,
}));

vi.mock('@/hooks/useStaffQuery', () => ({
  useProfessionalsQuery: () => ({ data: [], isSuccess: true }),
  useSaveProfessionalsMutation: () => ({ mutate: mocks.savePhysicians }),
}));

vi.mock(
  '@/features/rayen-import/workflow/rayenSnapshotPreviewPreparation',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('@/features/rayen-import/workflow/rayenSnapshotPreviewPreparation')
    >()),
    createRayenPlanningMetrics: () => ({
      reconciliationStartedAt: Date.now(),
      counters: { requests: 0, cacheHits: 0, timeouts: 0 },
      measureEvidence: async <T>(operation: () => Promise<T>) => operation(),
      getHistoricalEvidenceMs: () => 0,
    }),
    prepareRayenSnapshotEvidence: () =>
      mocks.validateEvidence() ?? {
        valid: true,
        isHistoricalDay: false,
        reportDate: '2026-08-25',
      },
  })
);

const record = {
  date: '2026-08-25',
  beds: {},
  discharges: [],
  transfers: [],
  cma: [],
  activeExtraBeds: [],
  lastUpdated: '2026-08-25T09:00:00.000Z',
} as DailyRecord;

const noChangeDiff = {
  admissions: [],
  updates: [],
  moves: [],
  discharges: [],
  pendingAdministrativeDischarges: [],
  conflicts: [],
  unchangedCount: 1,
  summary: {
    admissions: 0,
    updates: 0,
    moves: 0,
    discharges: 0,
    pendingAdministrativeDischarges: 0,
    conflicts: 0,
    unchanged: 1,
  },
} as CensusImportDiff;

const admissionDiff = {
  ...noChangeDiff,
  admissions: [{ bedId: 'R1' }],
  unchangedCount: 0,
  summary: { ...noChangeDiff.summary, admissions: 1, unchanged: 0 },
} as CensusImportDiff;

const committedResult = (
  diff: CensusImportDiff,
  {
    skipped = [],
    confirmedHandoff = { source: 'snapshot-commit' },
  }: { skipped?: SkippedOp[]; confirmedHandoff?: Record<string, unknown> } = {}
): ConfirmedRayenImportResult<ApplyResult> & { confirmedHandoff: Record<string, unknown> } => ({
  record,
  applied: { admissions: 0, updates: 0, moves: 0, discharges: 0 },
  appliedDiff: diff,
  skipped,
  historicalCorrectionsPending: false,
  confirmedHandoff,
});

const snapshot = {
  capturedAt: '2026-08-25T10:00:00.000Z',
  facilityId: 1342,
  encounters: [],
  physicians: [{ practitionerId: 'test-1', displayName: 'Médico de prueba' }],
};

const emptyBundle: RayenSyncBundle = {
  id: 'bundle-1',
  startedAt: '2026-08-25T09:59:50.000Z',
  completedAt: '2026-08-25T10:00:00.000Z',
  facilityId: 1342,
  dateStart: record.date,
  dateEnd: record.date,
  fichaMedicoCapturedAt: '2026-08-25T10:00:00.000Z',
  gestionCamasCapturedAt: '2026-08-25T10:00:00.000Z',
  sourceSkewMs: 0,
  egresoRows: [],
};

const initialState: RayenImportState = {
  diff: null,
  isPreviewOpen: false,
  result: null,
  hasSkippedItems: false,
  error: null,
};

const renderPreview = ({
  dailyRecord = createMockDailyRecordRepositoryPort(),
  monotonicNow = Date.now,
  reviewRequirement,
  loadInvalidEpisodeIds = vi.fn().mockResolvedValue(new Set<string>()),
}: {
  dailyRecord?: ReturnType<typeof createMockDailyRecordRepositoryPort>;
  monotonicNow?: () => number;
  reviewRequirement?: 'day_bootstrap';
  loadInvalidEpisodeIds?: () => Promise<ReadonlySet<string>>;
} = {}) => {
  const setState = vi.fn();
  const runClinicalStage = vi.fn().mockResolvedValue({ status: 'complete' });
  const failRun = vi.fn().mockResolvedValue(undefined);
  const recordRunPerformance = vi.fn();
  const preparedSyncContextRef: RefObject<PreparedRayenSyncContext | null> = {
    current: {
      runId: 'run-1',
      record,
      selectedDate: record.date,
      target: {
        kind: 'current',
        calendarDay: record.date,
        clinicalDay: record.date,
        lookbackDays: 0,
      },
      range: { dateStart: record.date, dateEnd: record.date },
      preparedAt: '2026-08-25T10:00:00.000Z',
    },
  };
  const executionRef: RefObject<RayenSyncExecutionState> = {
    current: {
      context: {
        runId: 'run-1',
        requestId: 'request-1',
        selectedDate: record.date,
        clinicalDay: record.date,
        timeZone: RAYEN_SYNC_TIME_ZONE,
        target: 'current',
        lookbackDays: 0,
        baseRevision: record.lastUpdated,
        policy: { mode: 'preview', clinicalBatchMode: 'enforced', revision: 1 },
        policyRevision: 1,
        queryRange: { dateStart: record.date, dateEnd: record.date },
        preparedAt: '2026-08-25T10:00:00.000Z',
      },
      pending: { runId: 'run-1', selectedDate: record.date },
      stage: { type: 'planning_structure' },
      outcome: { structuralConflicts: 0, skippedItems: 0 },
    },
  };
  const structuralReplanRef = { current: null };
  const structuralPersistenceExecutionKeysRef = { current: new Set<string>() };
  const runRegistry: RayenSyncRunRegistry = {
    prepared: preparedSyncContextRef,
    replan: structuralReplanRef,
    persisting: structuralPersistenceExecutionKeysRef.current,
  };
  const dispatchExecution = vi.fn((action: RayenSyncExecutionAction) => {
    executionRef.current = stepRayenSyncExecution(executionRef.current, action, runRegistry);
  });
  const run = {
    id: 'run-1',
    sourceDate: record.date,
    startedAt: '2026-08-25T10:00:00.000Z',
    by: 'Operador HHR',
    policy: { mode: 'preview' as const, clinicalBatchMode: 'enforced' as const, revision: 1 },
    reviewRequirement,
  };
  const hook = renderHook(() => {
    const prepareTreatingPhysicianSnapshot = useTreatingPhysicianCatalogSync();
    return createRayenSnapshotPreview({
      clearSyncTimeout: vi.fn(),
      getRun: vi.fn().mockReturnValue(run),
      loadInvalidEpisodeIds,
      prepareTreatingPhysicianSnapshot,
      monotonicNow,
      persistence: {
        dailyRecord,
        isAdmin: false,
        setState,
        execution: {
          ref: executionRef,
          dispatch: dispatchExecution,
          run: runRegistry,
        },
        selectedDateRef: { current: record.date },
        applyDiff: vi.fn<ApplyRayenCensusDiff>(),
        runClinicalStage,
        audit: {
          failRun,
          ensureRun: vi.fn().mockReturnValue(run),
          recordRunPerformance,
        },
        runSerializedPersistence: operation => operation(),
        loadAuthoritativeStructuralRecord: vi.fn(),
      },
    });
  });
  return {
    ...hook,
    dispatchExecution,
    executionRef,
    failRun,
    preparedSyncContextRef,
    recordRunPerformance,
    runClinicalStage,
    setState,
    structuralReplanRef,
    structuralPersistenceExecutionKeysRef,
  };
};

const appliedState = (setState: ReturnType<typeof vi.fn>): RayenImportState =>
  setState.mock.calls.reduce(
    (state, [update]) => (typeof update === 'function' ? update(state) : update),
    initialState
  );

// Control Date only; preserve native timers and asynchronous I/O.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-09-30T12:00:00.000Z'));
});
afterEach(() => vi.useRealTimers());

describe('useRayenSnapshotPreview structural persistence routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects an unrelated capture without publishing physicians', async () => {
    mocks.validateEvidence.mockReturnValueOnce({ valid: false, error: 'Captura de otro turno' });
    const harness = renderPreview();
    await act(async () => harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1'));
    expect(harness.failRun).toHaveBeenCalledWith('apply_failed', 'run-1');
    expect(mocks.prepareRayenStructuralPlan).not.toHaveBeenCalled();
    expect(mocks.savePhysicians).not.toHaveBeenCalled();
  });

  it('does not save discovered physicians if reconciliation refuses the census', async () => {
    mocks.prepareRayenStructuralPlan.mockRejectedValueOnce(
      new RayenPlanningStop('Fecha incorrecta')
    );
    const harness = renderPreview();
    await act(async () => harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1'));
    expect(harness.failRun).toHaveBeenCalledWith('apply_failed', 'run-1');
    expect(mocks.savePhysicians).not.toHaveBeenCalled();
  });

  it.each(['exclusions', 'plan'])(
    'discards a successful %s response after a session change',
    async stage => {
      const changeSession = () => {
        setSessionGeneration('replacement-session');
        setSessionGeneration(null);
      };
      const harness = renderPreview({
        loadInvalidEpisodeIds: async () => {
          if (stage === 'exclusions') changeSession();
          return new Set<string>();
        },
      });
      mocks.prepareRayenStructuralPlan.mockImplementation(async () => {
        if (stage === 'plan') changeSession();
        return { diff: admissionDiff, replanDiff: vi.fn() };
      });
      await act(async () => harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1'));
      expect(mocks.prepareRayenStructuralPlan).toHaveBeenCalledTimes(stage === 'plan' ? 1 : 0);
      expect(mocks.savePhysicians).not.toHaveBeenCalled();
      expect(harness.structuralReplanRef.current).toBeNull();
      expect(harness.setState).not.toHaveBeenCalled();
      expect(harness.runClinicalStage).not.toHaveBeenCalled();
      expect(harness.failRun).not.toHaveBeenCalled();
    }
  );

  it('requires human review even for a conflict-free admission', async () => {
    mocks.prepareRayenStructuralPlan.mockResolvedValue({
      diff: admissionDiff,
      replanDiff: vi.fn(),
    });
    const harness = renderPreview();

    await act(async () => harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1'));

    expect(mocks.savePhysicians).toHaveBeenCalledTimes(1);
    expect(mocks.applyConfirmedRayenImport).not.toHaveBeenCalled();
    expect(harness.runClinicalStage).not.toHaveBeenCalled();
    expect(appliedState(harness.setState)).toMatchObject({
      diff: admissionDiff,
      result: null,
      isPreviewOpen: true,
      error: null,
    });
    expect(harness.failRun).not.toHaveBeenCalled();
  });

  it('reads exclusions and yesterday together but waits for both before planning', async () => {
    let release!: (value: Set<string>) => void;
    const marked = new Promise<Set<string>>(resolve => {
      release = resolve;
    });
    const previousCensus = { ...record, date: '2026-08-24' };
    const loadPrevious = vi.fn().mockResolvedValue(previousCensus);
    const harness = renderPreview({
      dailyRecord: createMockDailyRecordRepositoryPort({ getAuthoritativeForDate: loadPrevious }),
      loadInvalidEpisodeIds: () => marked,
    });
    mocks.prepareRayenStructuralPlan.mockResolvedValue({
      diff: admissionDiff,
      replanDiff: vi.fn(),
    });
    await act(async () => {
      const pending = harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1');
      await Promise.resolve();
      expect(loadPrevious).toHaveBeenCalledWith(previousCensus.date);
      expect(mocks.prepareRayenStructuralPlan).not.toHaveBeenCalled();
      release(new Set(['demo']));
      await pending;
    });
    expect(loadPrevious).toHaveBeenCalledTimes(1);
    expect(mocks.prepareRayenStructuralPlan).toHaveBeenCalledWith(
      expect.objectContaining({ previousCensus, invalidEpisodeIds: new Set(['demo']) })
    );
  });

  it('stops a stalled previous-day read and ignores its late response', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let release!: (value: null) => void;
    const previous = new Promise<null>(resolve => {
      release = resolve;
    });
    const harness = renderPreview({
      dailyRecord: createMockDailyRecordRepositoryPort({ getAuthoritativeForDate: () => previous }),
    });
    await act(async () => {
      const pending = harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1');
      await vi.advanceTimersByTimeAsync(30001);
      expect(harness.failRun).toHaveBeenCalledWith('apply_failed', 'run-1');
      release(null);
      await pending;
    });
    expect(appliedState(harness.setState).error).toContain('vuelve a intentar');
    expect(mocks.prepareRayenStructuralPlan).not.toHaveBeenCalled();
    expect(mocks.applyConfirmedRayenImport).not.toHaveBeenCalled();
    expect(harness.runClinicalStage).not.toHaveBeenCalled();
  });

  it('skips the initial previous-day lookup during historical reconstruction', async () => {
    mocks.validateEvidence.mockReturnValueOnce({
      valid: true,
      reportDate: record.date,
      isHistoricalDay: true,
    });
    const dailyRecord = createMockDailyRecordRepositoryPort();
    const harness = renderPreview({ dailyRecord });
    mocks.prepareRayenStructuralPlan.mockResolvedValue({
      diff: admissionDiff,
      replanDiff: vi.fn(),
    });
    await act(async () => harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1'));
    expect(dailyRecord.getAuthoritativeForDate).not.toHaveBeenCalled();
    expect(mocks.prepareRayenStructuralPlan).toHaveBeenCalledWith(
      expect.objectContaining({ isHistoricalDay: true, previousCensus: null })
    );
  });

  it('plans against the patients marked as not valid, read from the server', async () => {
    mocks.prepareRayenStructuralPlan.mockResolvedValue({
      diff: admissionDiff,
      replanDiff: vi.fn(),
    });
    const marked = new Set(['900001']);
    const harness = renderPreview({ loadInvalidEpisodeIds: vi.fn().mockResolvedValue(marked) });

    await act(async () => harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1'));

    expect(mocks.prepareRayenStructuralPlan).toHaveBeenCalledWith(
      expect.objectContaining({ invalidEpisodeIds: marked })
    );
  });

  it('stops the run instead of planning when the list of patients not valid cannot be read', async () => {
    const harness = renderPreview({
      loadInvalidEpisodeIds: vi.fn().mockRejectedValue(new Error('unavailable')),
    });

    await act(async () => harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1'));

    expect(mocks.prepareRayenStructuralPlan).not.toHaveBeenCalled();
    expect(mocks.savePhysicians).not.toHaveBeenCalled();
    expect(harness.failRun).toHaveBeenCalledWith('apply_failed', 'run-1');
    expect(appliedState(harness.setState)).toMatchObject({
      error:
        'La lista de pacientes no válidos todavía no se leyó. Revisa la conexión y vuelve a intentar.',
    });
  });

  it('keeps a day created from Eloisa under human review', async () => {
    mocks.prepareRayenStructuralPlan.mockResolvedValue({
      diff: admissionDiff,
      replanDiff: vi.fn(),
    });
    const harness = renderPreview({ reviewRequirement: 'day_bootstrap' });

    await act(async () => harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1'));

    expect(mocks.applyConfirmedRayenImport).not.toHaveBeenCalled();
    expect(harness.dispatchExecution).not.toHaveBeenCalledWith(
      expect.objectContaining({ stage: { type: 'persisting_structure' } })
    );
    expect(appliedState(harness.setState)).toMatchObject({
      diff: admissionDiff,
      isPreviewOpen: true,
      result: null,
      error: null,
    });
    expect(harness.failRun).not.toHaveBeenCalled();
  });

  it('starts review timing only when a structural plan waits for a person', async () => {
    mocks.prepareRayenStructuralPlan.mockResolvedValue({
      diff: admissionDiff,
      replanDiff: vi.fn(),
    });
    const harness = renderPreview({ monotonicNow: () => 4_200 });

    await act(async () => harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1'));

    expect(harness.structuralReplanRef.current).toMatchObject({ reviewStartedAtMs: 4_200 });
    expect(harness.recordRunPerformance).not.toHaveBeenCalledWith(
      expect.objectContaining({
        stagesMs: expect.objectContaining({ reviewWait: expect.anything() }),
      }),
      expect.anything()
    );
    expect(mocks.applyConfirmedRayenImport).not.toHaveBeenCalled();
  });

  it('measures no-change structural persistence without inventing review wait', async () => {
    mocks.prepareRayenStructuralPlan.mockResolvedValue({
      diff: noChangeDiff,
      replanDiff: vi.fn(),
    });
    mocks.applyConfirmedRayenImport.mockResolvedValue(committedResult(noChangeDiff));
    const monotonicNow = vi.fn().mockReturnValueOnce(1_000).mockReturnValueOnce(1_240);
    const harness = renderPreview({ monotonicNow });

    await act(async () => harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1'));

    expect(harness.recordRunPerformance).toHaveBeenCalledWith(
      { stagesMs: { structuralPersistence: 240 } },
      'run-1'
    );
    expect(harness.recordRunPerformance).not.toHaveBeenCalledWith(
      expect.objectContaining({
        stagesMs: expect.objectContaining({ reviewWait: expect.anything() }),
      }),
      expect.anything()
    );
  });

  it('persists and continues clinical work through the no-change route', async () => {
    mocks.prepareRayenStructuralPlan.mockResolvedValue({
      diff: noChangeDiff,
      replanDiff: vi.fn(),
    });
    const result = committedResult(noChangeDiff);
    mocks.applyConfirmedRayenImport.mockResolvedValue(result);
    const harness = renderPreview();

    await act(async () => harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1'));

    expect(mocks.applyConfirmedRayenImport).toHaveBeenCalledOnce();
    expect(harness.runClinicalStage).toHaveBeenCalledWith({ source: 'snapshot-commit' });
    expect(harness.dispatchExecution).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'transition', stage: { type: 'persisting_structure' } })
    );
    expect(appliedState(harness.setState)).toMatchObject({
      diff: noChangeDiff,
      result,
      isPreviewOpen: false,
      hasSkippedItems: false,
    });
    expect(harness.failRun).not.toHaveBeenCalled();
  });

  it('saves automatic updates in HHR and continues clinical reads without opening a preview', async () => {
    const diff = {
      ...noChangeDiff,
      updates: [
        {
          bedId: 'R1',
          changes: [
            { field: 'patientName', from: 'Anterior', to: 'Actual' },
            { field: 'rut', from: '12345678-5', to: '100001314' },
          ],
        },
      ],
      summary: { ...noChangeDiff.summary, updates: 1 },
    } as CensusImportDiff;
    mocks.prepareRayenStructuralPlan.mockResolvedValue({ diff, replanDiff: vi.fn() });
    mocks.applyConfirmedRayenImport.mockResolvedValue(committedResult(diff));
    const harness = renderPreview();
    await act(async () => harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1'));
    expect(mocks.applyConfirmedRayenImport).toHaveBeenCalledOnce();
    expect(harness.runClinicalStage).toHaveBeenCalledOnce();
    expect(appliedState(harness.setState)).toMatchObject({ diff, isPreviewOpen: false });
  });

  it('keeps conflict-only review visible when clinical completion settles the execution', async () => {
    const diff = {
      ...noChangeDiff,
      conflicts: [{ bedId: 'R1', reason: 'Historical location requires review.' }],
      summary: { ...noChangeDiff.summary, conflicts: 1 },
    };
    mocks.prepareRayenStructuralPlan.mockResolvedValue({ diff, replanDiff: vi.fn() });
    mocks.applyConfirmedRayenImport.mockResolvedValue(committedResult(diff));
    const harness = renderPreview();
    harness.runClinicalStage.mockImplementation(async () => {
      harness.executionRef.current.stage = { type: 'complete' };
      return { status: 'complete' };
    });

    await act(async () => harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1'));

    expect(appliedState(harness.setState)).toMatchObject({ diff, isPreviewOpen: true });
    expect(harness.runClinicalStage).toHaveBeenCalledOnce();
  });

  it('surfaces omissions from the no-change route without failing the run', async () => {
    mocks.prepareRayenStructuralPlan.mockResolvedValue({
      diff: noChangeDiff,
      replanDiff: vi.fn(),
    });
    const result = committedResult(noChangeDiff, {
      skipped: [{ kind: 'admission', bedId: 'R1', reason: 'occupied' }],
    });
    mocks.applyConfirmedRayenImport.mockResolvedValue(result);
    const harness = renderPreview();

    await act(async () => harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1'));

    expect(harness.dispatchExecution).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'record_outcome', skippedItems: 1 })
    );
    expect(appliedState(harness.setState)).toMatchObject({
      result,
      hasSkippedItems: true,
      error: null,
    });
    expect(harness.failRun).not.toHaveBeenCalled();
  });

  it('continues clinical work and requests a fresh capture after a committed correction fails', async () => {
    mocks.prepareRayenStructuralPlan.mockResolvedValue({
      diff: noChangeDiff,
      replanDiff: vi.fn(),
    });
    const result = committedResult(noChangeDiff, {
      confirmedHandoff: { source: 'committed-correction' },
    });
    const error = new RayenHistoricalCorrectionAfterCommitError(
      result,
      new Error('historical conflict')
    );
    mocks.applyConfirmedRayenImport.mockRejectedValue(error);
    const harness = renderPreview();

    await act(async () => harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1'));

    expect(harness.runClinicalStage).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'committed-correction',
        historicalCorrectionsRequireFreshCapture: true,
      })
    );
    expect(appliedState(harness.setState)).toMatchObject({
      result,
      isPreviewOpen: false,
      hasSkippedItems: true,
      error: error.message,
    });
    expect(harness.failRun).not.toHaveBeenCalled();
  });

  it('returns a changed no-change plan to review without marking the run failed', async () => {
    mocks.prepareRayenStructuralPlan.mockResolvedValue({
      diff: noChangeDiff,
      replanDiff: vi.fn(),
    });
    const replannedDiff = {
      ...noChangeDiff,
      conflicts: [{ bedId: 'R1' }],
      summary: { ...noChangeDiff.summary, conflicts: 1 },
    } as CensusImportDiff;
    const freshRecord = { ...record, lastUpdated: '2026-08-25T09:01:00.000Z' };
    const error = new RayenStructuralPlanChangedError(freshRecord, replannedDiff);
    mocks.applyConfirmedRayenImport.mockRejectedValue(error);
    const harness = renderPreview();

    await act(async () => harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1'));

    expect(harness.preparedSyncContextRef.current).toMatchObject({ record: freshRecord });
    expect(harness.dispatchExecution).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'transition',
        stage: { type: 'needs_review', scope: 'structure' },
      })
    );
    expect(appliedState(harness.setState)).toMatchObject({
      diff: replannedDiff,
      isPreviewOpen: true,
      result: null,
      error: error.message,
    });
    expect(harness.failRun).not.toHaveBeenCalled();
    expect(harness.runClinicalStage).not.toHaveBeenCalled();
  });

  it('fails the no-change route like a reviewed one, without opening the review modal', async () => {
    mocks.prepareRayenStructuralPlan.mockResolvedValue({
      diff: noChangeDiff,
      replanDiff: vi.fn(),
    });
    const error = new Error('Missing or insufficient permissions.');
    mocks.applyConfirmedRayenImport.mockRejectedValue(error);
    const harness = renderPreview();

    await act(async () => harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1'));

    expect(harness.dispatchExecution).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'transition', stage: { type: 'failed' } })
    );
    expect(harness.failRun).toHaveBeenCalledWith('apply_unauthorized', 'run-1', error);
    expect(harness.runClinicalStage).not.toHaveBeenCalled();
    expect(harness.preparedSyncContextRef.current).toBeNull();
    expect(harness.structuralReplanRef.current).toBeNull();
    expect(appliedState(harness.setState)).toMatchObject({
      isPreviewOpen: false,
      error: expect.any(String),
    });
  });

  it('continues a committed clinical handoff after its UI execution is superseded', async () => {
    mocks.prepareRayenStructuralPlan.mockResolvedValue({
      diff: noChangeDiff,
      replanDiff: vi.fn(),
    });
    let resolvePersistence!: (value: unknown) => void;
    mocks.applyConfirmedRayenImport.mockReturnValue(
      new Promise(resolve => {
        resolvePersistence = resolve;
      })
    );
    const harness = renderPreview();

    const persistence = harness.result.current(snapshot, emptyBundle, 'run-1', 'request-1');
    await vi.waitFor(() => expect(mocks.applyConfirmedRayenImport).toHaveBeenCalledOnce());
    harness.executionRef.current = {
      ...harness.executionRef.current,
      context: harness.executionRef.current.context
        ? { ...harness.executionRef.current.context, requestId: 'request-2' }
        : null,
      stage: { type: 'cancelled' },
    };
    resolvePersistence(committedResult(noChangeDiff));

    await act(async () => persistence);

    expect(harness.runClinicalStage).toHaveBeenCalledOnce();
    expect(harness.runClinicalStage).toHaveBeenCalledWith({ source: 'snapshot-commit' });
    expect(harness.recordRunPerformance).not.toHaveBeenCalledWith(
      expect.objectContaining({
        stagesMs: expect.objectContaining({ structuralPersistence: expect.anything() }),
      }),
      expect.anything()
    );
  });
});
