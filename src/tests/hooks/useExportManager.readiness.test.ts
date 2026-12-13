// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useExportManager } from '@/hooks/useExportManager';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import * as backupExportArchiveUseCases from '@/application/backup-export/backupExportArchiveUseCases';
import { DataFactory } from '@/tests/factories/DataFactory';

const notificationApi = {
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
};

const confirmApi = {
  confirm: vi.fn().mockResolvedValue(true),
};

// Mock context
vi.mock('@/context/UIContext', () => ({
  useNotification: () => notificationApi,
  useConfirmDialog: () => confirmApi,
}));

vi.mock('@/application/backup-export/backupExportArchiveUseCases', async () => {
  const actual = await vi.importActual<
    typeof import('@/application/backup-export/backupExportArchiveUseCases')
  >('@/application/backup-export/backupExportArchiveUseCases');
  return {
    ...actual,
    executeExportHandoffPdf: vi.fn().mockResolvedValue({
      status: 'success',
      data: null,
      issues: [],
    }),
    executeBackupCensusExcel: vi.fn().mockResolvedValue({
      status: 'success',
      data: { archivedDate: '2024-12-28', recordCount: 1 },
      issues: [],
    }),
    executeBackupHandoffPdf: vi.fn().mockResolvedValue({
      status: 'success',
      data: { shift: 'day', createdCudyrBackup: false },
      issues: [],
    }),
  };
});

vi.mock('@/application/backup-export/backupExportStorageUseCases', async () => {
  const actual = await vi.importActual<
    typeof import('@/application/backup-export/backupExportStorageUseCases')
  >('@/application/backup-export/backupExportStorageUseCases');
  return {
    ...actual,
    executeLookupBackupArchiveStatus: vi.fn().mockResolvedValue({
      status: 'success',
      data: { exists: false, lookup: { exists: false, status: 'missing' } },
      issues: [],
    }),
  };
});

