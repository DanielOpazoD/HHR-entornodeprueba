// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useCensusTableDependencies } from '@/features/census/hooks/useCensusTableDependencies';
import {
  useDailyRecordBeds,
  useDailyRecordMeta,
  useDailyRecordOverrides,
} from '@/context/DailyRecordContext';
import { useDailyRecordDayActions } from '@/context/useDailyRecordScopedActions';
import { useCensusActionCommands } from '@/features/census/context/censusActionContexts';
import { useConfirmDialog, useNotification } from '@/context/UIContext';
import { useAuth } from '@/context/AuthContext';
import { useTableConfig } from '@/context/TableConfigContext';

vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordBeds: vi.fn(),
  useDailyRecordMeta: vi.fn(),
  useDailyRecordOverrides: vi.fn(),
}));

vi.mock('@/context/useDailyRecordScopedActions', () => ({
  useDailyRecordDayActions: vi.fn(),
}));

vi.mock('@/features/census/context/censusActionContexts', () => ({
  useCensusActionCommands: vi.fn(),
}));

vi.mock('@/context/UIContext', () => ({
  useConfirmDialog: vi.fn(),
  useNotification: vi.fn(),
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('@/context/TableConfigContext', () => ({
  useTableConfig: vi.fn(),
}));

const asHookValue = <T>(value: Partial<T>): T => value as T;

describe('useCensusTableDependencies', () => {
  const resetDay = vi.fn();
  const handleRowAction = vi.fn();
  const confirm = vi.fn();
  const warning = vi.fn();
  const updateColumnWidth = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(useDailyRecordBeds).mockReturnValue(
      asHookValue<ReturnType<typeof useDailyRecordBeds>>({})
    );
    vi.mocked(useDailyRecordMeta).mockReturnValue(
      asHookValue<ReturnType<typeof useDailyRecordMeta>>({
        date: '2026-02-20',
        rayenCoverageCompletedAt: '',
        activeExtraBeds: ['E1'],
      })
    );
    vi.mocked(useDailyRecordOverrides).mockReturnValue(
      asHookValue<ReturnType<typeof useDailyRecordOverrides>>({})
    );
    vi.mocked(useDailyRecordDayActions).mockReturnValue(
      asHookValue<ReturnType<typeof useDailyRecordDayActions>>({
        resetDay,
      })
    );
    vi.mocked(useCensusActionCommands).mockReturnValue(
      asHookValue<ReturnType<typeof useCensusActionCommands>>({
        handleRowAction,
      })
    );
    vi.mocked(useConfirmDialog).mockReturnValue(
      asHookValue<ReturnType<typeof useConfirmDialog>>({
        confirm,
      })
    );
    vi.mocked(useNotification).mockReturnValue(
      asHookValue<ReturnType<typeof useNotification>>({
        warning,
      })
    );
    vi.mocked(useAuth).mockReturnValue(
      asHookValue<ReturnType<typeof useAuth>>({
        role: 'admin',
      })
    );
    vi.mocked(useTableConfig).mockReturnValue(
      asHookValue<ReturnType<typeof useTableConfig>>({
        config: {
          columns: {
            actions: 50,
            bed: 80,
            type: 60,
            name: 200,
            access: 64,
            rut: 100,
            age: 50,
            diagnosis: 200,
            specialty: 80,
            status: 100,
            admission: 100,
            dmi: 60,
            scores: 56,
            cqx: 60,
            upc: 60,
          },
          pageMargin: 20,
          version: 1,
          lastUpdated: '2026-02-20T00:00:00.000Z',
        },
        isLoading: false,
        isEditMode: false,
        updateColumnWidth,
      })
    );
  });

  it('returns dependencies from all context/hooks in one object', () => {
    const { result } = renderHook(() => useCensusTableDependencies());

    expect(result.current.role).toBe('admin');
    expect(result.current.meta?.activeExtraBeds).toEqual(['E1']);
    expect(result.current.config.columns.bed).toBe(80);
    expect(result.current.tableConfigLoading).toBe(false);
    expect(result.current.resetDay).toBe(resetDay);
    expect(result.current.handleRowAction).toBe(handleRowAction);
    expect(result.current.confirm).toBe(confirm);
    expect(result.current.warning).toBe(warning);
    expect(result.current.updateColumnWidth).toBe(updateColumnWidth);
  });
});
