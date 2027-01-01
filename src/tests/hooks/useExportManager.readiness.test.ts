// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from '@testing-library/react';
import { useExportManager } from '@/hooks/useExportManager';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import * as backupExportArchiveUseCases from '@/application/backup-export/backupExportArchiveUseCases';
import { DataFactory } from '@/tests/factories/DataFactory';
import { createTestUIValue, createUIRenderHook } from '@/tests/support/uiTestContext';

const notificationApi = {
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
};

const renderHook = createUIRenderHook(createTestUIValue(notificationApi));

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
  };
});

describe('useExportManager readiness', () => {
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
    record: mockRecord,
    currentModule: 'NURSING_HANDOFF',
    selectedShift: 'day' as const,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    notificationApi.success.mockReset();
    notificationApi.error.mockReset();
    notificationApi.warning.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('blocks handleExportPDF when saving has not settled', async () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const { result } = renderHook(() =>
      useExportManager({
        ...defaultProps,
        flushBeforeExport: async () => ({ status: 'blocked', reason: 'saving' }),
      })
    );
    await act(async () => {
      await result.current.handleExportPDF();
    });
    expect(backupExportArchiveUseCases.executeExportHandoffPdf).not.toHaveBeenCalled();
    expect(printSpy).not.toHaveBeenCalled();
    expect(notificationApi.warning).toHaveBeenCalledWith(
      'No se inició la exportación',
      expect.stringContaining('sigue guardándose')
    );
    printSpy.mockRestore();
  });

  it('waits for pending saves before sending census email and returns false when blocked or day changes', async () => {
    const { result: blockedResult } = renderHook(() =>
      useExportManager({
        ...defaultProps,
        currentModule: 'CENSUS',
        flushBeforeExport: async () => ({ status: 'blocked', reason: 'saving' }),
      })
    );
    let ready = true;
    await act(async () => {
      ready = await blockedResult.current.prepareBeforeEmail();
    });
    expect(ready).toBe(false);
    expect(notificationApi.warning).toHaveBeenCalledWith(
      'No se inició la exportación',
      expect.stringContaining('sigue guardándose')
    );

    const flushBeforeExport = vi.fn().mockResolvedValue({ status: 'ready', check: () => null });
    const { result: readyResult } = renderHook(() =>
      useExportManager({
        ...defaultProps,
        currentModule: 'CENSUS',
        flushBeforeExport,
      })
    );
    await act(async () => {
      ready = await readyResult.current.prepareBeforeEmail();
    });
    expect(flushBeforeExport).toHaveBeenCalledTimes(1);
    expect(ready).toBe(true);
  });

  it('does not reuse a stale record after the stable getter returns null', async () => {
    const { result } = renderHook(() =>
      useExportManager({
        ...defaultProps,
        getStableRecordForExport: () => null,
      })
    );
    await act(async () => {
      await result.current.handleExportPDF();
    });
    expect(backupExportArchiveUseCases.executeExportHandoffPdf).not.toHaveBeenCalled();
  });

  it.each(['record', 'note', 'date', 'shift', 'unmount'])(
    'invalidates the actual PDF action on a change of %s',
    async change => {
      let stable = mockRecord;
      const props: Parameters<typeof useExportManager>[0] = {
        ...defaultProps,
        getStableRecordForExport: () => stable,
      };
      const { result, rerender, unmount } = renderHook(options => useExportManager(options), {
        initialProps: props,
      });
      await act(async () => {
        await result.current.handleExportPDF();
      });
      const [{ canPrint }] = vi
        .mocked(backupExportArchiveUseCases.executeExportHandoffPdf)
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