describe('useExportManager readiness', () => {
  const originalRequestIdleCallback = window.requestIdleCallback;
  const originalCancelIdleCallback = window.cancelIdleCallback;
  const mockRecord: DailyRecord = DataFactory.createMockDailyRecord('2024-12-28', {
    beds: {},
    discharges: [],
    transfers: [],
    nursesDayShift: ['Nurse A'],
    nursesNightShift: ['Nurse B'],
    handoffNightReceives: ['Nurse C'],
  });

  const defaultProps = {
    currentDateString: '2024-12-28',
    selectedYear: 2024,
    selectedMonth: 11,
    selectedDay: 28,
    record: mockRecord,
    currentModule: 'CENSUS',
    selectedShift: 'day' as const,
    canVerifyArchiveStatus: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    notificationApi.success.mockReset();
    notificationApi.error.mockReset();
    notificationApi.warning.mockReset();
    confirmApi.confirm.mockReset();
    confirmApi.confirm.mockResolvedValue(true);
    window.requestIdleCallback = callback => {
      callback({
        didTimeout: false,
        timeRemaining: () => 50,
      } as IdleDeadline);
      return 1;
    };
    window.cancelIdleCallback = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
    window.requestIdleCallback = originalRequestIdleCallback;
    window.cancelIdleCallback = originalCancelIdleCallback;
  });

  it.each(['handleExportPDF', 'handleBackupExcel', 'handleBackupHandoff'] as const)(
    'blocks %s when saving has not settled, without reporting a saved backup',
    async action => {
      const printSpy = vi.spyOn(window, 'print').mockImplementation(() => undefined);
      const { result } = renderHook(() =>
        useExportManager({
          ...defaultProps,
          canVerifyArchiveStatus: false,
          flushBeforeExport: async () => ({ status: 'blocked', reason: 'saving' }),
        })
      );
      await act(async () => {
        await result.current[action]();
      });
      expect(backupExportArchiveUseCases.executeExportHandoffPdf).not.toHaveBeenCalled();
      expect(backupExportArchiveUseCases.executeBackupCensusExcel).not.toHaveBeenCalled();
      expect(backupExportArchiveUseCases.executeBackupHandoffPdf).not.toHaveBeenCalled();
      expect(printSpy).not.toHaveBeenCalled();
      expect(notificationApi.warning).toHaveBeenCalledWith(
        'No se inició la exportación',
        expect.stringContaining('sigue guardándose')
      );
      expect(result.current.isArchived).toBe(false);
      expect(result.current.isBackingUp).toBe(false);
      printSpy.mockRestore();
    }
  );

  it('does not reuse a stale record after the stable getter returns null', async () => {
    const { result } = renderHook(() =>
      useExportManager({
        ...defaultProps,
        getStableRecordForExport: () => null,
      })
    );
    await act(async () => {
      await result.current.handleBackupExcel();
    });
    expect(backupExportArchiveUseCases.executeBackupCensusExcel).not.toHaveBeenCalled();
    expect(result.current.isBackingUp).toBe(false);
  });

  it('discards a handoff confirmation if the selected shift changes', async () => {
    const { result, rerender } = renderHook(
      (selectedShift: 'day' | 'night') =>
        useExportManager({ ...defaultProps, currentModule: 'NURSING_HANDOFF', selectedShift }),
      { initialProps: 'day' as 'day' | 'night' }
    );
    let confirm!: (accepted: boolean) => void;
    confirmApi.confirm.mockReturnValueOnce(
      new Promise<boolean>(resolve => {
        confirm = resolve;
      })
    );
    const pending = result.current.handleBackupHandoff();
    await act(async () => vi.dynamicImportSettled());
    expect(confirmApi.confirm).toHaveBeenCalledOnce();
    rerender('night');
    await act(async () => {
      confirm(true);
      await pending;
    });
    expect(backupExportArchiveUseCases.executeBackupHandoffPdf).not.toHaveBeenCalled();
    expect(result.current.isArchived).toBe(false);
  });

  it('rejects a different census day returned after handoff confirmation', async () => {
    let stable = mockRecord;
    confirmApi.confirm.mockImplementation(async () => {
      stable = { ...mockRecord, date: '2024-12-29' };
      return true;
    });
    const { result } = renderHook(() =>
      useExportManager({
        ...defaultProps,
        getStableRecordForExport: () => stable,
      })
    );
    await act(async () => {
      await result.current.handleBackupHandoff();
    });
    expect(backupExportArchiveUseCases.executeBackupHandoffPdf).not.toHaveBeenCalled();
    expect(notificationApi.warning).toHaveBeenCalledWith(
      'No se inició la exportación',
      expect.stringContaining('Cambió el día')
    );
    expect(result.current.isBackingUp).toBe(false);
  });

  it('does not certify an older Excel after another edit on the same day', async () => {
    let stable = mockRecord;
    const { result } = renderHook(() =>
      useExportManager({
        ...defaultProps,
        canVerifyArchiveStatus: false,
        getStableRecordForExport: () => stable,
      })
    );
    const checks: (boolean | undefined)[] = [];
    vi.mocked(backupExportArchiveUseCases.executeBackupCensusExcel).mockImplementationOnce(
      async ({ isCurrent }) => {
        stable = structuredClone(mockRecord);
        checks.push(isCurrent?.());
        stable = { ...stable, nursesDayShift: ['Nueva asignación'] };
        checks.push(isCurrent?.());
        return {
          status: 'success',
          data: { archivedDate: stable.date, recordCount: 1 },
          issues: [],
        };
      }
    );
    await act(async () => {
      await result.current.handleBackupExcel();
    });
    expect(checks).toEqual([true, false]);
    expect(result.current.isArchived).toBe(false);
    expect(notificationApi.success).not.toHaveBeenCalled();
    expect(notificationApi.warning).toHaveBeenCalledTimes(1);
  });

  it.each(['record', 'note', 'date', 'shift', 'unmount'])(
    'invalidates the actual PDF action on a change of %s',
    async change => {
      let stable = mockRecord;
      const props: Parameters<typeof useExportManager>[0] = {
        ...defaultProps,
        canVerifyArchiveStatus: false,
        getStableRecordForExport: () => stable,
      };
      const { result, rerender, unmount } = renderHook(options => useExportManager(options), {
        initialProps: props,
      });
      await act(async () => {
        await result.current.handleBackupHandoff('print-and-backup');
      });
      const [{ canPrint }] = vi
        .mocked(backupExportArchiveUseCases.executeBackupHandoffPdf)
        .mock.calls.at(-1)!;
      expect(canPrint?.()).toBe(true);
      if (change === 'note') {
        stable = structuredClone(mockRecord);
        expect(canPrint?.()).toBe(true);
        stable = { ...stable, handoffNovedadesDayShift: 'Nueva observación del turno' };
      }
      if (change === 'record') stable = { ...mockRecord, date: '2024-12-29' };
      if (change === 'date') rerender({ ...props, currentDateString: '2024-12-29' });
      if (change === 'shift') rerender({ ...props, selectedShift: 'night' });
      if (change === 'unmount') unmount();
      expect(canPrint?.()).toBe(false);
    }
  );
});
