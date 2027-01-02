// @vitest-environment jsdom
import React from 'react';
import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CensusProvider } from '@/context/CensusContext';
import type { AuthContextType } from '@/context/AuthContext';
import { DailyRecordProvider } from '@/context/DailyRecordContext';
import { UIContext } from '@/context/UIContext';
import { useExportManager } from '@/hooks/useExportManager';
import { useAppContentRuntime } from '@/components/layout/app-content/useAppContentRuntime';
import {
  createAuthRenderHook,
  createTestAuthUser,
  createTestAuthValue,
} from '@/tests/support/authTestContext';
import {
  createCensusTestContextValue,
  createCensusTestDailyRecordValue,
} from '@/tests/support/censusTestHarness';
import { createTestUIValue } from '@/tests/support/uiTestContext';
import type { DailyRecord } from '@/types/domain/dailyRecord';

const mockGenerateCensusMasterExcel = vi.fn();
const warning = vi.fn();
const info = vi.fn();
const error = vi.fn();

vi.mock('@/services/exporters/censusMasterExport', () => ({
  generateCensusMasterExcel: (...args: unknown[]) => mockGenerateCensusMasterExcel(...args),
}));

vi.unmock('@/context/AuthContext');

let auth = createTestAuthValue();
let syncStatusValue: 'saved' | 'saving' | 'error' = 'saved';
let hasSaveException: boolean | undefined;
let selectedDate = '2026-03-27';
let recordAvailable = true;
let recordOverride: DailyRecord | undefined;

const uiValue = createTestUIValue({ error, warning, info });

const RuntimeProviders = ({ children }: { children: React.ReactNode }) => {
  const record =
    recordOverride !== undefined
      ? recordOverride
      : recordAvailable
        ? ({ date: selectedDate } as DailyRecord)
        : null;
  const dailyRecord = createCensusTestDailyRecordValue({
    record,
    overrides: {
      syncStatus: syncStatusValue,
      hasSaveException,
    },
  });
  const censusContext = createCensusTestContextValue(selectedDate, {
    dateNav: {
      currentDateString: selectedDate,
      selectedYear: 2026,
      selectedMonth: 2,
      selectedDay: 27,
      setSelectedYear: vi.fn(),
      setSelectedMonth: vi.fn(),
      setSelectedDay: vi.fn(),
      daysInMonth: 31,
      existingDaysInMonth: [1, 4],
      clinicalToday: selectedDate,
      goToClinicalToday: vi.fn(),
      navigateDays: vi.fn(),
    },
    censusEmail: {
      showEmailConfig: false,
      setShowEmailConfig: vi.fn(),
      sendEmail: vi.fn(),
      status: 'idle',
      error: null,
      resetStatus: vi.fn(),
      recipients: [],
      setRecipients: vi.fn(),
      recipientLists: [],
      activeRecipientListId: '',
      setActiveRecipientListId: vi.fn(),
      createRecipientList: vi.fn(),
      renameActiveRecipientList: vi.fn(),
      deleteRecipientList: vi.fn(),
      recipientsSource: 'local',
      isRecipientsSyncing: false,
      recipientsSyncError: null,
      message: '',
      onMessageChange: vi.fn(),
      onResetMessage: vi.fn(),
      isAdminUser: true,
      testModeEnabled: false,
      setTestModeEnabled: vi.fn(),
      testRecipient: '',
      setTestRecipient: vi.fn(),
    },
    fileOps: {
      handleExportJSON: vi.fn(),
      handleExportCSV: vi.fn(),
      handleImportJSON: vi.fn(),
      handleImportFile: vi.fn(),
      error: null,
      clearError: vi.fn(),
    },
    nurseSignature: 'Night Nurse',
  });
  return (
    <UIContext.Provider value={uiValue}>
      <CensusProvider value={censusContext}>
        <DailyRecordProvider value={dailyRecord}>{children}</DailyRecordProvider>
      </CensusProvider>
    </UIContext.Provider>
  );
};

const renderHook = createAuthRenderHook(() => auth, RuntimeProviders);

vi.mock('@/hooks/useExportManager', () => ({
  useExportManager: vi.fn(),
}));

