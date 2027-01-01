// @vitest-environment jsdom
import React from 'react';
import { act } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { buildCensusBedRows } from '@/features/census/controllers/censusTableViewController';
import { useCensusTableBindingsModel } from '@/features/census/hooks/useCensusTableBindingsModel';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
  createCensusTestTableConfigValue,
  createCensusTestUIValue,
} from '@/tests/support/censusTestHarness';
import { createAuthRenderHook, createTestAuthValue } from '@/tests/support/authTestContext';

vi.unmock('@/context/AuthContext');
const renderHook = createAuthRenderHook(
  createTestAuthValue({ role: 'admin', remoteSyncStatus: 'local_only' })
);
vi.mock('@/features/census/hooks/useClinicalDocumentPresenceByBed', () => ({
  useClinicalDocumentPresenceByBed: () => ({}),
}));
vi.mock('@/features/census/controllers/censusTableViewController', async original => ({
  ...(await original<typeof import('@/features/census/controllers/censusTableViewController')>()),
  buildCensusBedRows: vi.fn(
    (await original<typeof import('@/features/census/controllers/censusTableViewController')>())
      .buildCensusBedRows
  ),
}));

it('builds unchanged rows once across five renders without staff configuration', () => {
  const updateColumnWidth = vi.fn();
  const resetDay = vi.fn().mockResolvedValue(undefined);
  const handleRowAction = vi.fn();
  const ui = createCensusTestUIValue();
  const tableConfig = createCensusTestTableConfigValue({ updateColumnWidth });
  let dailyRecord = createCensusTestDailyRecordValue({
    date: '2026-11-06',
    beds: {},
    overrides: { resetDay },
  });

  const { result, rerender } = renderHook(
    () => useCensusTableBindingsModel({ currentDateString: '2026-11-06' }),
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <CensusTestHarness
          ui={ui}
          tableConfig={tableConfig}
          dailyRecord={dailyRecord}
          actionCommands={{ handleRowAction }}
        >
          {children}
        </CensusTestHarness>
      ),
    }
  );
  const rows = result.current.bindings?.bodyProps.unifiedRows;
  const initialResize = result.current.bindings?.headerProps.onResizeColumn;
  for (let i = 0; i < 4; i++) rerender();
  expect(buildCensusBedRows).toHaveBeenCalledTimes(1);
  expect(result.current.bindings?.bodyProps.unifiedRows).toBe(rows);
  expect(result.current.bindings?.headerProps.onResizeColumn).toBe(initialResize);

  dailyRecord = createCensusTestDailyRecordValue({
    date: '2026-11-06',
    beds: {},
    overrides: { resetDay },
  });
  rerender();
  expect(buildCensusBedRows).toHaveBeenCalledTimes(2);
  expect(result.current.bindings?.bodyProps.unifiedRows).not.toBe(rows);
  expect(result.current.bindings?.headerProps.onResizeColumn).toBe(initialResize);

  act(() => {
    result.current.bindings?.headerProps.onResizeColumn('bed')(144);
    result.current.bindings?.headerProps.onResizeColumn('diagnosis')(220);
  });

  expect(updateColumnWidth).toHaveBeenNthCalledWith(1, 'bed', 144);
  expect(updateColumnWidth).toHaveBeenNthCalledWith(2, 'diagnosis', 220);
});
