// @vitest-environment jsdom
import { DISCHARGE_TYPE_OTHER } from '@/constants/clinicalMovementConstants';
import { useDischargeModalForm } from '@/features/census/components/movements/useDischargeModalForm';
import { useDeliveryRoutePopoverState } from '@/features/census/components/patient-row/useDeliveryRoutePopoverState';
import { useDeviceHistoryEditor } from '@/features/census/components/patient-row/useDeviceHistoryEditor';
import { MOVEMENT_DATE_INVALID_ERROR } from '@/features/census/controllers/clinicalShiftCalendarController';
import { useCmaSectionActions } from '@/features/census/hooks/useCmaSectionActions';
import { useConfirmedMovementAction } from '@/features/census/hooks/useConfirmedMovementAction';
import { useModalFormFlow } from '@/features/census/hooks/useModalFormFlow';
import { DataFactory } from '@/tests/factories/DataFactory';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('useCmaSectionActions', () => {
  describe('useCmaSectionActions', () => {
    const confirm = vi.fn();
    const notifyError = vi.fn();
    const updateCMA = vi.fn();
    const updatePatientMultiple = vi.fn();
    const deleteCMA = vi.fn();
    const convertCmaToHomeDischarge = vi.fn();

    const cmaItem = DataFactory.createMockCMA({
      id: 'cma-1',
      originalBedId: 'R1',
      originalData: DataFactory.createMockPatient('R1'),
    });

    const renderActions = () =>
      renderHook(() =>
        useCmaSectionActions({
          confirm,
          notifyError,
          updateCMA,
          updatePatientMultiple,
          deleteCMA,
          convertCmaToHomeDischarge,
        })
      );

    beforeEach(() => {
      vi.clearAllMocks();
    });

    it('updates cma fields with partial patch', () => {
      const { result } = renderActions();

      act(() => {
        result.current.handleUpdate('cma-1', { dischargeTime: '10:20' });
      });

      expect(updateCMA).toHaveBeenCalledWith('cma-1', { dischargeTime: '10:20' });
    });

    it('undoes cma when confirmation is accepted', async () => {
      confirm.mockResolvedValueOnce(true);
      const { result } = renderActions();

      await act(async () => {
        await result.current.handleUndo(cmaItem);
      });

      await waitFor(() => {
        expect(updatePatientMultiple).toHaveBeenCalledWith('R1', cmaItem.originalData);
        expect(deleteCMA).toHaveBeenCalledWith('cma-1');
      });
    });

    it('notifies error when confirm flow fails', async () => {
      confirm.mockRejectedValueOnce(new Error('dialog fail'));
      const { result } = renderActions();

      await act(async () => {
        await result.current.handleUndo(cmaItem);
      });

      expect(notifyError).toHaveBeenCalledWith(
        'No se pudo deshacer',
        expect.stringContaining('No se pudo confirmar el deshacer CMA')
      );
    });

    it('deletes cma only when confirmation is accepted', async () => {
      confirm.mockResolvedValueOnce(true);
      const { result } = renderActions();

      await act(async () => {
        await result.current.handleDelete(cmaItem);
      });

      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Eliminar registro CMA',
          confirmText: 'Eliminar',
          variant: 'danger',
        })
      );
      expect(deleteCMA).toHaveBeenCalledWith('cma-1');
    });

    it('keeps cma when delete confirmation is rejected', async () => {
      confirm.mockResolvedValueOnce(false);
      const { result } = renderActions();

      await act(async () => {
        await result.current.handleDelete(cmaItem);
      });

      expect(deleteCMA).not.toHaveBeenCalled();
    });

    it('notifies error when delete confirmation flow fails', async () => {
      confirm.mockRejectedValueOnce(new Error('dialog fail'));
      const { result } = renderActions();

      await act(async () => {
        await result.current.handleDelete(cmaItem);
      });

      expect(notifyError).toHaveBeenCalledWith(
        'No se pudo eliminar',
        expect.stringContaining('No se pudo confirmar la eliminación CMA')
      );
    });

    it('converts cma to home discharge only when confirmation is accepted', async () => {
      confirm.mockResolvedValueOnce(true);
      const { result } = renderActions();

      await act(async () => {
        await result.current.handleConvertToDischarge(cmaItem);
      });

      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Convertir CMA a alta domicilio',
          confirmText: 'Convertir',
          variant: 'warning',
        })
      );
      expect(convertCmaToHomeDischarge).toHaveBeenCalledWith('cma-1');
    });
  });
});

