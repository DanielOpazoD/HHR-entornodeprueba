// @vitest-environment jsdom
import React from 'react';
import { renderHook } from '@testing-library/react';
import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DailyRecordProvider } from '@/context/DailyRecordContext';
import type { DailyRecordContextType } from '@/context/dailyRecordContextContracts';
import { useCensusTableBindingsModel } from '@/features/census/hooks/useCensusTableBindingsModel';
import { useCensusTableRuntime } from '@/features/census/hooks/useCensusTableRuntime';
import { useClinicalDocumentPresenceByBed } from '@/features/census/hooks/useClinicalDocumentPresenceByBed';
import { getDefaultConfig } from '@/services/storage/tableConfigService';

vi.mock('@/features/census/hooks/useCensusTableRuntime', () => ({
  useCensusTableRuntime: vi.fn(),
}));

vi.mock('@/features/census/hooks/useClinicalDocumentPresenceByBed', () => ({
  useClinicalDocumentPresenceByBed: vi.fn(),
}));

const mockUseAuth = vi.fn(() => ({ remoteSyncStatus: 'ready' }));

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

const asHookValue = <T>(value: Partial<T>): T => value as T;

const createDailyRecordContextValue = (
  discharges: Array<{ rut?: string }> = []
): DailyRecordContextType =>
  ({
    record: {
      date: '2026-03-10',
      lastUpdated: '2026-03-10T12:00:00.000Z',
      beds: {},
      discharges,
      transfers: [],
      cma: [],
      nursesDayShift: [],
      nursesNightShift: [],
      tensDayShift: [],
      tensNightShift: [],
      activeExtraBeds: [],
      handoffDayChecklist: {},
      handoffNightChecklist: {},
      handoffNovedadesDayShift: '',
      handoffNovedadesNightShift: '',
      medicalHandoffNovedades: '',
      medicalHandoffDoctor: '',
    },
    syncStatus: 'idle',
    lastSyncTime: null,
    bootstrapPhase: 'record_ready',
    inventory: {
      occupiedCount: 0,
      blockedCount: 0,
      availableCount: 0,
      occupancyRate: 0,
      occupiedBeds: [],
      freeBeds: [],
      blockedBeds: [],
      isFull: false,
    },
    stabilityRules: {
      isDateLocked: false,
      isDayShiftLocked: false,
      isNightShiftLocked: false,
      canEditField: () => true,
      canPerformActions: true,
    },
  }) as unknown as DailyRecordContextType;

const createDailyRecordWrapper = (contextValue = createDailyRecordContextValue()) => {
  const DailyRecordWrapper = ({ children }: { children: React.ReactNode }) =>
    // DailyRecordProvider types children as required on its props, so it cannot be passed as the
    // third React.createElement argument without tripping the TypeScript overload. Passing it as a
    // prop is the only typesafe path for this .test.ts file (no JSX).
    // eslint-disable-next-line react/no-children-prop
    React.createElement(DailyRecordProvider, { value: contextValue, children });
  DailyRecordWrapper.displayName = 'DailyRecordWrapper';
  return DailyRecordWrapper;
};

