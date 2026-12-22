// @vitest-environment jsdom
import { flushPendingCensusEdits, protectCensusDuringSync } from '@/hooks/useCensusSyncProtection';
import { act, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDailyRecordSyncQuery } from '@/hooks/useDailyRecordSyncQuery';
import { defaultDailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { createQueryClientTestWrapper } from '@/tests/utils/queryClientTestUtils';
import { DataFactory } from '@/tests/factories/DataFactory';
import { UIProvider } from '@/context/UIContext';

const { repository } = vi.hoisted(() => ({
  repository: {
    getForDate: vi.fn(),
    getForDateWithMeta: vi.fn(),
    save: vi.fn(),
    subscribeDetailed: vi.fn(() => vi.fn()),
    updatePartial: vi.fn(),
    initializeDay: vi.fn(),
    delete: vi.fn(),
    getPreviousDayWithMeta: vi.fn(),
    getAvailableDates: vi.fn(),
    getMonthRecords: vi.fn(),
    copyPatientToDateDetailed: vi.fn(),
  },
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async () => {
    throw Object.assign(new Error('Synthetic episode conflict'), {
      code: 'functions/failed-precondition',
    });
  },
}));
vi.mock('@/services/firebase-runtime/functionsRuntime', () => ({
  defaultFunctionsRuntime: { getFunctions: async () => ({}) },
}));
vi.mock('firebase/firestore', async importOriginal => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDoc: async () => ({
    exists: () => true,
    data: () => ({
      beds: {
        R4: {
          clinicalEpisodeId: 'synthetic-episode-A',
          patientName: 'Paciente A Sintético',
          rut: '99.999.999-9',
        },
      },
    }),
  }),
}));
vi.mock('@/services/storage/firestore/firestoreShared', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/storage/firestore/firestoreShared')>()),
  getRecordDocRef: () => ({}),
}));

vi.mock('@/utils/dateCoreUtils', async () => ({
  ...(await vi.importActual('@/utils/dateCoreUtils')),
  getTodayISO: () => '2025-12-27',
}));

vi.mock('@/application/ports/dailyRecordPort', () => ({
  defaultDailyRecordReadPort: repository,
  defaultDailyRecordWritePort: {
    updatePartial: repository.updatePartial,
    save: repository.save,
    delete: repository.delete,
  },
  defaultDailyRecordRepositoryPort: repository,
}));

vi.mock('@/context/RepositoryContext', async importOriginal => ({
  ...(await importOriginal<typeof import('@/context/RepositoryContext')>()),
  useRepositories: () => ({ dailyRecord: repository }),
}));

vi.mock('@/context/VersionContext', () => ({
  useVersion: () => ({ checkVersion: vi.fn(), currentVersion: 1, isOutdated: false }),
}));

vi.mock('@/application/daily-record/syncDailyRecordUseCase', () => ({
  executeSyncDailyRecord: vi.fn().mockResolvedValue({
    success: true,
    data: { date: '2025-12-27', outcome: 'clean', record: null },
  }),
}));

const mockDate = '2025-12-27';
const mockRecord = DataFactory.createMockDailyRecord(mockDate, {
  beds: {},
  lastUpdated: '2026-01-01T00:00:00.000Z',
  discharges: [],
  transfers: [],
  cma: [],
  nurses: [],
  activeExtraBeds: [],
});

const buildReadResult = () => ({
  serverConfirmed: false,
  date: mockDate,
  record: mockRecord,
  source: 'indexeddb' as const,
  compatibilityTier: 'none' as const,
  compatibilityIntensity: 'none' as const,
  migrationRulesApplied: [],
  consistencyState: 'local_only' as const,
  sourceOfTruth: 'local' as const,
  retryability: 'not_applicable' as const,
  recoveryAction: 'none' as const,
  conflictSummary: null,
  observabilityTags: ['daily_record', 'read'],
  repairApplied: false,
});

const createWrapper = () =>
  createQueryClientTestWrapper({
    wrapChildren: children => <UIProvider>{children}</UIProvider>,
  }).wrapper;