describe('useConfirmedMovementAction', () => {
  describe('useConfirmedMovementAction', () => {
    it('runs action after accepted confirmation', async () => {
      const confirm = vi.fn().mockResolvedValue(true);
      const notifyError = vi.fn();
      const run = vi.fn();

      const { result } = renderHook(() =>
        useConfirmedMovementAction({
          confirm,
          notifyError,
        })
      );

      await act(async () => {
        await result.current({
          dialog: {
            title: 'Test',
            message: 'Confirm?',
            confirmText: 'OK',
            cancelText: 'Cancel',
            variant: 'warning',
          },
          run,
          errorTitle: 'Error',
        });
      });

      expect(confirm).toHaveBeenCalledTimes(1);
      expect(run).toHaveBeenCalledTimes(1);
      expect(notifyError).not.toHaveBeenCalled();
    });

    it('reports explicit error when confirm rejects', async () => {
      const confirm = vi.fn().mockRejectedValue(new Error('dialog crashed'));
      const notifyError = vi.fn();
      const run = vi.fn();

      const { result } = renderHook(() =>
        useConfirmedMovementAction({
          confirm,
          notifyError,
        })
      );

      await act(async () => {
        await result.current({
          dialog: {
            message: 'Confirm?',
          },
          run,
          errorTitle: 'No se pudo confirmar',
        });
      });

      expect(run).not.toHaveBeenCalled();
      expect(notifyError).toHaveBeenCalledWith(
        'No se pudo confirmar',
        expect.stringContaining('dialog crashed')
      );
    });

    it('reports explicit error when confirmed action fails asynchronously', async () => {
      const confirm = vi.fn().mockResolvedValue(true);
      const notifyError = vi.fn();
      const run = vi.fn().mockRejectedValue(new Error('mutation crashed'));

      const { result } = renderHook(() =>
        useConfirmedMovementAction({
          confirm,
          notifyError,
        })
      );

      await act(async () => {
        await result.current({
          dialog: {
            message: 'Confirm?',
          },
          run,
          errorTitle: 'No se pudo ejecutar',
        });
      });

      expect(confirm).toHaveBeenCalledTimes(1);
      expect(run).toHaveBeenCalledTimes(1);
      expect(notifyError).toHaveBeenCalledWith(
        'No se pudo ejecutar',
        expect.stringContaining('mutation crashed')
      );
    });

    it('ignores re-entrant calls while one confirmation is in flight', async () => {
      let resolveConfirm: ((value: boolean) => void) | null = null;
      const confirm = vi.fn().mockImplementation(
        () =>
          new Promise<boolean>(resolve => {
            resolveConfirm = resolve;
          })
      );
      const notifyError = vi.fn();
      const run = vi.fn();

      const { result } = renderHook(() =>
        useConfirmedMovementAction({
          confirm,
          notifyError,
        })
      );

      await act(async () => {
        void result.current({
          dialog: { message: 'A' },
          run,
          errorTitle: 'E',
        });
        void result.current({
          dialog: { message: 'B' },
          run,
          errorTitle: 'E',
        });
      });

      expect(confirm).toHaveBeenCalledTimes(1);
      expect(run).not.toHaveBeenCalled();

      await act(async () => {
        resolveConfirm?.(true);
      });

      expect(run).toHaveBeenCalledTimes(1);
      expect(notifyError).not.toHaveBeenCalled();
    });
  });
});