describe('useCensusTableBindingsModel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useClinicalDocumentPresenceByBed).mockReturnValue({});
    vi.useRealTimers();
    mockUseAuth.mockReturnValue({ remoteSyncStatus: 'ready' });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const defaultColumns = getDefaultConfig().columns;

  it('returns not-ready when the base table model has no beds payload yet', () => {
    vi.mocked(useCensusTableRuntime).mockReturnValue(
      asHookValue<ReturnType<typeof useCensusTableRuntime>>({
        beds: null,
        columns: defaultColumns,
        unifiedRows: [],
        role: 'viewer',
      })
    );

    const { result } = renderHook(
      () =>
        useCensusTableBindingsModel({
          currentDateString: '2026-03-10',
        }),
      { wrapper: createDailyRecordWrapper() }
    );

    expect(result.current.isReady).toBe(false);
    expect(result.current.bindings).toBeNull();
  });

  it('keeps the table paintable while remote table config is still loading', () => {
    vi.mocked(useCensusTableRuntime).mockReturnValue(
      asHookValue<ReturnType<typeof useCensusTableRuntime>>({
        beds: {},
        meta: {
          date: '2026-03-10',
          rayenCoverageCompletedAt: '',
          activeExtraBeds: [],
          bedTypeOverrides: {},
        },
        columns: defaultColumns,
        isEditMode: false,
        canDeleteRecord: true,
        resetDayDeniedMessage: '',
        unifiedRows: [],
        bedTypes: {},
        totalWidth: 1200,
        handleClearAll: vi.fn(),
        handleRowAction: vi.fn(),
        handleColumnResize: vi.fn(),
        role: 'viewer',
        tableConfigLoading: true,
      })
    );

    const { result } = renderHook(
      () =>
        useCensusTableBindingsModel({
          currentDateString: '2026-03-10',
        }),
      { wrapper: createDailyRecordWrapper() }
    );

    expect(result.current.isReady).toBe(true);
    expect(result.current.recordDate).toBe('2026-03-10');
    expect(result.current.bindings?.bodyProps.currentDateString).toBe('2026-03-10');
    expect(result.current.bindings?.tableStyle.minWidth).toBe('100%');
  });

  it('preserves headerProps, projected columns, and tableStyle references across bed edits', () => {
    const handleClearAll = vi.fn();
    const handleRowAction = vi.fn();
    const handleColumnResize = vi.fn();
    const sharedRuntime = {
      meta: {
        date: '2026-03-10',
        rayenCoverageCompletedAt: '',
        activeExtraBeds: [],
        bedTypeOverrides: {},
      },
      columns: defaultColumns,
      isEditMode: false,
      canDeleteRecord: true,
      resetDayDeniedMessage: '',
      bedTypes: {},
      totalWidth: 1200,
      handleClearAll,
      handleRowAction,
      handleColumnResize,
      role: 'nurse_hospital' as const,
      tableConfigLoading: false,
    };

    vi.mocked(useCensusTableRuntime).mockReturnValue(
      asHookValue<ReturnType<typeof useCensusTableRuntime>>({
        ...sharedRuntime,
        beds: {},
        unifiedRows: [],
      })
    );

    const { result, rerender } = renderHook(
      () => useCensusTableBindingsModel({ currentDateString: '2026-03-10' }),
      { wrapper: createDailyRecordWrapper() }
    );

    const firstHeaderProps = result.current.bindings?.headerProps;
    const firstBodyColumns = result.current.bindings?.bodyProps.columns;
    const firstTableStyle = result.current.bindings?.tableStyle;

    vi.mocked(useCensusTableRuntime).mockReturnValue(
      asHookValue<ReturnType<typeof useCensusTableRuntime>>({
        ...sharedRuntime,
        beds: {},
        unifiedRows: [],
      })
    );
    rerender();

    expect(result.current.bindings?.headerProps).toBe(firstHeaderProps);
    expect(result.current.bindings?.bodyProps.columns).toBe(firstBodyColumns);
    expect(result.current.bindings?.tableStyle).toBe(firstTableStyle);
  });

  it('defers the remote clinical document presence lookup until after the table can paint', async () => {
    vi.useFakeTimers();

    vi.mocked(useCensusTableRuntime).mockReturnValue(
      asHookValue<ReturnType<typeof useCensusTableRuntime>>({
        beds: {},
        columns: defaultColumns,
        isEditMode: false,
        canDeleteRecord: true,
        resetDayDeniedMessage: '',
        unifiedRows: [],
        bedTypes: {},
        totalWidth: 1200,
        handleClearAll: vi.fn(),
        handleRowAction: vi.fn(),
        handleColumnResize: vi.fn(),
        role: 'doctor_urgency',
      })
    );
    vi.mocked(useClinicalDocumentPresenceByBed).mockReturnValue({ R1: 2 });

    const { result, rerender } = renderHook(
      () =>
        useCensusTableBindingsModel({
          currentDateString: '2026-03-10',
        }),
      {
        wrapper: createDailyRecordWrapper(createDailyRecordContextValue([{ rut: '11.111.111-1' }])),
      }
    );

    expect(useClinicalDocumentPresenceByBed).toHaveBeenLastCalledWith({
      unifiedRows: [],
      currentDateString: '2026-03-10',
      enabled: false,
    });
    expect(result.current.isReady).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    rerender();

    expect(useClinicalDocumentPresenceByBed).toHaveBeenLastCalledWith({
      unifiedRows: [],
      currentDateString: '2026-03-10',
      enabled: true,
    });
    expect(result.current.isReady).toBe(true);
    expect(result.current.bindings?.bodyProps.clinicalDocumentCountsByBedId).toEqual({ R1: 2 });
    expect(result.current.bindings?.bodyProps.dischargedRuts).toEqual(new Set(['11.111.111-1']));
  });

  it('disables remote clinical document presence lookup outside ready sync', () => {
    mockUseAuth.mockReturnValue({ remoteSyncStatus: 'local_only' });
    vi.mocked(useCensusTableRuntime).mockReturnValue(
      asHookValue<ReturnType<typeof useCensusTableRuntime>>({
        beds: {},
        columns: defaultColumns,
        isEditMode: false,
        canDeleteRecord: true,
        resetDayDeniedMessage: '',
        unifiedRows: [],
        bedTypes: {},
        totalWidth: 1200,
        handleClearAll: vi.fn(),
        handleRowAction: vi.fn(),
        handleColumnResize: vi.fn(),
        role: 'doctor_urgency',
      })
    );

    renderHook(
      () =>
        useCensusTableBindingsModel({
          currentDateString: '2026-03-10',
        }),
      { wrapper: createDailyRecordWrapper() }
    );

    expect(useClinicalDocumentPresenceByBed).toHaveBeenCalledWith({
      unifiedRows: [],
      currentDateString: '2026-03-10',
      enabled: false,
    });
  });
});
