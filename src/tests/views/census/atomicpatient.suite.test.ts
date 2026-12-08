import { BEDS } from '@/constants/beds';
import {
  DEFAULT_DISCHARGE_STATUS,
  DEFAULT_EVACUATION_METHOD,
  DEFAULT_RECEIVING_CENTER,
  DEFAULT_TRANSFER_ESCORT,
  EVACUATION_METHOD_OTHER,
  RECEIVING_CENTER_OTHER,
} from '@/constants/clinicalMovementConstants';
import { ActionState, DischargeState, TransferState } from '@/domain/censusActionContracts';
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
import { resolveDischargeCommand } from '@/features/census/controllers/censusDischargeCommandController';
import { resolveMoveOrCopyCommand } from '@/features/census/controllers/censusMoveOrCopyCommandController';
import { resolveTransferCommand } from '@/features/census/controllers/censusTransferCommandController';
import { StabilityRules } from '@/hooks/useStabilityRules';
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
      const e1 = items.find(item => item.id === 'E1');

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
      expect(e1).toBeUndefined();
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

describe('censusActionExecutionController', () => {
  const unlockedRules: StabilityRules = {
    isDateLocked: false,
    isDayShiftLocked: false,
    isNightShiftLocked: false,
    canEditField: () => true,
    canPerformActions: true,
  };

  describe('censusActionExecutionController', () => {
    it('returns explicit error when move/copy runs without record', () => {
      const actionState: ActionState = { type: 'move', sourceBedId: 'R1', targetBedId: 'R2' };
      const result = resolveMoveOrCopyCommand({ actionState, record: null });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('RECORD_NOT_AVAILABLE');
      }
    });

    it('resolves copy-to-date command when target date is provided', () => {
      const record = DataFactory.createMockDailyRecord('2026-02-12', {
        beds: {
          R1: DataFactory.createMockPatient('R1', { patientName: 'Paciente 1' }),
          R2: DataFactory.createMockPatient('R2', { patientName: '' }),
        },
      });
      const actionState: ActionState = { type: 'copy', sourceBedId: 'R1', targetBedId: 'R2' };

      const result = resolveMoveOrCopyCommand({ actionState, record, targetDate: '2026-02-13' });

      expect(result).toEqual({
        ok: true,
        value: {
          kind: 'copyToDate',
          sourceBedId: 'R1',
          targetBedId: 'R2',
          targetDate: '2026-02-13',
        },
      });
    });

    it('resolves move command when move state is valid', () => {
      const record = DataFactory.createMockDailyRecord('2026-02-12', {
        beds: {
          R1: DataFactory.createMockPatient('R1', { patientName: 'Paciente 1' }),
          R2: DataFactory.createMockPatient('R2', { patientName: '' }),
        },
      });
      const actionState: ActionState = { type: 'move', sourceBedId: 'R1', targetBedId: 'R2' };

      const result = resolveMoveOrCopyCommand({ actionState, record });

      expect(result).toEqual({
        ok: true,
        value: {
          kind: 'moveOrCopy',
          movementType: 'move',
          sourceBedId: 'R1',
          targetBedId: 'R2',
        },
      });
    });

    it('returns locked error when discharge create is blocked by stability rules', () => {
      const dischargeState: DischargeState = {
        bedId: 'R1',
        isOpen: true,
        status: DEFAULT_DISCHARGE_STATUS,
      };

      const result = resolveDischargeCommand({
        dischargeState,
        stabilityRules: { ...unlockedRules, canPerformActions: false, lockReason: 'Bloqueado' },
        nowTime: '10:30',
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('ACTIONS_LOCKED');
        expect(result.error.message).toBe('Bloqueado');
      }
    });

    it('resolves discharge update command in edit mode', () => {
      const dischargeState: DischargeState = {
        bedId: null,
        recordId: 'd-1',
        isOpen: true,
        status: DEFAULT_DISCHARGE_STATUS,
        time: '11:05',
      };

      const result = resolveDischargeCommand({
        dischargeState,
        data: { status: 'Fallecido' },
        stabilityRules: unlockedRules,
        nowTime: '10:30',
      });

      expect(result).toEqual({
        ok: true,
        value: {
          kind: 'updateDischarge',
          id: 'd-1',
          payload: {
            status: 'Fallecido',
            type: undefined,
            typeOther: undefined,
            time: '11:05',
            movementDate: undefined,
          },
        },
      });
    });

    it('resolves transfer add command and propagates state payload', () => {
      const transferState: TransferState = {
        bedId: 'R2',
        isOpen: true,
        evacuationMethod: DEFAULT_EVACUATION_METHOD,
        evacuationMethodOther: '',
        receivingCenter: DEFAULT_RECEIVING_CENTER,
        receivingCenterOther: '',
        transferEscort: DEFAULT_TRANSFER_ESCORT,
      };

      const result = resolveTransferCommand({
        transferState,
        data: { time: '12:20' },
        stabilityRules: unlockedRules,
        nowTime: '10:30',
      });

      expect(result).toEqual({
        ok: true,
        value: {
          kind: 'addTransfer',
          bedId: 'R2',
          payload: {
            evacuationMethod: DEFAULT_EVACUATION_METHOD,
            receivingCenter: DEFAULT_RECEIVING_CENTER,
            receivingCenterOther: '',
            transferEscort: DEFAULT_TRANSFER_ESCORT,
            time: '12:20',
            movementDate: undefined,
            diagnosis: undefined,
          },
        },
      });
    });

    it('resolves transfer update command with the edited discharge diagnosis', () => {
      const transferState: TransferState = {
        bedId: null,
        recordId: 'transfer-1',
        isOpen: true,
        evacuationMethod: DEFAULT_EVACUATION_METHOD,
        evacuationMethodOther: '',
        receivingCenter: DEFAULT_RECEIVING_CENTER,
        receivingCenterOther: '',
        transferEscort: DEFAULT_TRANSFER_ESCORT,
        diagnosis: 'Diagnóstico previo',
      };

      const result = resolveTransferCommand({
        transferState,
        data: { time: '12:20', diagnosis: 'Diagnóstico actualizado' },
        stabilityRules: unlockedRules,
        nowTime: '10:30',
      });

      expect(result).toEqual({
        ok: true,
        value: {
          kind: 'updateTransfer',
          id: 'transfer-1',
          payload: {
            evacuationMethod: DEFAULT_EVACUATION_METHOD,
            receivingCenter: DEFAULT_RECEIVING_CENTER,
            receivingCenterOther: '',
            transferEscort: DEFAULT_TRANSFER_ESCORT,
            time: '12:20',
            movementDate: undefined,
            diagnosis: 'Diagnóstico actualizado',
          },
        },
      });
    });

    it('returns invalid time error when discharge time is malformed', () => {
      const dischargeState: DischargeState = {
        bedId: 'R1',
        isOpen: true,
        status: DEFAULT_DISCHARGE_STATUS,
      };

      const result = resolveDischargeCommand({
        dischargeState,
        data: { status: 'Vivo', time: '2500' },
        stabilityRules: unlockedRules,
        nowTime: '10:30',
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('INVALID_TIME_FORMAT');
        expect(result.error.field).toBe('time');
      }
    });

    it('requires details when discharge type is "Otra"', () => {
      const dischargeState: DischargeState = {
        bedId: 'R1',
        isOpen: true,
        status: DEFAULT_DISCHARGE_STATUS,
      };

      const result = resolveDischargeCommand({
        dischargeState,
        data: { status: 'Vivo', type: 'Otra', typeOther: '   ' },
        stabilityRules: unlockedRules,
        nowTime: '10:30',
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('DISCHARGE_TYPE_OTHER_REQUIRED');
        expect(result.error.field).toBe('typeOther');
      }
    });

    it('requires receiving center details when transfer center is "Otro"', () => {
      const transferState: TransferState = {
        bedId: 'R2',
        isOpen: true,
        evacuationMethod: DEFAULT_EVACUATION_METHOD,
        evacuationMethodOther: '',
        receivingCenter: RECEIVING_CENTER_OTHER,
        receivingCenterOther: '   ',
        transferEscort: DEFAULT_TRANSFER_ESCORT,
      };

      const result = resolveTransferCommand({
        transferState,
        data: { time: '12:20' },
        stabilityRules: unlockedRules,
        nowTime: '10:30',
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('TRANSFER_RECEIVING_CENTER_OTHER_REQUIRED');
        expect(result.error.field).toBe('receivingCenterOther');
      }
    });

    it('requires evacuation method details when transfer method is "Otro"', () => {
      const transferState: TransferState = {
        bedId: 'R2',
        isOpen: true,
        evacuationMethod: EVACUATION_METHOD_OTHER,
        evacuationMethodOther: '   ',
        receivingCenter: DEFAULT_RECEIVING_CENTER,
        receivingCenterOther: '',
        transferEscort: DEFAULT_TRANSFER_ESCORT,
      };

      const result = resolveTransferCommand({
        transferState,
        data: { time: '12:20' },
        stabilityRules: unlockedRules,
        nowTime: '10:30',
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('TRANSFER_EVACUATION_METHOD_OTHER_REQUIRED');
      }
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