describe('useDeliveryRoutePopoverState', () => {
  describe('useDeliveryRoutePopoverState', () => {
    it('syncs draft from persisted props and saves normalized payload', () => {
      const onSave = vi.fn();
      const close = vi.fn();

      const { result, rerender } = renderHook(
        ({ route, date, cesareanLabor }) =>
          useDeliveryRoutePopoverState({
            deliveryRoute: route,
            deliveryDate: date,
            deliveryCesareanLabor: cesareanLabor,
            onSave,
          }),
        {
          initialProps: {
            route: undefined as 'Vaginal' | 'Cesárea' | undefined,
            date: undefined as string | undefined,
            cesareanLabor: undefined as 'Sin TdP' | 'Con TdP' | undefined,
          },
        }
      );

      expect(result.current.canSave).toBe(false);

      rerender({ route: 'Vaginal', date: '2026-02-14', cesareanLabor: undefined });
      expect(result.current.selectedRoute).toBe('Vaginal');
      expect(result.current.selectedDate).toBe('2026-02-14');
      expect(result.current.canSave).toBe(true);

      act(() => {
        result.current.setSelectedDate('   ');
      });
      act(() => {
        result.current.saveAndClose(close);
      });

      expect(onSave).toHaveBeenCalledWith('Vaginal', undefined, undefined);
      expect(close).toHaveBeenCalledTimes(1);
    });

    it('clears draft and persisted values', () => {
      const onSave = vi.fn();
      const close = vi.fn();

      const { result } = renderHook(() =>
        useDeliveryRoutePopoverState({
          deliveryRoute: 'Cesárea',
          deliveryDate: '2026-02-15',
          deliveryCesareanLabor: 'Con TdP',
          onSave,
        })
      );

      act(() => {
        result.current.clearAndClose(close);
      });

      expect(onSave).toHaveBeenCalledWith(undefined, undefined, undefined);
      expect(close).toHaveBeenCalledTimes(1);
      expect(result.current.selectedRoute).toBeUndefined();
      expect(result.current.selectedDate).toBe('');
      expect(result.current.selectedCesareanLabor).toBeUndefined();
    });
  });
});

describe('useDeviceHistoryEditor', () => {
  describe('useDeviceHistoryEditor', () => {
    it('initializes from current devices and supports update/delete flows', () => {
      const { result } = renderHook(() =>
        useDeviceHistoryEditor({
          history: [],
          currentDevices: ['CVC'],
          deviceDetails: { CVC: { installationDate: '2026-02-14' } },
          now: new Date('2026-02-15T06:00:00'),
          createId: vi.fn(() => 'mock-id'),
        })
      );

      expect(result.current.localHistory).toHaveLength(1);
      expect(result.current.localHistory[0].id).toBe('mock-id');

      act(() => {
        result.current.updateRecord('mock-id', { location: 'Brazo derecho' });
      });
      expect(result.current.localHistory[0].location).toBe('Brazo derecho');

      act(() => {
        result.current.deleteRecord('mock-id');
      });
      expect(result.current.localHistory).toHaveLength(0);
    });
  });
});

describe('useDischargeModalForm', () => {
  describe('useDischargeModalForm', () => {
    it('resets form state when modal opens and validates required other detail', () => {
      const onConfirm = vi.fn();

      const { result, rerender } = renderHook(
        ({ isOpen }) =>
          useDischargeModalForm({
            isOpen,
            status: 'Vivo',
            recordDate: '2024-12-11',
            includeMovementDate: false,
            initialType: undefined,
            initialOtherDetails: undefined,
            initialTime: undefined,
            dischargeTarget: 'both',
            hasClinicalCrib: true,
            resolveDefaultTime: () => '09:30',
            onConfirm,
          }),
        {
          initialProps: { isOpen: false },
        }
      );

      act(() => {
        rerender({ isOpen: true });
      });

      expect(result.current.dischargeTime).toBe('09:30');

      act(() => {
        result.current.setDischargeType(DISCHARGE_TYPE_OTHER);
      });
      act(() => {
        result.current.submit();
      });

      expect(onConfirm).not.toHaveBeenCalled();
      expect(result.current.errors.other).toBeTruthy();
    });

    it('submits typed payload with local target when form is valid', () => {
      const onConfirm = vi.fn();

      const { result } = renderHook(() =>
        useDischargeModalForm({
          isOpen: true,
          status: 'Vivo',
          recordDate: '2024-12-11',
          includeMovementDate: false,
          initialType: 'Voluntaria',
          initialOtherDetails: '',
          initialTime: '10:00',
          dischargeTarget: 'both',
          hasClinicalCrib: true,
          resolveDefaultTime: () => '09:30',
          onConfirm,
        })
      );

      act(() => {
        result.current.setLocalTarget('mother');
      });
      act(() => {
        result.current.submit();
      });

      expect(onConfirm).toHaveBeenCalledWith({
        status: 'Vivo',
        type: 'Voluntaria',
        typeOther: undefined,
        time: '10:00',
        movementDate: undefined,
        dischargeTarget: 'mother',
      });
    });

    it('allows editing discharge date to another calendar day and blocks invalid dates', () => {
      const onConfirm = vi.fn();

      const { result } = renderHook(() =>
        useDischargeModalForm({
          isOpen: true,
          status: 'Vivo',
          recordDate: '2024-12-11',
          includeMovementDate: true,
          initialType: 'Voluntaria',
          initialOtherDetails: '',
          initialTime: '10:00',
          initialMovementDate: '2024-12-10',
          dischargeTarget: 'both',
          hasClinicalCrib: true,
          resolveDefaultTime: () => '09:30',
          onConfirm,
        })
      );

      act(() => {
        result.current.submit();
      });

      expect(onConfirm).toHaveBeenCalledWith(
        expect.objectContaining({
          movementDate: '2024-12-10',
          time: '10:00',
        })
      );

      onConfirm.mockClear();
      act(() => {
        result.current.setDischargeDate('');
      });
      act(() => {
        result.current.submit();
      });

      expect(onConfirm).not.toHaveBeenCalled();
      expect(result.current.errors.dateTime).toBe(MOVEMENT_DATE_INVALID_ERROR);
    });

    it('falls back to default time when initial discharge time is invalid', () => {
      const { result } = renderHook(() =>
        useDischargeModalForm({
          isOpen: true,
          status: 'Vivo',
          recordDate: '2024-12-11',
          includeMovementDate: false,
          initialType: 'Voluntaria',
          initialOtherDetails: '',
          initialTime: '88:88',
          dischargeTarget: 'both',
          hasClinicalCrib: true,
          resolveDefaultTime: () => '09:30',
          onConfirm: vi.fn(),
        })
      );

      expect(result.current.dischargeTime).toBe('09:30');
    });
  });
});

