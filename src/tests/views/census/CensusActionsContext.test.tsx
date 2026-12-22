// @vitest-environment jsdom
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_EVACUATION_METHOD,
  DEFAULT_RECEIVING_CENTER,
  DEFAULT_TRANSFER_ESCORT,
} from '@/constants/clinicalMovementConstants';
import {
  CensusActionsProvider,
  useCensusActionCommands,
  useCensusActions,
  useCensusActionState,
} from '@/features/census/components/CensusActionsContext';
import { DataFactory } from '@/tests/factories/DataFactory';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
  createCensusTestMovementActionsValue,
  createCensusTestUIValue,
} from '@/tests/support/censusTestHarness';
import type { DailyRecord } from '@/types/domain/dailyRecord';

const buildCopyActionState = () => ({
  type: 'copy' as const,
  sourceBedId: 'R1',
  targetBedId: 'R2',
});

const createDeferredVoid = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>(res => {
    resolve = () => res();
  });

  return { promise, resolve };
};

describe('CensusActionsContext', () => {
  let currentRecord: DailyRecord | null = null;
  let clearPatient = vi.fn();
  let moveOrCopyPatient = vi.fn();
  let copyPatientToDate = vi.fn();
  let confirm = vi.fn();
  const mockNotifyError = vi.fn();
  const addDischarge = vi.fn();
  const addTransfer = vi.fn();
  const addCMA = vi.fn();

  const wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <CensusTestHarness
      ui={createCensusTestUIValue({ confirm, error: mockNotifyError })}
      dailyRecord={createCensusTestDailyRecordValue({
        record: currentRecord,
        overrides: {
          clearPatient,
          moveOrCopyPatient,
          copyPatientToDate,
        },
      })}
      movementActions={createCensusTestMovementActionsValue({
        addDischarge,
        addTransfer,
        addCMA,
      })}
    >
      <CensusActionsProvider>{children}</CensusActionsProvider>
    </CensusTestHarness>
  );

  const renderActions = () =>
    renderHook(
      () => ({
        state: useCensusActionState(),
        commands: useCensusActionCommands(),
      }),
      { wrapper }
    );

  beforeEach(() => {
    vi.clearAllMocks();
    currentRecord = null;
    clearPatient = vi.fn();
    moveOrCopyPatient = vi.fn();
    copyPatientToDate = vi.fn().mockResolvedValue(undefined);
    confirm = vi.fn().mockResolvedValue(true);
  });

  const prepareCopy = (nextCopyPatientToDate: typeof copyPatientToDate) => {
    currentRecord = DataFactory.createMockDailyRecord('2026-02-13', {
      beds: {
        R1: DataFactory.createMockPatient('R1', { patientName: 'Paciente 1' }),
        R2: DataFactory.createMockPatient('R2', { patientName: '' }),
      },
    });
    copyPatientToDate = nextCopyPatientToDate;
  };

  it('throws outside provider', () => {
    expect(() => renderHook(() => useCensusActionState())).toThrow(
      'useCensusActionState must be used within a CensusActionsProvider'
    );
    expect(() => renderHook(() => useCensusActionCommands())).toThrow(
      'useCensusActionCommands must be used within a CensusActionsProvider'
    );
  });

  it('keeps commands reference stable on local state updates', () => {
    const { result } = renderActions();

    const initialCommandsRef = result.current.commands;

    act(() => {
      result.current.state.setActionState({
        type: 'move',
        sourceBedId: 'R1',
        targetBedId: 'R2',
      });
    });

    expect(result.current.state.actionState).toEqual({
      type: 'move',
      sourceBedId: 'R1',
      targetBedId: 'R2',
    });
    expect(result.current.commands).toBe(initialCommandsRef);
  });

  it('exposes merged state and command contract through useCensusActions', () => {
    const { result } = renderHook(() => useCensusActions(), { wrapper });

    expect(result.current.actionState).toEqual({
      type: null,
      sourceBedId: null,
      targetBedId: null,
    });
    expect(typeof result.current.executeMoveOrCopy).toBe('function');
    expect(typeof result.current.handleRowAction).toBe('function');
    expect(typeof result.current.setTransferState).toBe('function');
  });

  it.each(['discharge', 'transfer'] as const)(
    'keeps the %s form open when the time is invalid',
    async action => {
      const { result } = renderActions();
      await act(async () => {
        await result.current.commands.handleRowAction(
          action,
          'R1',
          DataFactory.createMockPatient('R1', { patientName: 'Caso sintético' })
        );
      });
      await act(async () => {
        if (action === 'discharge')
          result.current.commands.executeDischarge({ status: 'Vivo', time: '2500' });
        else result.current.commands.executeTransfer({ time: '25:00' });
      });
      const form =
        action === 'discharge'
          ? result.current.state.dischargeState
          : result.current.state.transferState;
      expect(form).toMatchObject({ isOpen: true, bedId: 'R1' });
      expect(addTransfer).not.toHaveBeenCalled();
      expect(addDischarge).not.toHaveBeenCalled();
      expect(mockNotifyError).toHaveBeenCalledWith(
        action === 'discharge' ? 'Datos de alta incompletos' : 'Datos de traslado incompletos',
        expect.any(String)
      );
    }
  );

  it('uses copy-specific notification title when copy-to-date execution fails', async () => {
    prepareCopy(vi.fn().mockRejectedValue(new Error('copy failed')));
    const { result } = renderActions();

    act(() => {
      result.current.state.setActionState(buildCopyActionState());
    });

    act(() => {
      result.current.commands.executeMoveOrCopy('2026-02-14');
    });

    await waitFor(() => {
      expect(mockNotifyError).toHaveBeenCalledWith('No se pudo copiar', expect.any(String));
    });
  });

  it('ignores concurrent move/copy execution while one request is pending', async () => {
    const deferredCopy = createDeferredVoid();
    const pendingCopy = vi.fn().mockImplementation(() => deferredCopy.promise);
    prepareCopy(pendingCopy);
    const { result } = renderActions();

    act(() => {
      result.current.state.setActionState(buildCopyActionState());
    });

    act(() => {
      result.current.commands.executeMoveOrCopy('2026-02-14');
      result.current.commands.executeMoveOrCopy('2026-02-14');
    });

    expect(pendingCopy).toHaveBeenCalledTimes(1);

    await act(async () => {
      deferredCopy.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(result.current.state.actionState.type).toBeNull();
    });

    act(() => {
      result.current.state.setActionState(buildCopyActionState());
    });

    await waitFor(() => {
      expect(result.current.state.actionState.type).toBe('copy');
    });

    act(() => {
      result.current.commands.executeMoveOrCopy('2026-02-14');
    });

    await waitFor(() => {
      expect(pendingCopy).toHaveBeenCalledTimes(2);
    });
  });

  it.each(['move', 'copy', 'discharge', 'transfer'] as const)(
    'opens %s directly for the selected bed',
    async action => {
      const { result } = renderActions();
      const patient = DataFactory.createMockPatient('R1', { patientName: 'Caso sintético' });
      await act(async () => {
        await result.current.commands.handleRowAction(action, 'R1', patient);
      });
      const { actionState, dischargeState, transferState } = result.current.state;
      expect(confirm).not.toHaveBeenCalled();
      expect(dischargeState.isOpen).toBe(action === 'discharge');
      expect(transferState.isOpen).toBe(action === 'transfer');
      if (action === 'discharge')
        expect(dischargeState).toMatchObject({ bedId: 'R1', status: 'Vivo' });
      else if (action === 'transfer')
        expect(transferState).toMatchObject({
          bedId: 'R1',
          evacuationMethod: DEFAULT_EVACUATION_METHOD,
          receivingCenter: DEFAULT_RECEIVING_CENTER,
          transferEscort: DEFAULT_TRANSFER_ESCORT,
        });
      else expect(actionState).toEqual({ type: action, sourceBedId: 'R1', targetBedId: null });
    }
  );

  it.each(['clear', 'invalid', 'cma'] as const)(
    'leaves the record untouched when %s is cancelled',
    async action => {
      confirm = vi.fn().mockResolvedValue(false);
      const { result } = renderActions();
      const patient = DataFactory.createMockPatient('R1', {
        patientName: 'Caso sintético',
        clinicalEpisodeId: '900200',
      });
      await act(async () => {
        await result.current.commands.handleRowAction(action, 'R1', patient);
      });
      expect(confirm).toHaveBeenCalledOnce();
      expect(clearPatient).not.toHaveBeenCalled();
      expect(addCMA).not.toHaveBeenCalled();
      expect(mockNotifyError).not.toHaveBeenCalled();
    }
  );

  it('shows fallback notification when a row action throws unexpectedly', async () => {
    clearPatient = vi.fn(() => {
      throw new Error('unexpected');
    });
    confirm = vi.fn().mockResolvedValue(true);

    const { result } = renderHook(() => useCensusActionCommands(), { wrapper });

    await act(async () => {
      await result.current.handleRowAction(
        'clear',
        'R1',
        DataFactory.createMockPatient('R1', { patientName: 'Paciente 1' })
      );
    });

    expect(mockNotifyError).toHaveBeenCalledWith(
      'No se pudo ejecutar la acción',
      'Ocurrió un error inesperado al procesar la acción del paciente.'
    );
  });

  it('ignores concurrent discharge execution while one request is in flight', async () => {
    const { result } = renderActions();

    act(() => {
      result.current.state.setDischargeState(prev => ({
        ...prev,
        bedId: 'R1',
        isOpen: true,
        time: '10:00',
      }));
    });

    act(() => {
      result.current.commands.executeDischarge();
      result.current.commands.executeDischarge();
    });

    await waitFor(() => {
      expect(addDischarge).toHaveBeenCalledTimes(1);
      expect(result.current.state.dischargeState.isOpen).toBe(false);
    });
  });

  it('ignores concurrent transfer execution while one request is in flight', async () => {
    const { result } = renderActions();

    act(() => {
      result.current.state.setTransferState(prev => ({
        ...prev,
        bedId: 'R1',
        isOpen: true,
        time: '10:00',
      }));
    });

    act(() => {
      result.current.commands.executeTransfer();
      result.current.commands.executeTransfer();
    });

    await waitFor(() => {
      expect(addTransfer).toHaveBeenCalledTimes(1);
      expect(result.current.state.transferState.isOpen).toBe(false);
    });
  });
});
