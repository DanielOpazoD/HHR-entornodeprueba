// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useCensusTableRuntime } from '@/features/census/hooks/useCensusTableRuntime';
import { getDefaultConfig } from '@/services/storage/tableConfigService';
import { buildCensusBedRows } from '@/features/census/controllers/censusTableViewController';

vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordBeds: () => dependencies.beds,
  useDailyRecordMeta: () => dependencies.meta,
}));
vi.mock('@/context/useDailyRecordScopedActions', () => ({
  useDailyRecordDayActions: () => ({ resetDay: dependencies.resetDay }),
}));
vi.mock('@/features/census/context/censusActionContexts', () => ({
  useCensusActionCommands: () => ({ handleRowAction: dependencies.handleRowAction }),
}));
vi.mock('@/context/UIContext', () => ({
  useConfirmDialog: () => ({ confirm: dependencies.confirm }),
  useNotification: () => ({ warning: dependencies.warning }),
}));
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ role: dependencies.role }),
}));
vi.mock('@/context/TableConfigContext', () => ({
  useTableConfig: () => ({
    config: dependencies.config,
    isLoading: false,
    isEditMode: false,
    updateColumnWidth: dependencies.updateColumnWidth,
  }),
}));
vi.mock('@/features/census/controllers/censusTableViewController', async original => ({
  ...(await original<typeof import('@/features/census/controllers/censusTableViewController')>()),
  buildCensusBedRows: vi.fn(
    (await original<typeof import('@/features/census/controllers/censusTableViewController')>())
      .buildCensusBedRows
  ),
}));
const dependencies = {
  beds: {},
  meta: undefined,
  config: getDefaultConfig(),
  role: 'admin',
  resetDay: vi.fn(),
  handleRowAction: vi.fn(),
  confirm: vi.fn(),
  warning: vi.fn(),
  updateColumnWidth: vi.fn(),
};
it('builds unchanged rows once across five renders without staff configuration', () => {
  const { result, rerender } = renderHook(() =>
    useCensusTableRuntime({ currentDateString: '2026-11-06' })
  );
  const rows = result.current.unifiedRows;
  const initialResize = result.current.handleColumnResize;
  for (let i = 0; i < 4; i++) rerender();
  expect(buildCensusBedRows).toHaveBeenCalledTimes(1);
  expect(result.current.unifiedRows).toBe(rows);
  expect(result.current.handleColumnResize).toBe(initialResize);
  dependencies.beds = {};
  rerender();
  expect(buildCensusBedRows).toHaveBeenCalledTimes(2);
  expect(result.current.unifiedRows).not.toBe(rows);
  expect(result.current.handleColumnResize).toBe(initialResize);

  act(() => {
    result.current.handleColumnResize('bed')(144);
    result.current.handleColumnResize('diagnosis')(220);
  });

  expect(dependencies.updateColumnWidth).toHaveBeenNthCalledWith(1, 'bed', 144);
  expect(dependencies.updateColumnWidth).toHaveBeenNthCalledWith(2, 'diagnosis', 220);
});