describe('useModalFormFlow', () => {
  interface TestFormState {
    time: string;
    date: string;
  }

  interface TestFormErrors {
    time?: string;
    date?: string;
  }

  describe('useModalFormFlow', () => {
    it('re-initializes form state when modal opens', () => {
      const { result, rerender } = renderHook(
        ({ isOpen, initialTime }) =>
          useModalFormFlow<TestFormState, TestFormErrors, TestFormState>({
            isOpen,
            resolveInitialState: () => ({ time: initialTime, date: '2026-02-15' }),
            createInitialErrors: () => ({}),
            validate: () => ({}),
            buildPayload: state => state,
            onConfirm: vi.fn(),
          }),
        {
          initialProps: { isOpen: false, initialTime: '08:00' },
        }
      );

      act(() => {
        result.current.setFormField('time', '10:00');
      });
      expect(result.current.formState.time).toBe('10:00');

      rerender({ isOpen: true, initialTime: '09:00' });
      expect(result.current.formState.time).toBe('09:00');
    });

    it('clears field errors when updating related form values', () => {
      const onConfirm = vi.fn();

      const { result } = renderHook(() =>
        useModalFormFlow<TestFormState, TestFormErrors, TestFormState>({
          isOpen: true,
          resolveInitialState: () => ({ time: '', date: '2026-02-15' }),
          createInitialErrors: () => ({}),
          validate: state => ({
            time: state.time ? undefined : 'Hora requerida',
          }),
          buildPayload: state => state,
          onConfirm,
        })
      );

      act(() => {
        result.current.submit();
      });
      expect(result.current.errors.time).toBe('Hora requerida');

      act(() => {
        result.current.setFormField('time', '11:00', ['time']);
      });
      expect(result.current.errors.time).toBeUndefined();
    });

    it('submits payload only when validation passes', () => {
      const onConfirm = vi.fn();

      const { result } = renderHook(() =>
        useModalFormFlow<TestFormState, TestFormErrors, string>({
          isOpen: true,
          resolveInitialState: () => ({ time: '', date: '2026-02-15' }),
          createInitialErrors: () => ({}),
          validate: state => ({
            time: state.time ? undefined : 'Hora requerida',
          }),
          buildPayload: state => `${state.date} ${state.time}`,
          onConfirm,
        })
      );

      act(() => {
        result.current.submit();
      });
      expect(onConfirm).not.toHaveBeenCalled();

      act(() => {
        result.current.patchFormState({ time: '12:30' }, ['time']);
      });

      act(() => {
        result.current.submit();
      });

      expect(onConfirm).toHaveBeenCalledWith('2026-02-15 12:30');
    });
  });
});