describe('useAppContentRuntime', () => {
  const createAuthStub = (
    overrides: Partial<{
      email: string;
      role: AuthContextType['role'];
      remoteSyncStatus: AuthContextType['remoteSyncStatus'];
    }> = {}
  ) =>
    createTestAuthValue({
      currentUser: createTestAuthUser({ email: overrides.email ?? 'admin@hospital.cl' }),
      role: overrides.role ?? 'admin',
      isFirebaseConnected: true,
      remoteSyncStatus: overrides.remoteSyncStatus ?? 'ready',
    });
  const ui = {
    currentModule: 'CENSUS',
    setCurrentModule: vi.fn(),
    censusViewMode: 'REGISTER',
    setCensusViewMode: vi.fn(),
    settingsModal: {
      isOpen: false,
      data: undefined,
      toggle: vi.fn(),
      open: vi.fn(),
      close: vi.fn(),
    },
    patientSearchModal: {
      isOpen: false,
      data: undefined,
      toggle: vi.fn(),
      open: vi.fn(),
      close: vi.fn(),
    },
    showPrintButton: true,
    showBookmarksBar: true,
    setShowBookmarksBar: vi.fn(),
    selectedShift: 'day',
    setSelectedShift: vi.fn(),
  } as const;

  it.each([false, true])(
    'exports the recovered copy only without an exception: %s',
    async exception => {
      syncStatusValue = 'error';
      hasSaveException = exception;
      const { result } = renderHook(() => useAppContentRuntime({ ui }));
      await act(async () => {
        await result.current.handleExportExcel();
      });
      expect(mockGenerateCensusMasterExcel).toHaveBeenCalledTimes(exception ? 0 : 1);
      const params = vi.mocked(useExportManager).mock.calls.at(-1)![0];
      expect((await params.flushBeforeExport!()).status).toBe(exception ? 'blocked' : 'ready');
    }
  );

  beforeEach(() => {
    vi.clearAllMocks();
    syncStatusValue = 'saved';
    hasSaveException = undefined;
    selectedDate = '2026-03-27';
    recordAvailable = true;
    recordOverride = undefined;
    // Default to a successful outcome so existing specs do not need to set
    // it explicitly. The new handler reads result.outcome before deciding
    // whether to notify; without this default the mock would return
    // undefined and crash the handler.
    mockGenerateCensusMasterExcel.mockResolvedValue({
      outcome: 'success',
      filename: 'census-master.xlsx',
      byteLength: 1024,
    });

    auth = createAuthStub();

    vi.mocked(useExportManager).mockReturnValue({
      handleExportPDF: vi.fn(),
      prepareBeforeEmail: vi.fn().mockResolvedValue(true),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('flushes the active editor before exporting excel', async () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    const blurSpy = vi.spyOn(input, 'blur');
    input.focus();

    const { result } = renderHook(() => useAppContentRuntime({ ui }));

    await act(async () => {
      await result.current.handleExportExcel();
    });

    expect(blurSpy).toHaveBeenCalledTimes(1);
    expect(mockGenerateCensusMasterExcel).toHaveBeenCalledWith(2026, 2, 27, expect.any(Function));

    blurSpy.mockRestore();
    document.body.removeChild(input);
  });

  it('wires export readiness into useExportManager without cloud archive probes', () => {
    renderHook(() => useAppContentRuntime({ ui }));

    expect(useExportManager).toHaveBeenCalledWith(
      expect.objectContaining({
        currentModule: 'CENSUS',
        selectedShift: 'day',
        flushBeforeExport: expect.any(Function),
      })
    );
  });

  it('passes a referentially stable getStableRecordForExport callback across record updates', () => {
    const firstRecord = { date: selectedDate, lastUpdated: 't1' } as DailyRecord;
    const secondRecord = { date: selectedDate, lastUpdated: 't2' } as DailyRecord;
    recordOverride = firstRecord;

    const { rerender } = renderHook(() => useAppContentRuntime({ ui }));
    const firstGetter = vi.mocked(useExportManager).mock.calls.at(-1)?.[0].getStableRecordForExport;

    recordOverride = secondRecord;
    rerender();
    const secondGetter = vi
      .mocked(useExportManager)
      .mock.calls.at(-1)?.[0].getStableRecordForExport;

    expect(firstGetter).toBe(secondGetter);
    expect(secondGetter?.()).toBe(secondRecord);
  });

  it('disables census exports for restricted specialist roles', () => {
    auth = createAuthStub({ email: 'doctor@hospital.cl', role: 'doctor_urgency' });

    const { result } = renderHook(() => useAppContentRuntime({ ui }));

    expect(result.current.canUseCensusExports).toBe(false);
  });

  it('derives the excel export handler from the selected date', async () => {
    const { result } = renderHook(() => useAppContentRuntime({ ui }));

    await act(async () => {
      await result.current.handleExportExcel();
    });

    expect(mockGenerateCensusMasterExcel).toHaveBeenCalledWith(2026, 2, 27, expect.any(Function));
  });

  it('exports excel even when the active element is not an HTMLElement', async () => {
    const blurlessActiveElement = { id: 'virtual-editor' };
    Object.defineProperty(document, 'activeElement', {
      configurable: true,
      get: () => blurlessActiveElement,
    });

    const { result } = renderHook(() => useAppContentRuntime({ ui }));

    await act(async () => {
      await result.current.handleExportExcel();
    });

    expect(mockGenerateCensusMasterExcel).toHaveBeenCalledWith(2026, 2, 27, expect.any(Function));
  });

  it('waits for a saving census record to settle before exporting', async () => {
    vi.useFakeTimers();
    syncStatusValue = 'saving';
    const { result, rerender } = renderHook(() => useAppContentRuntime({ ui }));

    const exportPromise = result.current.handleExportExcel();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    syncStatusValue = 'saved';
    hasSaveException = undefined;
    rerender();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    await exportPromise;

    expect(mockGenerateCensusMasterExcel).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('does not export a census still saving after the bounded wait', async () => {
    vi.useFakeTimers();
    syncStatusValue = 'saving';
    const { result } = renderHook(() => useAppContentRuntime({ ui }));
    const exportPromise = result.current.handleExportExcel();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
      await exportPromise;
    });

    expect(mockGenerateCensusMasterExcel).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
  it('blocks export when a pending save fails', async () => {
    vi.useFakeTimers();
    syncStatusValue = 'saving';
    const { result, rerender } = renderHook(() => useAppContentRuntime({ ui }));
    const pending = result.current.handleExportExcel();
    syncStatusValue = 'error';
    rerender();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
      await pending;
    });
    expect(mockGenerateCensusMasterExcel).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(
      'No se inició la exportación',
      expect.stringContaining('guardado falló')
    );
  });

  it('blocks the original action if the selected census day changes while saving', async () => {
    vi.useFakeTimers();
    syncStatusValue = 'saving';
    const { result, rerender } = renderHook(() => useAppContentRuntime({ ui }));
    const pending = result.current.handleExportExcel();
    selectedDate = '2026-03-28';
    syncStatusValue = 'saved';
    hasSaveException = undefined;
    rerender();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
      await pending;
    });
    expect(mockGenerateCensusMasterExcel).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(
      'No se inició la exportación',
      expect.stringContaining('Cambió el día')
    );
  });
  it('preserves monthly export of earlier days when the selected day is empty', async () => {
    recordAvailable = false;
    const { result } = renderHook(() => useAppContentRuntime({ ui }));
    await act(async () => {
      await result.current.handleExportExcel();
    });
    expect(mockGenerateCensusMasterExcel).toHaveBeenCalledWith(2026, 2, 27, expect.any(Function));
    expect(warning).not.toHaveBeenCalled();
  });
  it.each(['no_data', 'failed'] as const)(
    'presents the exporter %s outcome without claiming a download',
    async outcome => {
      mockGenerateCensusMasterExcel.mockResolvedValueOnce({
        outcome,
        userSafeMessage: 'Synthetic export outcome',
        reason: 'synthetic_failure',
      });
      const { result } = renderHook(() => useAppContentRuntime({ ui }));
      await act(async () => {
        await result.current.handleExportExcel();
      });
      if (outcome === 'no_data') {
        expect(info).toHaveBeenCalledWith('Sin datos para exportar', 'Synthetic export outcome');
        expect(error).not.toHaveBeenCalled();
      } else {
        expect(error).toHaveBeenCalledWith(
          'No se pudo exportar el censo',
          'Synthetic export outcome'
        );
        expect(info).not.toHaveBeenCalled();
      }
    }
  );
});