describe('useDailyRecordSyncQuery notification ownership', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(defaultDailyRecordRepositoryPort.getForDateWithMeta).mockResolvedValue(
      buildReadResult()
    );
    vi.mocked(defaultDailyRecordRepositoryPort.save).mockResolvedValue({
      date: mockDate,
      savedHere: true,
      state: 'confirmed',
      localCopy: 'current',
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('rejects manual saves from an already open form until the last sync step finishes', async () => {
    const { result } = renderHook(() => useDailyRecordSyncQuery(mockDate, 'ready'), {
      wrapper: createWrapper(),
    });
    await waitFor(() => expect(result.current.record).not.toBeNull());
    const { saveAndUpdate, patchRecord } = result.current;
    const leaveCensus = protectCensusDuringSync();
    const finishClinical = protectCensusDuringSync();
    try {
      await act(async () => {
        await expect(saveAndUpdate(mockRecord)).rejects.toThrow(/Eloísa/);
        leaveCensus();
        await expect(patchRecord({ nurses: [] })).rejects.toThrow(/Eloísa/);
      });
      expect(repository.save).not.toHaveBeenCalled();
      expect(repository.updatePartial).not.toHaveBeenCalled();
    } finally {
      leaveCensus();
      finishClinical();
    }
    await act(async () => saveAndUpdate(mockRecord));
    expect(repository.save).toHaveBeenCalledOnce();
  });

  it('confirms a server save in the status without a routine toast', async () => {
    const { result } = renderHook(() => useDailyRecordSyncQuery(mockDate, 'ready'), {
      wrapper: createWrapper(),
    });
    await waitFor(() => expect(result.current.record).not.toBeNull());

    await act(async () => {
      const saving = result.current.saveAndUpdate({
        ...mockRecord,
        lastUpdated: '2026-01-01T00:00:02.000Z',
      });
      expect(!window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
      await expect(flushPendingCensusEdits()).resolves.toBe(true);
      await saving;
      expect(!window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
      expect(flushPendingCensusEdits()).toBeNull();
    });

    await waitFor(() => expect(result.current.syncStatus).toBe('saved'));
    expect(screen.queryByText('Censo guardado')).toBeNull();
    expect(screen.queryByText('Los cambios quedaron confirmados en el servidor.')).toBeNull();
    expect(screen.queryByText(/se guardaron localmente/i)).not.toBeInTheDocument();
  });

  it('emits exactly one non-committal notice when a patch fails completely', async () => {
    vi.mocked(defaultDailyRecordRepositoryPort.updatePartial).mockRejectedValueOnce(
      new Error('storage unavailable')
    );
    const { result } = renderHook(() => useDailyRecordSyncQuery(mockDate, 'ready'), {
      wrapper: createWrapper(),
    });
    await waitFor(() => expect(result.current.record).not.toBeNull());

    await act(async () => {
      const saving = result.current.patchRecord({ nurses: [] });
      const synced = flushPendingCensusEdits();
      await expect(saving).rejects.toThrow('storage unavailable');
      await expect(synced).resolves.toBe(false);
      expect(flushPendingCensusEdits()).toBeNull();
    });

    expect(screen.getAllByText('Cambio no guardado')).toHaveLength(1);
    expect(
      screen.getAllByText(
        'No fue posible completar la actualización. El cambio no quedó confirmado; revisa el censo antes de reintentar.'
      )
    ).toHaveLength(1);
    expect(screen.queryByText(/los cambios se guardaron localmente/i)).not.toBeInTheDocument();
  });

  it('emits exactly one rejection notice when a resolved save outcome is blocked', async () => {
    vi.mocked(defaultDailyRecordRepositoryPort.save).mockResolvedValueOnce({
      date: mockDate,
      savedHere: false,
      state: 'not_saved',
      reason: 'blocked',
    });
    const { result } = renderHook(() => useDailyRecordSyncQuery(mockDate, 'ready'), {
      wrapper: createWrapper(),
    });
    await waitFor(() => expect(result.current.record).not.toBeNull());

    await act(async () => {
      await expect(result.current.saveAndUpdate(mockRecord)).rejects.toThrow(
        'La operación quedó bloqueada por una validación de consistencia.'
      );
    });

    expect(screen.getAllByText('Guardado bloqueado')).toHaveLength(1);
    expect(screen.getAllByText('La operación fue rechazada y no quedó confirmada.')).toHaveLength(
      1
    );
    expect(screen.queryByText('Error de sincronización')).not.toBeInTheDocument();
  });
});
