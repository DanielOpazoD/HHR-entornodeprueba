import { buildAtomicPatientMovementPatch } from '@/features/census/controllers/atomicPatientMovementPatchController';
import { validateBedManagerReason } from '@/features/census/controllers/bedManagerModalController';
import {
  buildDischargeErrorNotification,
  buildMoveOrCopyErrorNotification,
  buildMoveOrCopyUnexpectedNotification,
  buildRowActionBlockedNotification,
  buildRowActionUnexpectedNotification,
  buildTransferErrorNotification,
} from '@/features/census/controllers/censusActionNotificationController';
import { DataFactory } from '@/tests/factories/DataFactory';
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

describe('bedManagerModalController', () => {
  it('validates bed block reason and returns explicit error for invalid input', () => {
    const invalid = validateBedManagerReason('');
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.error.code).toBe('INVALID_REASON');
    }

    const valid = validateBedManagerReason('Aislamiento');
    expect(valid).toEqual({ ok: true, value: 'Aislamiento' });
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
