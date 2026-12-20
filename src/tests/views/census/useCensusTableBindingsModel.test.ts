// @vitest-environment jsdom
import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DailyRecordProvider } from '@/context/DailyRecordContext';
import type { DailyRecordContextType } from '@/context/dailyRecordContextContracts';
import { TableConfigContext, type TableConfigContextType } from '@/context/TableConfigContext';
import { UIProvider } from '@/context/UIContext';
import { CensusActionCommandsContext } from '@/features/census/context/censusActionContexts';
import { useCensusTableBindingsModel } from '@/features/census/hooks/useCensusTableBindingsModel';
import { useClinicalDocumentPresenceByBed } from '@/features/census/hooks/useClinicalDocumentPresenceByBed';
import type { CensusActionCommandsContextType } from '@/features/census/types/censusActionContextTypes';
import { getDefaultConfig } from '@/services/storage/tableConfigService';

vi.mock('@/features/census/hooks/useClinicalDocumentPresenceByBed', () => ({
  useClinicalDocumentPresenceByBed: vi.fn(),
}));

const mockUseAuth = vi.fn(() => ({ role: 'viewer', remoteSyncStatus: 'ready' }));
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

const createTableConfigValue = (
  overrides: Partial<TableConfigContextType> = {}
): TableConfigContextType => ({
  config: getDefaultConfig(),
  isLoading: false,
  isEditMode: false,
  setEditMode: vi.fn(),
  updateColumnWidth: vi.fn(),
  updatePageMargin: vi.fn(),
  resetToDefaults: vi.fn(),
  exportConfig: vi.fn(),
  importConfig: vi.fn(),
  ...overrides,
});

const sharedActionCommands = {
  handleRowAction: vi.fn(),
} as unknown as CensusActionCommandsContextType;

const sharedResetDay = vi.fn();

const createDailyRecordContextValue = (
  options: {
    discharges?: Array<{ rut?: string }>;
    beds?: Record<string, unknown> | null;
    record?: DailyRecordContextType['record'];
  } = {}
): DailyRecordContextType => {
  const hasRecord = Object.hasOwn(options, 'record');
  return {
    record: hasRecord
      ? options.record
      : {
          date: '2026-03-10',
          lastUpdated: '2026-03-10T12:00:00.000Z',
          beds: options.beds ?? {},
          discharges: options.discharges ?? [],
          transfers: [],
          cma: [],
          nursesDayShift: [],
          nursesNightShift: [],
          tensDayShift: [],
          tensNightShift: [],
          activeExtraBeds: [],
          bedTypeOverrides: {},
          handoffDayChecklist: {},
          handoffNightChecklist: {},
          handoffNovedadesDayShift: '',
          handoffNovedadesNightShift: '',
          medicalHandoffNovedades: '',
          medicalHandoffDoctor: '',
        },
    resetDay: sharedResetDay,
    syncStatus: 'idle',
    lastSyncTime: null,
    bootstrapPhase: 'record_ready',
    stabilityRules: {
      isDateLocked: false,
      isDayShiftLocked: false,
      isNightShiftLocked: false,
      canEditField: () => true,
      canPerformActions: true,
    },
  } as unknown as DailyRecordContextType;
};

const createProviderWrapper = ({
  getDailyRecord = () => createDailyRecordContextValue(),
  tableConfig = createTableConfigValue(),
}: {
  getDailyRecord?: () => DailyRecordContextType;
  tableConfig?: TableConfigContextType;
} = {}) => {
  const Wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(
      UIProvider,
      null,
      React.createElement(
        TableConfigContext.Provider,
        { value: tableConfig },
        React.createElement(
          CensusActionCommandsContext.Provider,
          { value: sharedActionCommands },
          // eslint-disable-next-line react/no-children-prop
          React.createElement(DailyRecordProvider, { value: getDailyRecord(), children })
        )
      )
    );
  Wrapper.displayName = 'CensusTableBindingsWrapper';
  return Wrapper;
};

