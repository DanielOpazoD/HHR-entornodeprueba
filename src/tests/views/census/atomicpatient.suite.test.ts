import { BEDS } from '@/constants/beds';
import { buildAtomicPatientMovementPatch } from '@/features/census/controllers/atomicPatientMovementPatchController';
import {
  closeBedManagerBlockingDialog,
  closeBedManagerEditingDialog,
  hasBedManagerDialogOpen,
  INITIAL_BED_MANAGER_MODAL_STATE,
  patchBedManagerError,
  patchBedManagerReason,
  resolveBedManagerBedClick,
  resolveBlockedBedsGridItems,
  validateBedManagerReason,
} from '@/features/census/controllers/bedManagerModalController';
import {
  buildDischargeErrorNotification,
  buildMoveOrCopyErrorNotification,
  buildMoveOrCopyUnexpectedNotification,
  buildRowActionBlockedNotification,
  buildRowActionUnexpectedNotification,
  buildTransferErrorNotification,
} from '@/features/census/controllers/censusActionNotificationController';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { describe, expect, it } from 'vitest';

describe('atomicPatientMovementPatchController', () => {
  describe('atomicPatientMovementPatchController', () => {
    it('builds one patch with CMA list and source bed update', () => {
      const currentRecord = DataFactory.createMockDailyRecord('2025-01-01');
      currentRecord.beds.R1 = DataFactory.createMockPatient('R1', {
        patientName: 'Paciente CMA',
        rut: '11-1',
        location: 'Sector A',
      });
      const cma = [DataFactory.createMockCMA({ id: 'cma-1', originalBedId: 'R1' })];
      const updatedRecord = {
        ...currentRecord,
        cma,
        beds: {
          ...currentRecord.beds,
          R1: DataFactory.createMockPatient('R1', {
            patientName: '',
            rut: '',
            location: 'Sector A',
          }),
        },
      };

      const patch = buildAtomicPatientMovementPatch({
        updatedRecord,
        movementKey: 'cma',
        sourceBedIds: ['R1'],
      });

      expect(patch).toEqual({
        cma,
        'beds.R1': updatedRecord.beds.R1,
      });
    });

    it('builds one patch with discharges and only touched source beds', () => {
      const currentRecord = DataFactory.createMockDailyRecord('2025-01-01');
      const discharges = [DataFactory.createMockDischarge({ id: 'discharge-1' })];
      const updatedRecord = {
        ...currentRecord,
        discharges,
        beds: {
          ...currentRecord.beds,
          R1: DataFactory.createMockPatient('R1', { patientName: '' }),
        },
      };

      const patch = buildAtomicPatientMovementPatch({
        updatedRecord,
        movementKey: 'discharges',
        sourceBedIds: ['R1'],
      });

      expect(patch).toEqual({
        discharges,
        'beds.R1': updatedRecord.beds.R1,
      });
      expect(patch).not.toHaveProperty('beds.R2');
    });

    it('builds one patch with transfers and source bed update', () => {
      const currentRecord = DataFactory.createMockDailyRecord('2025-01-01');
      const transfers = [DataFactory.createMockTransfer({ id: 'transfer-1' })];
      const updatedRecord = {
        ...currentRecord,
        transfers,
        beds: {
          ...currentRecord.beds,
          R1: DataFactory.createMockPatient('R1', { patientName: '' }),
        },
      };

      const patch = buildAtomicPatientMovementPatch({
        updatedRecord,
        movementKey: 'transfers',
        sourceBedIds: ['R1'],
      });

      expect(patch).toEqual({
        transfers,
        'beds.R1': updatedRecord.beds.R1,
      });
    });
  });
});

describe('bedManagerGridItemsController', () => {
  describe('bedManagerGridItemsController', () => {
    it('maps regular beds with blocked state and reason', () => {
      const recordBeds: DailyRecord['beds'] = {
        ...DataFactory.createMockDailyRecord('2026-01-01').beds,
        R1: DataFactory.createMockPatient('R1', {
          isBlocked: true,
          blockedReason: 'Aislamiento',
        }),
        R2: DataFactory.createMockPatient('R2', {
          isBlocked: false,
        }),
      };
      const items = resolveBlockedBedsGridItems(BEDS, recordBeds);

      const r1 = items.find(item => item.id === 'R1');
      const r2 = items.find(item => item.id === 'R2');
      const box1 = items.find(item => item.id === 'BOX1');

      expect(r1).toEqual({
        id: 'R1',
        name: 'R1',
        isBlocked: true,
        isOccupied: true,
        blockedReason: 'Aislamiento',
      });
      expect(r2).toMatchObject({
        id: 'R2',
        isBlocked: false,
        isOccupied: true,
      });
      expect(items.find(item => item.id === 'R3')?.isOccupied).toBe(false);
      expect(box1).toBeUndefined();
    });
  });
});

