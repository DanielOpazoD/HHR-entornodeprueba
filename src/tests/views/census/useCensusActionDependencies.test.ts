// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useCensusActionDependencies } from '@/features/census/hooks/useCensusActionDependencies';

const mockedUseDailyRecordRecord = vi.fn();
const mockedUseDailyRecordStability = vi.fn();
const mockedUseDailyRecordBedActions = vi.fn();
const mockedUseDailyRecordMovementActions = vi.fn();
const mockedUseConfirmDialog = vi.fn();
const mockedUseNotification = vi.fn();

vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordRecord: () => mockedUseDailyRecordRecord(),
  useDailyRecordStability: () => mockedUseDailyRecordStability(),
}));

vi.mock('@/context/useDailyRecordScopedActions', () => ({
  useDailyRecordBedActions: () => mockedUseDailyRecordBedActions(),
}));

vi.mock('@/features/census/context/CensusMovementActionsContext', () => ({
  useCensusMovementActions: () => mockedUseDailyRecordMovementActions(),
}));

vi.mock('@/context/UIContext', () => ({
  useConfirmDialog: () => mockedUseConfirmDialog(),
  useNotification: () => mockedUseNotification(),
}));

describe('useCensusActionDependencies', () => {
  it('returns required action/runtime dependencies from app contexts', () => {
    const clearPatient = vi.fn();
    const moveOrCopyPatient = vi.fn();
    const addDischarge = vi.fn();
    const updateDischarge = vi.fn();
    const addTransfer = vi.fn();
    const updateTransfer = vi.fn();
    const addCMA = vi.fn();
    const copyPatientToDate = vi.fn();
    const confirm = vi.fn();
    const notifyError = vi.fn();

    mockedUseDailyRecordRecord.mockReturnValue(null);
    mockedUseDailyRecordStability.mockReturnValue({ canPerformActions: true });
    mockedUseDailyRecordBedActions.mockReturnValue({
      clearPatient,
      moveOrCopyPatient,
      copyPatientToDate,
    });
    mockedUseDailyRecordMovementActions.mockReturnValue({
      addDischarge,
      updateDischarge,
      addTransfer,
      updateTransfer,
      addCMA,
    });
    mockedUseConfirmDialog.mockReturnValue({ confirm });
    mockedUseNotification.mockReturnValue({
      error: notifyError,
    });

    const { result } = renderHook(() => useCensusActionDependencies());

    expect(result.current.clearPatient).toBe(clearPatient);
    expect(result.current.moveOrCopyPatient).toBe(moveOrCopyPatient);
    expect(result.current.addDischarge).toBe(addDischarge);
    expect(result.current.updateDischarge).toBe(updateDischarge);
    expect(result.current.addTransfer).toBe(addTransfer);
    expect(result.current.updateTransfer).toBe(updateTransfer);
    expect(result.current.addCMA).toBe(addCMA);
    expect(result.current.copyPatientToDate).toBe(copyPatientToDate);
    expect(result.current.confirm).toBe(confirm);
    expect(result.current.notifyError).toBe(notifyError);
  });
});
