// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_EVACUATION_METHOD,
  DEFAULT_RECEIVING_CENTER,
  DEFAULT_TRANSFER_ESCORT,
} from '@/constants/clinicalMovementConstants';
import { useCensusActionsProviderModel } from '@/features/census/hooks/useCensusActionsProviderModel';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
  createCensusTestMovementActionsValue,
  createCensusTestUIValue,
} from '@/tests/support/censusTestHarness';

/** One set of provider values per test, so the hook sees the same identities on every render. */
const createProviderWrapper = (
  movementActions: Parameters<typeof createCensusTestMovementActionsValue>[0] = {}
) => {
  const harnessProps = {
    dailyRecord: createCensusTestDailyRecordValue({
      record: null,
      stabilityRules: {
        isDateLocked: false,
        isDayShiftLocked: false,
        isNightShiftLocked: false,
        canEditField: () => true,
        canPerformActions: true,
      },
      overrides: {
        clearPatient: vi.fn(),
        moveOrCopyPatient: vi.fn(),
        copyPatientToDate: vi.fn().mockResolvedValue(undefined),
      },
    }),
    movementActions: createCensusTestMovementActionsValue({
      updateDischarge: vi.fn(),
      updateTransfer: vi.fn(),
      addCMA: vi.fn(),
      ...movementActions,
    }),
    ui: createCensusTestUIValue({
      confirm: vi.fn().mockResolvedValue(true),
      error: vi.fn(),
      warning: vi.fn(),
      success: vi.fn(),
      info: vi.fn(),
    }),
  };
  const Wrapper = ({ children }: { children: ReactNode }) =>
    createElement(CensusTestHarness, harnessProps, children);
  Wrapper.displayName = 'CensusActionsProviderModelWrapper';
  return Wrapper;
};

describe('useCensusActionsProviderModel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses injected clock provider for default discharge/transfer time payloads', async () => {
    const addDischarge = vi.fn();
    const addTransfer = vi.fn();

    const { result } = renderHook(
      () =>
        useCensusActionsProviderModel({
          getCurrentTime: () => '07:45',
        }),
      { wrapper: createProviderWrapper({ addDischarge, addTransfer }) }
    );

    act(() => {
      result.current.stateValue.setDischargeState(prev => ({
        ...prev,
        bedId: 'R1',
        isOpen: true,
        time: undefined,
      }));
    });

    await act(async () => {
      result.current.commandsValue.executeDischarge();
    });

    expect(addDischarge).toHaveBeenCalledWith('R1', { status: 'Vivo', time: '07:45' });

    act(() => {
      result.current.stateValue.setTransferState(prev => ({
        ...prev,
        bedId: 'R2',
        isOpen: true,
        time: undefined,
      }));
    });

    await act(async () => {
      result.current.commandsValue.executeTransfer();
    });

    expect(addTransfer).toHaveBeenCalledWith('R2', {
      evacuationMethod: DEFAULT_EVACUATION_METHOD,
      receivingCenter: DEFAULT_RECEIVING_CENTER,
      receivingCenterOther: '',
      transferEscort: DEFAULT_TRANSFER_ESCORT,
      time: '07:45',
    });
  });

  it('keeps commandsValue referentially stable across modal state changes', () => {
    const { result } = renderHook(() => useCensusActionsProviderModel(), {
      wrapper: createProviderWrapper(),
    });
    const initialCommands = result.current.commandsValue;

    act(() => {
      result.current.stateValue.setActionState({
        type: 'move',
        sourceBedId: 'R1',
        targetBedId: 'R2',
      });
    });

    expect(result.current.commandsValue).toBe(initialCommands);
    expect(result.current.stateValue.actionState).toEqual({
      type: 'move',
      sourceBedId: 'R1',
      targetBedId: 'R2',
    });
  });
});