describe('bedManagerModalController', () => {
  describe('bedManagerModalController', () => {
    it('opens edit mode when clicking a blocked bed', () => {
      const nextState = resolveBedManagerBedClick(INITIAL_BED_MANAGER_MODAL_STATE, {
        bedId: 'R1',
        isBlocked: true,
        blockedReason: 'Mantención',
      });

      expect(nextState).toEqual({
        blockingBedId: null,
        editingBedId: 'R1',
        reason: 'Mantención',
        error: null,
      });
    });

    it('opens block mode when clicking an available bed', () => {
      const nextState = resolveBedManagerBedClick(
        {
          blockingBedId: null,
          editingBedId: 'R1',
          reason: 'Previo',
          error: 'error',
        },
        {
          bedId: 'R2',
          isBlocked: false,
        }
      );

      expect(nextState).toEqual({
        blockingBedId: 'R2',
        editingBedId: null,
        reason: '',
        error: null,
      });
    });

    it('validates reason and returns explicit error for invalid input', () => {
      const invalid = validateBedManagerReason('');
      expect(invalid.ok).toBe(false);
      if (!invalid.ok) {
        expect(invalid.error.code).toBe('INVALID_REASON');
      }

      const valid = validateBedManagerReason('Aislamiento');
      expect(valid).toEqual({ ok: true, value: 'Aislamiento' });
    });

    it('patches reason/error and closes dialogs consistently', () => {
      const withReason = patchBedManagerReason(INITIAL_BED_MANAGER_MODAL_STATE, 'Motivo');
      expect(withReason.reason).toBe('Motivo');
      expect(withReason.error).toBeNull();

      const withError = patchBedManagerError(withReason, 'Error');
      expect(withError.error).toBe('Error');

      const blockOpen = { ...withError, blockingBedId: 'R3' };
      expect(hasBedManagerDialogOpen(blockOpen)).toBe(true);
      expect(closeBedManagerBlockingDialog(blockOpen)).toEqual({
        blockingBedId: null,
        editingBedId: null,
        reason: '',
        error: null,
      });

      const editOpen = { ...withError, editingBedId: 'R4' };
      expect(hasBedManagerDialogOpen(editOpen)).toBe(true);
      expect(closeBedManagerEditingDialog(editOpen)).toEqual({
        blockingBedId: null,
        editingBedId: null,
        reason: '',
        error: null,
      });
    });
  });
});

describe('censusActionNotificationController', () => {
  describe('censusActionNotificationController', () => {
    it('builds row-action blocked notification', () => {
      expect(buildRowActionBlockedNotification('No permitido')).toEqual({
        title: 'Acción bloqueada',
        message: 'No permitido',
      });
      expect(buildRowActionUnexpectedNotification()).toEqual({
        title: 'No se pudo ejecutar la acción',
        message: 'Ocurrió un error inesperado al procesar la acción del paciente.',
      });
    });

    it('builds move/copy notifications with contextual title', () => {
      expect(buildMoveOrCopyErrorNotification('COPY_TO_DATE_FAILED', 'error')).toEqual({
        title: 'No se pudo copiar',
        message: 'error',
      });
      expect(buildMoveOrCopyErrorNotification('RECORD_NOT_AVAILABLE', 'error')).toEqual({
        title: 'No se pudo mover/copiar',
        message: 'error',
      });
    });

    it('builds fallback unexpected move/copy notification', () => {
      expect(buildMoveOrCopyUnexpectedNotification()).toEqual({
        title: 'No se pudo mover/copiar',
        message: 'Ocurrió un error inesperado al ejecutar la acción.',
      });
    });

    it('builds discharge and transfer notifications with contextual titles', () => {
      expect(buildDischargeErrorNotification('INVALID_TIME_FORMAT', 'error').title).toBe(
        'Datos de alta incompletos'
      );
      expect(buildTransferErrorNotification('ACTIONS_LOCKED', 'error').title).toBe(
        'Traslado bloqueado'
      );
    });
  });
});
