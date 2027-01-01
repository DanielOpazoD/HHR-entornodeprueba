// @vitest-environment jsdom
import React from 'react';
import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DailyRecordContextType } from '@/context/dailyRecordContextContracts';
import type { TableConfigContextType } from '@/context/TableConfigContext';
import { useCensusTableBindingsModel } from '@/features/census/hooks/useCensusTableBindingsModel';
import { useClinicalDocumentPresenceByBed } from '@/features/census/hooks/useClinicalDocumentPresenceByBed';
import { DataFactory } from '@/tests/factories/DataFactory';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
  createCensusTestTableConfigValue,
} from '@/tests/support/censusTestHarness';
import { createAuthRenderHook, createTestAuthValue } from '@/tests/support/authTestContext';

vi.mock('@/features/census/hooks/useClinicalDocumentPresenceByBed', () => ({
  useClinicalDocumentPresenceByBed: vi.fn(),
}));

vi.unmock('@/context/AuthContext');
let auth = createTestAuthValue({ role: 'viewer', remoteSyncStatus: 'ready' });
const renderHook = createAuthRenderHook(() => auth);

const sharedActionCommands = {
  handleRowAction: vi.fn(),
};

const sharedResetDay = vi.fn();

const createProviderWrapper = ({
  getDailyRecord = () =>
    createCensusTestDailyRecordValue({
      date: '2026-03-10',
      overrides: { resetDay: sharedResetDay },
    }),
  tableConfig = createCensusTestTableConfigValue(),
}: {
  getDailyRecord?: () => DailyRecordContextType;
  tableConfig?: TableConfigContextType;
} = {}) => {
  const Wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(
      CensusTestHarness,
      {
        dailyRecord: getDailyRecord(),
        tableConfig,
        actionCommands: sharedActionCommands,
      },
      children
    );
  Wrapper.displayName = 'CensusTableBindingsWrapper';
  return Wrapper;
};

describe('useCensusTableBindingsModel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useClinicalDocumentPresenceByBed).mockReturnValue({});
    vi.useRealTimers();
    auth = createTestAuthValue({ role: 'viewer', remoteSyncStatus: 'ready' });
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
          getDailyRecord: () => createCensusTestDailyRecordValue({ record: null }),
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
          tableConfig: createCensusTestTableConfigValue({ isLoading: true }),
        }),
      }
    );

    expect(result.current.isReady).toBe(true);
    expect(result.current.recordDate).toBe('2026-03-10');
    expect(result.current.bindings?.bodyProps.currentDateString).toBe('2026-03-10');
    expect(result.current.bindings?.tableStyle.minWidth).toBe('100%');
  });

  it('preserves headerProps, projected columns, and tableStyle references across bed edits', () => {
    auth = createTestAuthValue({ role: 'nurse_hospital', remoteSyncStatus: 'ready' });
    const sharedTableConfig = createCensusTestTableConfigValue();
    let currentValue = createCensusTestDailyRecordValue({
      date: '2026-03-10',
      beds: {},
      overrides: { resetDay: sharedResetDay },
    });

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

    currentValue = createCensusTestDailyRecordValue({
      date: '2026-03-10',
      beds: { R1: DataFactory.createMockPatient('R1', { patientName: 'Updated' }) },
      overrides: { resetDay: sharedResetDay },
    });
    rerender();

    expect(result.current.bindings?.headerProps).toBe(firstHeaderProps);
    expect(result.current.bindings?.bodyProps.columns).toBe(firstBodyColumns);
    expect(result.current.bindings?.tableStyle).toBe(firstTableStyle);
  });

  it('defers the remote clinical document presence lookup until after the table can paint', async () => {
    vi.useFakeTimers();
    auth = createTestAuthValue({ role: 'doctor_urgency', remoteSyncStatus: 'ready' });
    vi.mocked(useClinicalDocumentPresenceByBed).mockReturnValue({ R1: 2 });

    const { result, rerender } = renderHook(
      () =>
        useCensusTableBindingsModel({
          currentDateString: '2026-03-10',
        }),
      {
        wrapper: createProviderWrapper({
          getDailyRecord: () =>
            createCensusTestDailyRecordValue({
              date: '2026-03-10',
              discharges: [DataFactory.createMockDischarge({ rut: '11.111.111-1' })],
              overrides: { resetDay: sharedResetDay },
            }),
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
    auth = createTestAuthValue({ role: 'doctor_urgency', remoteSyncStatus: 'local_only' });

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
