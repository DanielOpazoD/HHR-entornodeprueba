// @vitest-environment jsdom
import {
  usePatientMovementCreationExecutor,
  usePatientMovementFeedback,
  usePatientMovementMutationExecutor,
} from '@/features/census/hooks/usePatientMovementExecutors';
import { DataFactory } from '@/tests/factories/DataFactory';
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

describe('usePatientMovementCreationExecutor', () => {
  describe('usePatientMovementCreationExecutor', () => {
    it('routes creation errors through notifyCreationError', () => {
      const saveAndUpdate = vi.fn();
      const notifyCreationError = vi.fn();
      const { result } = renderHook(() =>
        usePatientMovementCreationExecutor({
          saveAndUpdate,
          notifyCreationError,
        })
      );

      result.current({
        kind: 'discharge',
        bedId: 'R1',
        resolution: {
          ok: false,
          error: { code: 'SOURCE_BED_EMPTY', message: 'empty' },
        },
      });

      expect(saveAndUpdate).not.toHaveBeenCalled();
      expect(notifyCreationError).toHaveBeenCalledWith('discharge', 'SOURCE_BED_EMPTY', 'R1');
    });

    it('persists updated record and calls onSuccess on successful resolution', async () => {
      const saveAndUpdate = vi.fn().mockResolvedValue(undefined);
      const notifyCreationError = vi.fn();
      const onSuccess = vi.fn();
      const baseRecord = DataFactory.createMockDailyRecord('2025-01-01');
      const updatedRecord = { ...baseRecord, lastUpdated: '2025-01-01T23:00:00.000Z' };
      const { result } = renderHook(() =>
        usePatientMovementCreationExecutor({
          saveAndUpdate,
          notifyCreationError,
        })
      );

      await result.current({
        kind: 'transfer',
        baseRecord,
        bedId: 'R2',
        resolution: {
          ok: true,
          value: {
            updatedRecord,
            auditEntry: {
              bedId: 'R2',
              patientName: 'Paciente',
              rut: '11-1',
              receivingCenter: 'Hospital',
            },
          },
        },
        onSuccess,
      });

      expect(notifyCreationError).not.toHaveBeenCalled();
      expect(saveAndUpdate).toHaveBeenCalledWith(updatedRecord, baseRecord);
      expect(onSuccess).toHaveBeenCalledTimes(1);
    });

    it('persists successful creation as one atomic patch when patchRecord is available', async () => {
      const saveAndUpdate = vi.fn();
      const patchRecord = vi.fn().mockResolvedValue(undefined);
      const notifyCreationError = vi.fn();
      const onSuccess = vi.fn();
      const updatedRecord = DataFactory.createMockDailyRecord('2025-01-01');
      updatedRecord.transfers = [DataFactory.createMockTransfer({ id: 'transfer-1' })];
      updatedRecord.beds.R2 = DataFactory.createMockPatient('R2', { patientName: '' });
      const { result } = renderHook(() =>
        usePatientMovementCreationExecutor({
          saveAndUpdate,
          patchRecord,
          notifyCreationError,
        })
      );

      await result.current({
        kind: 'transfer',
        bedId: 'R2',
        resolution: {
          ok: true,
          value: {
            updatedRecord,
            auditEntry: {
              bedId: 'R2',
              patientName: 'Paciente',
              rut: '11-1',
              receivingCenter: 'Hospital',
            },
          },
        },
        onSuccess,
      });

      expect(notifyCreationError).not.toHaveBeenCalled();
      expect(saveAndUpdate).not.toHaveBeenCalled();
      expect(patchRecord).toHaveBeenCalledWith({
        transfers: updatedRecord.transfers,
        'beds.R2': updatedRecord.beds.R2,
      });
      expect(onSuccess).toHaveBeenCalledTimes(1);
    });

    it('does not call onSuccess before patchRecord resolves', async () => {
      const saveAndUpdate = vi.fn();
      let resolvePatch: (() => void) | undefined;
      const patchRecord = vi.fn(
        () =>
          new Promise<void>(resolve => {
            resolvePatch = resolve;
          })
      );
      const notifyCreationError = vi.fn();
      const onSuccess = vi.fn();
      const updatedRecord = DataFactory.createMockDailyRecord('2025-01-01');
      updatedRecord.discharges = [DataFactory.createMockDischarge({ id: 'discharge-1' })];
      updatedRecord.beds.R2 = DataFactory.createMockPatient('R2', { patientName: '' });
      const { result } = renderHook(() =>
        usePatientMovementCreationExecutor({
          saveAndUpdate,
          patchRecord,
          notifyCreationError,
        })
      );

      const execution = result.current({
        kind: 'discharge',
        bedId: 'R2',
        resolution: {
          ok: true,
          value: {
            updatedRecord,
            auditEntries: [],
          },
        },
        onSuccess,
      });

      await Promise.resolve();

      expect(onSuccess).not.toHaveBeenCalled();

      resolvePatch?.();
      await execution;

      expect(onSuccess).toHaveBeenCalledTimes(1);
    });

    it('does not call onSuccess when patchRecord rejects', async () => {
      const saveAndUpdate = vi.fn();
      const patchRecord = vi.fn().mockRejectedValue(new Error('blocked'));
      const notifyCreationError = vi.fn();
      const onSuccess = vi.fn();
      const updatedRecord = DataFactory.createMockDailyRecord('2025-01-01');
      updatedRecord.discharges = [DataFactory.createMockDischarge({ id: 'discharge-1' })];
      updatedRecord.beds.R2 = DataFactory.createMockPatient('R2', { patientName: '' });
      const { result } = renderHook(() =>
        usePatientMovementCreationExecutor({
          saveAndUpdate,
          patchRecord,
          notifyCreationError,
        })
      );

      await expect(
        result.current({
          kind: 'discharge',
          bedId: 'R2',
          resolution: {
            ok: true,
            value: {
              updatedRecord,
              auditEntries: [],
            },
          },
          onSuccess,
        })
      ).rejects.toThrow('blocked');

      expect(onSuccess).not.toHaveBeenCalled();
    });

    it('does not call onSuccess before saveAndUpdate resolves when patchRecord is unavailable', async () => {
      let resolveSave: (() => void) | undefined;
      const saveAndUpdate = vi.fn(
        () =>
          new Promise<void>(resolve => {
            resolveSave = resolve;
          })
      );
      const notifyCreationError = vi.fn();
      const onSuccess = vi.fn();
      const updatedRecord = DataFactory.createMockDailyRecord('2025-01-01');
      const { result } = renderHook(() =>
        usePatientMovementCreationExecutor({
          saveAndUpdate,
          notifyCreationError,
        })
      );

      const execution = result.current({
        kind: 'transfer',
        bedId: 'R2',
        resolution: {
          ok: true,
          value: {
            updatedRecord,
            auditEntry: {
              bedId: 'R2',
              patientName: 'Paciente',
              rut: '11-1',
              receivingCenter: 'Hospital',
            },
          },
        },
        onSuccess,
      });

      await Promise.resolve();

      expect(onSuccess).not.toHaveBeenCalled();

      resolveSave?.();
      await execution;

      expect(onSuccess).toHaveBeenCalledTimes(1);
    });
  });
});

