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

describe('useExportManager', () => {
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

  it('exports nursing handoff PDFs in print-preview mode', async () => {
    const flushBeforeExport = vi.fn().mockResolvedValue({ status: 'ready', check: () => null });
    const exportedRecord = { ...mockRecord, nursesDayShift: ['Updated Nurse'] } as DailyRecord;
    const getStableRecordForExport = vi.fn().mockReturnValue(exportedRecord);
    const { result } = renderHook(() =>
      useExportManager({
        ...defaultProps,
        flushBeforeExport,
        getStableRecordForExport,
      })
    );

    await act(async () => {
      await result.current.handleExportPDF();
    });

    expect(backupExportArchiveUseCases.executeExportHandoffPdf).toHaveBeenCalledWith({
      canPrint: expect.any(Function),
      record: exportedRecord,
      selectedShift: 'day',
    });
    expect(flushBeforeExport).toHaveBeenCalledTimes(1);
    expect(getStableRecordForExport).toHaveBeenCalledTimes(1);
  });

  it('shows a warning notice when export PDF completes with a partial outcome', async () => {
    vi.mocked(backupExportArchiveUseCases.executeExportHandoffPdf).mockResolvedValueOnce({
      status: 'partial',
      data: null,
      userSafeMessage: 'Se abrió la vista previa con advertencias.',
      issues: [{ kind: 'unknown', message: 'warning' }],
    });

    const { result } = renderHook(() => useExportManager(defaultProps));

    await act(async () => {
      await result.current.handleExportPDF();
    });

    expect(notificationApi.warning).toHaveBeenCalledWith(
      'Impresión abierta con observaciones',
      'warning'
    );
  });

  it('skips handoff PDF export when there is no stable record', async () => {
    const { result } = renderHook(() =>
      useExportManager({
        ...defaultProps,
        record: null,
        getStableRecordForExport: () => null,
      })
    );

    await act(async () => {
      await result.current.handleExportPDF();
    });

    expect(backupExportArchiveUseCases.executeExportHandoffPdf).not.toHaveBeenCalled();
  });

  it('preserves export manager and handler identity across record edits while still exporting the latest snapshot', async () => {
    const { result, rerender } = renderHook(props => useExportManager(props), {
      initialProps: defaultProps,
    });

    const initialReturn = result.current;
    const initialExportPdf = result.current.handleExportPDF;
    const updatedRecord: DailyRecord = {
      ...mockRecord,
      nursesDayShift: ['Updated Nurse'],
    };

    rerender({
      ...defaultProps,
      record: updatedRecord,
    });

    expect(result.current).toBe(initialReturn);
    expect(result.current.handleExportPDF).toBe(initialExportPdf);

    await act(async () => {
      await result.current.handleExportPDF();
    });

    expect(backupExportArchiveUseCases.executeExportHandoffPdf).toHaveBeenCalledWith({
      canPrint: expect.any(Function),
      record: updatedRecord,
      selectedShift: 'day',
    });
  });
});
