// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import {
  CensusActionsProvider,
  useCensusActionCommands,
  useCensusActionState,
  useCensusActions,
} from '@/features/census/components/CensusActionsContext';
import {
  DEFAULT_EVACUATION_METHOD,
  DEFAULT_RECEIVING_CENTER,
  DEFAULT_TRANSFER_ESCORT,
} from '@/constants/clinicalMovementConstants';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { DataFactory } from '@/tests/factories/DataFactory';

const mockedUseDailyRecordData = vi.fn();
const mockedUseDailyRecordBedActions = vi.fn();
const mockedUseDailyRecordMovementActions = vi.fn();
const mockedUseConfirmDialog = vi.fn();
const mockedUseNotification = vi.fn();

vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordRecord: () => mockedUseDailyRecordData().record,
  useDailyRecordRecordReader: () => () => mockedUseDailyRecordData().record,
  useDailyRecordStability: () => mockedUseDailyRecordData().stabilityRules,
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

const wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <CensusActionsProvider>{children}</CensusActionsProvider>
);

const renderActions = () =>
  renderHook(
    () => ({
      state: useCensusActionState(),
      commands: useCensusActionCommands(),
    }),
    { wrapper }
  );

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
  const mockNotifyError = vi.fn();
  const addDischarge = vi.fn();
  const addTransfer = vi.fn();

  const setRecord = (record: DailyRecord | null) => {
    mockedUseDailyRecordData.mockReturnValue({
      record,
      stabilityRules: {
        isDateLocked: false,
        isDayShiftLocked: false,
        isNightShiftLocked: false,
        canEditField: () => true,
        canPerformActions: true,
      },
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();

    setRecord(null);

    mockedUseDailyRecordBedActions.mockReturnValue({
      clearPatient: vi.fn(),
      moveOrCopyPatient: vi.fn(),
      copyPatientToDate: vi.fn().mockResolvedValue(undefined),
    });

    mockedUseDailyRecordMovementActions.mockReturnValue({
      addDischarge,
      updateDischarge: vi.fn(),
      addTransfer,
      updateTransfer: vi.fn(),
      addCMA: vi.fn(),
    });

    mockedUseConfirmDialog.mockReturnValue({
      confirm: vi.fn().mockResolvedValue(true),
    });

    mockedUseNotification.mockReturnValue({
      error: mockNotifyError,
      warning: vi.fn(),
      success: vi.fn(),
      info: vi.fn(),
    });
  });

  const prepareCopy = (copyPatientToDate: ReturnType<typeof vi.fn>) => {
    const record = DataFactory.createMockDailyRecord('2026-02-13', {
      beds: {
        R1: DataFactory.createMockPatient('R1', { patientName: 'Paciente 1' }),
        R2: DataFactory.createMockPatient('R2', { patientName: '' }),
      },
    });

    setRecord(record);

    mockedUseDailyRecordBedActions.mockReturnValue({
      clearPatient: vi.fn(),
      moveOrCopyPatient: vi.fn(),
      copyPatientToDate,
    });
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
    const copyPatientToDate = vi.fn().mockImplementation(() => deferredCopy.promise);
    prepareCopy(copyPatientToDate);
    const { result } = renderActions();

    act(() => {
      result.current.state.setActionState(buildCopyActionState());
    });

    act(() => {
      result.current.commands.executeMoveOrCopy('2026-02-14');
      result.current.commands.executeMoveOrCopy('2026-02-14');
    });

    expect(copyPatientToDate).toHaveBeenCalledTimes(1);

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
      expect(copyPatientToDate).toHaveBeenCalledTimes(2);
    });
  });

  it.each(['move', 'copy', 'discharge', 'transfer'] as const)(
    'opens %s directly for the selected bed',
    async action => {
      const { result } = renderActions();
      const confirm = mockedUseConfirmDialog().confirm;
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
      const confirm = vi.fn().mockResolvedValue(false);
      mockedUseConfirmDialog.mockReturnValue({ confirm });
      const { result } = renderActions();
      const patient = DataFactory.createMockPatient('R1', {
        patientName: 'Caso sintético',
        clinicalEpisodeId: '900200',
      });
      await act(async () => {
        await result.current.commands.handleRowAction(action, 'R1', patient);
      });
      expect(confirm).toHaveBeenCalledOnce();
      expect(mockedUseDailyRecordBedActions().clearPatient).not.toHaveBeenCalled();
      expect(mockedUseDailyRecordMovementActions().addCMA).not.toHaveBeenCalled();
      expect(mockNotifyError).not.toHaveBeenCalled();
    }
  );

  it('shows fallback notification when a row action throws unexpectedly', async () => {
    mockedUseDailyRecordBedActions.mockReturnValue({
      clearPatient: vi.fn(() => {
        throw new Error('unexpected');
      }),
      moveOrCopyPatient: vi.fn(),
      copyPatientToDate: vi.fn().mockResolvedValue(undefined),
    });

    mockedUseConfirmDialog.mockReturnValue({
      confirm: vi.fn().mockResolvedValue(true),
    });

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