describe('usePatientMovementFeedback', () => {
  describe('usePatientMovementFeedback', () => {
    it('routes creation warnings to runtime.warn when available', () => {
      const runtime = { alert: vi.fn(), warn: vi.fn() };
      const { result } = renderHook(() => usePatientMovementFeedback(runtime));

      result.current.notifyCreationError('discharge', 'SOURCE_BED_EMPTY', 'R1');

      expect(runtime.warn).toHaveBeenCalledWith(
        'No se puede registrar el alta: la cama R1 está vacía.'
      );
      expect(runtime.alert).not.toHaveBeenCalled();
    });

    it('falls back to console.warn when runtime.warn is missing', () => {
      const runtime = { alert: vi.fn() };
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { result } = renderHook(() => usePatientMovementFeedback(runtime));

      result.current.notifyCreationError('transfer', 'BED_NOT_FOUND', 'R2');

      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('No se puede registrar el traslado: no se encontró la cama R2.'),
        ''
      );
      consoleSpy.mockRestore();
    });

    it('routes undo errors to runtime.alert', () => {
      const runtime = { alert: vi.fn(), warn: vi.fn() };
      const { result } = renderHook(() => usePatientMovementFeedback(runtime));

      result.current.notifyUndoError('transfer', 'MAIN_BED_OCCUPIED', {
        patientName: 'Paciente X',
        bedName: 'R1',
      });

      expect(runtime.alert).toHaveBeenCalledWith(
        'No se puede deshacer el traslado de Paciente X porque la cama R1 ya está ocupada.'
      );
    });
  });
});