describe('useCensusTableBindingsModel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useClinicalDocumentPresenceByBed).mockReturnValue({});
    vi.useRealTimers();
    mockUseAuth.mockReturnValue({ role: 'viewer', remoteSyncStatus: 'ready' });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns not-ready when the base table model has no beds payload yet', () => {
    const { result } = renderHook(
      () =>
        useCensusTableBindingsModel({
          currentDateString: '2026-03-10',
        }),
      {
        wrapper: createProviderWrapper({
          getDailyRecord: () => createDailyRecordContextValue({ record: null }),
        }),
      }
    );

    expect(result.current.isReady).toBe(false);
    expect(result.current.bindings).toBeNull();
  });

  it('keeps the table paintable while remote table config is still loading', () => {
    const { result } = renderHook(
      () =>
        useCensusTableBindingsModel({
          currentDateString: '2026-03-10',
        }),
      {
        wrapper: createProviderWrapper({
          tableConfig: createTableConfigValue({ isLoading: true }),
        }),
      }
    );

    expect(result.current.isReady).toBe(true);
    expect(result.current.recordDate).toBe('2026-03-10');
    expect(result.current.bindings?.bodyProps.currentDateString).toBe('2026-03-10');
    expect(result.current.bindings?.tableStyle.minWidth).toBe('100%');
  });

  it('preserves headerProps, projected columns, and tableStyle references across bed edits', () => {
    mockUseAuth.mockReturnValue({ role: 'nurse_hospital', remoteSyncStatus: 'ready' });
    const sharedTableConfig = createTableConfigValue();
    let currentValue = createDailyRecordContextValue({ beds: {} });

    const { result, rerender } = renderHook(
      () => useCensusTableBindingsModel({ currentDateString: '2026-03-10' }),
      {
        wrapper: createProviderWrapper({
          getDailyRecord: () => currentValue,
          tableConfig: sharedTableConfig,
        }),
      }
    );

    const firstHeaderProps = result.current.bindings?.headerProps;
    const firstBodyColumns = result.current.bindings?.bodyProps.columns;
    const firstTableStyle = result.current.bindings?.tableStyle;

    currentValue = createDailyRecordContextValue({
      beds: { R1: { bedId: 'R1', patientName: 'Updated' } },
    });
    rerender();

    expect(result.current.bindings?.headerProps).toBe(firstHeaderProps);
    expect(result.current.bindings?.bodyProps.columns).toBe(firstBodyColumns);
    expect(result.current.bindings?.tableStyle).toBe(firstTableStyle);
  });

  it('defers the remote clinical document presence lookup until after the table can paint', async () => {
    vi.useFakeTimers();
    mockUseAuth.mockReturnValue({ role: 'doctor_urgency', remoteSyncStatus: 'ready' });
    vi.mocked(useClinicalDocumentPresenceByBed).mockReturnValue({ R1: 2 });

    const { result, rerender } = renderHook(
      () =>
        useCensusTableBindingsModel({
          currentDateString: '2026-03-10',
        }),
      {
        wrapper: createProviderWrapper({
          getDailyRecord: () =>
            createDailyRecordContextValue({ discharges: [{ rut: '11.111.111-1' }] }),
        }),
      }
    );

    expect(useClinicalDocumentPresenceByBed).toHaveBeenLastCalledWith({
      unifiedRows: expect.any(Array),
      enabled: false,
    });
    expect(result.current.isReady).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    rerender();

    expect(useClinicalDocumentPresenceByBed).toHaveBeenLastCalledWith({
      unifiedRows: expect.any(Array),
      enabled: true,
    });
    expect(result.current.isReady).toBe(true);
    expect(result.current.bindings?.bodyProps.clinicalDocumentCountsByBedId).toEqual({ R1: 2 });
    expect(result.current.bindings?.bodyProps.dischargedRuts).toEqual(new Set(['11.111.111-1']));
  });

  it('disables remote clinical document presence lookup outside ready sync', () => {
    mockUseAuth.mockReturnValue({ role: 'doctor_urgency', remoteSyncStatus: 'local_only' });

    renderHook(
      () =>
        useCensusTableBindingsModel({
          currentDateString: '2026-03-10',
        }),
      { wrapper: createProviderWrapper() }
    );

    expect(useClinicalDocumentPresenceByBed).toHaveBeenCalledWith({
      unifiedRows: expect.any(Array),
      enabled: false,
    });
  });
});
