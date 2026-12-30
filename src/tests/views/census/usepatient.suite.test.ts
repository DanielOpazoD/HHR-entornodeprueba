// @vitest-environment jsdom
import {
  DEFAULT_RECEIVING_CENTER,
  EVACUATION_METHOD_AEROCARDAL,
  EVACUATION_METHOD_COMMERCIAL,
} from '@/constants/clinicalMovementConstants';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { useTransferModalForm } from '@/features/census/components/movements/useTransferModalForm';
import { usePatientRowCommandHandlers } from '@/features/census/components/patient-row/usePatientRowInputHandlers';
import { usePatientRowUiState } from '@/features/census/components/patient-row/usePatientRowUiState';
import { MOVEMENT_DATE_INVALID_ERROR } from '@/features/census/controllers/clinicalShiftCalendarController';
import { usePatientMovementUndoExecutor } from '@/features/census/hooks/usePatientMovementExecutors';
import { useSingleFlightAsyncCommand } from '@/features/census/hooks/useSingleFlightAsyncCommand';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DeviceInstance } from '@/types/domain/devices';
import type { PatientData } from '@/types/domain/patient';
import { act, renderHook } from '@testing-library/react';
import type { ChangeEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';

describe('usePatientMovementUndoExecutor', () => {
  describe('usePatientMovementUndoExecutor', () => {
    it('applies undo and persists updated record on success', async () => {
      const record = DataFactory.createMockDailyRecord('2025-01-01');
      const saveAndUpdate = vi.fn();
      const notifyUndoError = vi.fn();
      const updatedRecord = DataFactory.createMockDailyRecord('2025-01-02');
      const applyUndoRecord = vi.fn(() => updatedRecord);

      const { result } = renderHook(() =>
        usePatientMovementUndoExecutor({
          createEmptyPatient,
          saveAndUpdate,
          notifyUndoError,
        })
      );

      await result.current({
        kind: 'discharge',
        movement: {
          id: 'd-1',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente X',
          originalData: DataFactory.createMockPatient('R1', { patientName: 'Restaurado' }),
        },
        record,
        applyUndoRecord,
      });

      expect(notifyUndoError).not.toHaveBeenCalled();
      expect(applyUndoRecord).toHaveBeenCalledTimes(1);
      expect(saveAndUpdate).toHaveBeenCalledWith(updatedRecord, record);
    });

    it('fires undo success only after persistence accepts the change', async () => {
      const record = DataFactory.createMockDailyRecord('2025-01-01');
      const deferred = Promise.withResolvers<void>();
      const saveAndUpdate = vi.fn().mockReturnValue(deferred.promise);
      const notifyUndoError = vi.fn();
      const onSuccess = vi.fn();
      const updatedRecord = DataFactory.createMockDailyRecord('2025-01-02');
      const applyUndoRecord = vi.fn(() => updatedRecord);

      const { result } = renderHook(() =>
        usePatientMovementUndoExecutor({
          createEmptyPatient,
          saveAndUpdate,
          notifyUndoError,
        })
      );

      const execution = result.current({
        kind: 'discharge',
        movement: {
          id: 'd-1',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente X',
          originalData: DataFactory.createMockPatient('R1', { patientName: 'Restaurado' }),
        },
        record,
        applyUndoRecord,
        onSuccess,
      });

      await Promise.resolve();
      expect(onSuccess).not.toHaveBeenCalled();

      deferred.resolve();
      await execution;
      expect(onSuccess).toHaveBeenCalledWith({
        movement: expect.objectContaining({ id: 'd-1' }),
        updatedBed: expect.objectContaining({ patientName: 'Restaurado' }),
      });
    });

    it('fires undo success and audit callback only after atomic patch persistence accepts the change', async () => {
      const record = DataFactory.createMockDailyRecord('2025-01-01', {
        discharges: [DataFactory.createMockDischarge({ id: 'd-1', bedId: 'R1' })],
      });
      record.beds.R1 = DataFactory.createMockPatient('R1', { patientName: '' });
      const deferred = Promise.withResolvers<void>();
      const patchRecord = vi.fn().mockReturnValue(deferred.promise);
      const saveAndUpdate = vi.fn();
      const notifyUndoError = vi.fn();
      const onSuccess = vi.fn();
      const restoredPatient = DataFactory.createMockPatient('R1', { patientName: 'Restaurado' });
      const applyUndoRecord = vi.fn(
        ({
          record: currentRecord,
          bedId,
          updatedBed,
        }: {
          record: DailyRecord;
          bedId: string;
          updatedBed: PatientData;
        }) => ({
          ...currentRecord,
          beds: {
            ...currentRecord.beds,
            [bedId]: updatedBed,
          },
          discharges: currentRecord.discharges.map(discharge =>
            discharge.id === 'd-1'
              ? { ...discharge, deletedAt: '2025-01-01T12:00:00.000Z' }
              : discharge
          ),
        })
      );

      const { result } = renderHook(() =>
        usePatientMovementUndoExecutor({
          createEmptyPatient,
          saveAndUpdate,
          patchRecord,
          movementKey: 'discharges',
          notifyUndoError,
        })
      );

      const execution = result.current({
        kind: 'discharge',
        movement: {
          id: 'd-1',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente X',
          originalData: restoredPatient,
        },
        record,
        applyUndoRecord,
        onSuccess,
      });

      await Promise.resolve();

      expect(saveAndUpdate).not.toHaveBeenCalled();
      expect(patchRecord).toHaveBeenCalledWith({
        discharges: [expect.objectContaining({ id: 'd-1', deletedAt: '2025-01-01T12:00:00.000Z' })],
        'beds.R1': expect.objectContaining({ patientName: 'Restaurado' }),
      });
      expect(onSuccess).not.toHaveBeenCalled();

      deferred.resolve();
      await execution;

      expect(onSuccess).toHaveBeenCalledWith({
        movement: expect.objectContaining({ id: 'd-1' }),
        updatedBed: expect.objectContaining({ patientName: 'Restaurado' }),
      });
    });

    it('notifies undo error when restore validation fails', () => {
      const record = DataFactory.createMockDailyRecord('2025-01-01');
      record.beds.R1 = DataFactory.createMockPatient('R1', { patientName: 'Ocupante' });
      const saveAndUpdate = vi.fn();
      const notifyUndoError = vi.fn();
      const applyUndoRecord = vi.fn();

      const { result } = renderHook(() =>
        usePatientMovementUndoExecutor({
          createEmptyPatient,
          saveAndUpdate,
          notifyUndoError,
        })
      );

      result.current({
        kind: 'transfer',
        movement: {
          id: 't-1',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente X',
          originalData: DataFactory.createMockPatient('R1', { patientName: 'Restaurado' }),
        },
        record,
        applyUndoRecord,
      });

      expect(saveAndUpdate).not.toHaveBeenCalled();
      expect(applyUndoRecord).not.toHaveBeenCalled();
      expect(notifyUndoError).toHaveBeenCalledWith('transfer', 'MAIN_BED_OCCUPIED', {
        patientName: 'Paciente X',
        bedName: 'R1',
      });
    });

    it('does nothing when movement has no originalData', () => {
      const record = DataFactory.createMockDailyRecord('2025-01-01');
      const saveAndUpdate = vi.fn();
      const notifyUndoError = vi.fn();
      const applyUndoRecord = vi.fn();

      const { result } = renderHook(() =>
        usePatientMovementUndoExecutor({
          createEmptyPatient,
          saveAndUpdate,
          notifyUndoError,
        })
      );

      result.current({
        kind: 'discharge',
        movement: {
          id: 'd-1',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente X',
        },
        record,
        applyUndoRecord,
      });

      expect(saveAndUpdate).not.toHaveBeenCalled();
      expect(notifyUndoError).not.toHaveBeenCalled();
    });
  });
});

describe('usePatientRowCommandHandlers', () => {
  describe('usePatientRowCommandHandlers', () => {
    it('turns each row event into the field update the row saves', () => {
      const updateField = vi.fn();
      const updateMultiple = vi.fn();

      const { result } = renderHook(() =>
        usePatientRowCommandHandlers({ updateField, updateMultiple })
      );

      act(() => {
        result.current.handleTextChange('patientName')({
          target: { value: 'Paciente X' },
        } as ChangeEvent<HTMLInputElement>);
        result.current.handleCheckboxChange('isUPC')({
          target: { checked: true },
        } as ChangeEvent<HTMLInputElement>);
        result.current.handleDevicesChange(['VMI']);
        result.current.handleDeviceDetailsChange({
          VMI: { installationDate: '2026-02-16', note: 'Detalle' },
        });
        const history: DeviceInstance[] = [
          {
            id: 'h1',
            type: 'VMI',
            installationDate: '2026-02-16',
            status: 'Active',
            createdAt: 1,
            updatedAt: 1,
          },
        ];
        result.current.handleDeviceHistoryChange(history);
        result.current.handleDemographicsSave({ age: '40' });
      });

      expect(updateField).toHaveBeenCalledWith('patientName', 'Paciente X');
      expect(updateField).toHaveBeenCalledWith('isUPC', true);
      expect(updateField).toHaveBeenCalledWith('devices', ['VMI']);
      expect(updateField).toHaveBeenCalledWith('deviceDetails', {
        VMI: { installationDate: '2026-02-16', note: 'Detalle' },
      });
      expect(updateField).toHaveBeenCalledWith(
        'deviceInstanceHistory',
        expect.arrayContaining([expect.objectContaining({ id: 'h1' })])
      );
      expect(updateField).toHaveBeenCalledTimes(5);
      expect(updateMultiple).toHaveBeenCalledWith({ age: '40' });
    });
  });
});

describe('usePatientRowUiState', () => {
  describe('usePatientRowUiState', () => {
    it('keeps a single active row modal at a time and closes it cleanly', () => {
      const { result } = renderHook(() => usePatientRowUiState());

      expect(result.current.showDemographics).toBe(false);
      expect(result.current.showExamRequest).toBe(false);
      expect(result.current.showHistory).toBe(false);

      act(() => {
        result.current.openDemographics();
      });

      expect(result.current.showDemographics).toBe(true);
      expect(result.current.showExamRequest).toBe(false);
      expect(result.current.showHistory).toBe(false);

      act(() => {
        result.current.openExamRequest();
      });

      expect(result.current.showDemographics).toBe(false);
      expect(result.current.showExamRequest).toBe(true);
      expect(result.current.showHistory).toBe(false);

      act(() => {
        result.current.openHistory();
      });

      expect(result.current.showDemographics).toBe(false);
      expect(result.current.showExamRequest).toBe(false);
      expect(result.current.showHistory).toBe(true);

      act(() => {
        result.current.closeDemographics();
        result.current.closeExamRequest();
        result.current.closeHistory();
      });

      expect(result.current.showDemographics).toBe(false);
      expect(result.current.showExamRequest).toBe(false);
      expect(result.current.showHistory).toBe(false);
    });

    it('preserves object and callback references across rerenders when modal state is unchanged', () => {
      const { result, rerender } = renderHook(() => usePatientRowUiState());
      const initial = result.current;

      rerender();

      expect(result.current).toBe(initial);
      expect(result.current.openDemographics).toBe(initial.openDemographics);
    });
  });
});

describe('useSingleFlightAsyncCommand', () => {
  type Deferred<T> = {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason?: unknown) => void;
  };

  const createDeferred = <T>(): Deferred<T> => {
    let resolve: ((value: T) => void) | null = null;
    let reject: ((reason?: unknown) => void) | null = null;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    if (!resolve) {
      throw new Error('Deferred resolver was not initialized');
    }

    if (!reject) {
      throw new Error('Deferred rejecter was not initialized');
    }

    return { promise, resolve, reject };
  };

  describe('useSingleFlightAsyncCommand', () => {
    it('prevents concurrent execution while a task is running', async () => {
      const { result } = renderHook(() => useSingleFlightAsyncCommand());
      const deferred = createDeferred<void>();
      const task = vi.fn(async () => deferred.promise);

      let firstStart = false;
      let secondStart = false;

      act(() => {
        firstStart = result.current.runSingleFlight(task);
        secondStart = result.current.runSingleFlight(task);
      });

      expect(firstStart).toBe(true);
      expect(secondStart).toBe(false);
      expect(task).toHaveBeenCalledTimes(1);

      await act(async () => {
        deferred.resolve(undefined);
        await Promise.resolve();
      });

      act(() => {
        result.current.runSingleFlight(task);
      });

      expect(task).toHaveBeenCalledTimes(2);
    });

    it('marks hook as unmounted on cleanup', () => {
      const { result, unmount } = renderHook(() => useSingleFlightAsyncCommand());
      const isMounted = result.current.isMounted;

      expect(isMounted()).toBe(true);
      unmount();
      expect(isMounted()).toBe(false);
    });

    it('releases lock when task rejects', async () => {
      const { result } = renderHook(() => useSingleFlightAsyncCommand());
      const deferred = createDeferred<void>();
      const task = vi.fn(async () => deferred.promise);

      act(() => {
        result.current.runSingleFlight(task);
      });

      await act(async () => {
        deferred.reject(new Error('failed'));
        await Promise.resolve();
      });

      act(() => {
        result.current.runSingleFlight(task);
      });

      expect(task).toHaveBeenCalledTimes(2);
    });

    it('releases lock when task throws synchronously', async () => {
      const { result } = renderHook(() => useSingleFlightAsyncCommand());
      const throwingTask = vi.fn(() => {
        throw new Error('sync failure');
      });

      act(() => {
        result.current.runSingleFlight(throwingTask as unknown as () => Promise<void>);
      });

      await act(async () => {
        await Promise.resolve();
      });

      act(() => {
        result.current.runSingleFlight(throwingTask as unknown as () => Promise<void>);
      });

      expect(throwingTask).toHaveBeenCalledTimes(2);
    });
  });
});