describe('usePatientMovementMutationExecutor', () => {
  describe('usePatientMovementMutationExecutor', () => {
    it('does not persist when there is no current record', () => {
      const saveAndUpdate = vi.fn();
      const recordRef = { current: null };
      const { result } = renderHook(() =>
        usePatientMovementMutationExecutor({
          recordRef,
          saveAndUpdate,
        })
      );

      result.current(record => record);

      expect(saveAndUpdate).not.toHaveBeenCalled();
    });

    it('persists mutated record when current record exists', async () => {
      const saveAndUpdate = vi.fn();
      const record = DataFactory.createMockDailyRecord('2025-01-01');
      const recordRef = { current: record };
      const updatedRecord = {
        ...record,
        discharges: [...record.discharges, DataFactory.createMockDischarge({ id: 'd-1' })],
      };
      const { result } = renderHook(() =>
        usePatientMovementMutationExecutor({
          recordRef,
          saveAndUpdate,
        })
      );

      await result.current(base => {
        expect(base).toBe(record);
        recordRef.current = { ...record, lastUpdated: '2025-01-01T23:00:00.000Z' };
        return updatedRecord;
      });

      expect(saveAndUpdate).toHaveBeenCalledWith(updatedRecord, record);
    });

    it('returns a persistence promise instead of fire-and-forget', async () => {
      const deferred = Promise.withResolvers<void>();
      const saveAndUpdate = vi.fn().mockReturnValue(deferred.promise);
      const record = DataFactory.createMockDailyRecord('2025-01-01');
      const recordRef = { current: record };
      const updatedRecord = {
        ...record,
        transfers: [...record.transfers, DataFactory.createMockTransfer({ id: 't-1' })],
      };
      const { result } = renderHook(() =>
        usePatientMovementMutationExecutor({
          recordRef,
          saveAndUpdate,
        })
      );

      let settled = false;
      const execution = result.current(() => updatedRecord);
      void execution.then(() => {
        settled = true;
      });

      await Promise.resolve();
      expect(settled).toBe(false);

      deferred.resolve();
      await execution;
      expect(settled).toBe(true);
    });

    it('persists movement mutations through an atomic movement patch when patchRecord is available', async () => {
      const saveAndUpdate = vi.fn();
      const patchRecord = vi.fn().mockResolvedValue(undefined);
      const record = DataFactory.createMockDailyRecord('2025-01-01', {
        discharges: [
          DataFactory.createMockDischarge({ id: 'd-1', status: 'Vivo', time: '08:00' }),
          DataFactory.createMockDischarge({ id: 'd-2', status: 'Vivo', time: '09:00' }),
        ],
        transfers: [DataFactory.createMockTransfer({ id: 't-untouched' })],
      });
      const recordRef = { current: record };
      const { result } = renderHook(() =>
        usePatientMovementMutationExecutor({
          recordRef,
          saveAndUpdate,
          patchRecord,
          movementKey: 'discharges',
        })
      );

      await result.current(currentRecord => ({
        ...currentRecord,
        discharges: currentRecord.discharges.map(discharge =>
          discharge.id === 'd-2' ? { ...discharge, time: '10:30' } : discharge
        ),
      }));

      expect(saveAndUpdate).not.toHaveBeenCalled();
      expect(patchRecord).toHaveBeenCalledWith({
        discharges: [
          expect.objectContaining({ id: 'd-1', time: '08:00' }),
          expect.objectContaining({ id: 'd-2', time: '10:30' }),
        ],
      });
      expect(patchRecord.mock.calls[0]?.[0]).not.toHaveProperty('transfers');
      expect(patchRecord.mock.calls[0]?.[0]).not.toHaveProperty('cma');
    });
  });
});
