// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useCensusTableBindingsModel } from '@/features/census/hooks/useCensusTableBindingsModel';
import { getDefaultConfig } from '@/services/storage/tableConfigService';
import { buildCensusBedRows } from '@/features/census/controllers/censusTableViewController';

vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordBeds: () => dependencies.beds,
  useDailyRecordMeta: () => dependencies.meta,
  useDailyRecordMovements: () => dependencies.movements,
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
  useAuth: () => ({ role: dependencies.role, remoteSyncStatus: 'local_only' }),
}));
vi.mock('@/context/TableConfigContext', () => ({
  useTableConfig: () => ({
    config: dependencies.config,
    isLoading: false,
    isEditMode: false,
    updateColumnWidth: dependencies.updateColumnWidth,
  }),
}));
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
const dependencies = {
  beds: {},
  meta: undefined,
  movements: undefined,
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
    useCensusTableBindingsModel({ currentDateString: '2026-11-06' })
  );
  const rows = result.current.bindings?.bodyProps.unifiedRows;
  const initialResize = result.current.bindings?.headerProps.onResizeColumn;
  for (let i = 0; i < 4; i++) rerender();
  expect(buildCensusBedRows).toHaveBeenCalledTimes(1);
  expect(result.current.bindings?.bodyProps.unifiedRows).toBe(rows);
  expect(result.current.bindings?.headerProps.onResizeColumn).toBe(initialResize);
  dependencies.beds = {};
  rerender();
  expect(buildCensusBedRows).toHaveBeenCalledTimes(2);
  expect(result.current.bindings?.bodyProps.unifiedRows).not.toBe(rows);
  expect(result.current.bindings?.headerProps.onResizeColumn).toBe(initialResize);

  act(() => {
    result.current.bindings?.headerProps.onResizeColumn('bed')(144);
    result.current.bindings?.headerProps.onResizeColumn('diagnosis')(220);
  });

  expect(dependencies.updateColumnWidth).toHaveBeenNthCalledWith(1, 'bed', 144);
  expect(dependencies.updateColumnWidth).toHaveBeenNthCalledWith(2, 'diagnosis', 220);
});