describe('useTransferModalForm', () => {
  describe('useTransferModalForm', () => {
    it('applies evacuation side effects and clears dependent fields', () => {
      const onUpdate = vi.fn();

      const { result } = renderHook(() =>
        useTransferModalForm({
          isOpen: true,
          recordDate: '2024-12-11',
          includeMovementDate: false,
          initialTime: '11:00',
          evacuationMethod: EVACUATION_METHOD_AEROCARDAL,
          evacuationMethodOther: 'tmp',
          receivingCenter: DEFAULT_RECEIVING_CENTER,
          receivingCenterOther: '',
          transferEscort: 'TENS',
          onUpdate,
          onConfirm: vi.fn(),
          resolveDefaultTime: () => '09:00',
        })
      );

      act(() => {
        result.current.handleEvacuationChange(EVACUATION_METHOD_COMMERCIAL);
      });

      expect(onUpdate).toHaveBeenCalledWith('evacuationMethod', EVACUATION_METHOD_COMMERCIAL);
      expect(onUpdate).toHaveBeenCalledWith('transferEscort', 'Enfermera');
      expect(onUpdate).toHaveBeenCalledWith('evacuationMethodOther', '');
    });

    it('blocks submit with validation errors and submits when valid', () => {
      const onConfirm = vi.fn();

      const { result, rerender } = renderHook(
        ({ transferEscort }) =>
          useTransferModalForm({
            isOpen: true,
            recordDate: '2024-12-11',
            includeMovementDate: false,
            initialTime: '11:00',
            evacuationMethod: EVACUATION_METHOD_COMMERCIAL,
            evacuationMethodOther: '',
            receivingCenter: DEFAULT_RECEIVING_CENTER,
            receivingCenterOther: '',
            transferEscort,
            diagnosis: 'Neumonía basal derecha',
            onUpdate: vi.fn(),
            onConfirm,
            resolveDefaultTime: () => '09:00',
          }),
        {
          initialProps: { transferEscort: '' },
        }
      );

      act(() => {
        result.current.submit();
      });

      expect(onConfirm).not.toHaveBeenCalled();
      expect(result.current.errors.escort).toBeTruthy();

      rerender({ transferEscort: 'Enfermera' });

      act(() => {
        result.current.submit();
      });

      expect(onConfirm).toHaveBeenCalledWith({
        time: '11:00',
        movementDate: undefined,
        diagnosis: 'Neumonía basal derecha',
      });
    });

    it('allows editing transfer date to another calendar day and blocks invalid dates', () => {
      const onConfirm = vi.fn();

      const { result } = renderHook(() =>
        useTransferModalForm({
          isOpen: true,
          recordDate: '2024-12-11',
          includeMovementDate: true,
          initialTime: '10:00',
          initialMovementDate: '2024-12-10',
          evacuationMethod: EVACUATION_METHOD_COMMERCIAL,
          evacuationMethodOther: '',
          receivingCenter: DEFAULT_RECEIVING_CENTER,
          receivingCenterOther: '',
          transferEscort: 'Enfermera',
          onUpdate: vi.fn(),
          onConfirm,
          resolveDefaultTime: () => '09:00',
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
        result.current.setTransferDate('2024-02-31');
      });
      act(() => {
        result.current.submit();
      });

      expect(onConfirm).not.toHaveBeenCalled();
      expect(result.current.errors.dateTime).toBe(MOVEMENT_DATE_INVALID_ERROR);
    });

    it('falls back to default time when initial transfer time is invalid', () => {
      const { result } = renderHook(() =>
        useTransferModalForm({
          isOpen: true,
          recordDate: '2024-12-11',
          includeMovementDate: false,
          initialTime: '99:99',
          evacuationMethod: EVACUATION_METHOD_COMMERCIAL,
          evacuationMethodOther: '',
          receivingCenter: DEFAULT_RECEIVING_CENTER,
          receivingCenterOther: '',
          transferEscort: 'Enfermera',
          onUpdate: vi.fn(),
          onConfirm: vi.fn(),
          resolveDefaultTime: () => '09:00',
        })
      );

      expect(result.current.transferTime).toBe('09:00');
    });
  });
});
