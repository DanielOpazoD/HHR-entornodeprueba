import {
  DEFAULT_DISCHARGE_STATUS,
  DEFAULT_EVACUATION_METHOD,
  DEFAULT_RECEIVING_CENTER,
  DEFAULT_TRANSFER_ESCORT,
  EVACUATION_METHOD_OTHER,
  RECEIVING_CENTER_OTHER,
} from '@/constants/clinicalMovementConstants';
import type { ActionState, DischargeState, TransferState } from '@/domain/censusActionContracts';
import {
  executeDischargeController,
  executeMoveOrCopyController,
  executeTransferController,
} from '@/features/census/controllers/censusActionRuntimeController';
import { createCensusDialogRuntime } from '@/features/census/controllers/censusBrowserRuntimeAdapter';
import {
  normalizeOptionalText,
  validateDischargeExecutionInput,
  validateTransferExecutionInput,
} from '@/features/census/validation/censusActionValidation';
import type { StabilityRules } from '@/hooks/useStabilityRules';
import type { BrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import { DataFactory } from '@/tests/factories/DataFactory';
import { describe, expect, it, vi } from 'vitest';

describe('censusActionRuntimeController', () => {
  const unlockedRules: StabilityRules = {
    isDateLocked: false,
    isDayShiftLocked: false,
    isNightShiftLocked: false,
    canEditField: () => true,
    canPerformActions: true,
  };

  describe('censusActionRuntimeController', () => {
    it('executes move command and returns reset state', async () => {
      const record = DataFactory.createMockDailyRecord('2026-02-13', {
        beds: {
          R1: DataFactory.createMockPatient('R1', { patientName: 'Paciente 1' }),
          R2: DataFactory.createMockPatient('R2', { patientName: '' }),
        },
      });
      const actionState: ActionState = { type: 'move', sourceBedId: 'R1', targetBedId: 'R2' };
      const moveOrCopyPatient = vi.fn();
      const copyPatientToDate = vi.fn().mockResolvedValue(undefined);

      const result = await executeMoveOrCopyController({
        actionState,
        record,
        actions: { moveOrCopyPatient, copyPatientToDate },
      });

      expect(result).toEqual({
        ok: true,
        value: {
          nextActionState: {
            type: null,
            sourceBedId: null,
            targetBedId: null,
          },
        },
      });
      expect(moveOrCopyPatient).toHaveBeenCalledWith('move', 'R1', 'R2');
      expect(copyPatientToDate).not.toHaveBeenCalled();
    });

    it('allows moving out of an occupied historical bed and rejects it as a new destination on any day', async () => {
      const record = DataFactory.createMockDailyRecord('2026-02-13', {
        activeExtraBeds: ['E1', 'E2'],
        beds: { E1: DataFactory.createMockPatient('E1', { patientName: 'Persona de prueba' }) },
      });
      const actions = { moveOrCopyPatient: vi.fn(), copyPatientToDate: vi.fn() };
      const move = (type: 'copy' | 'move', targetBedId: string, targetDate?: string) =>
        executeMoveOrCopyController({
          actionState: { type, sourceBedId: 'E1', targetBedId },
          targetDate,
          record,
          actions,
        });
      expect((await move('move', 'E2')).ok).toBe(false);
      expect((await move('copy', 'E2', '2026-02-14')).ok).toBe(false);
      expect(actions.moveOrCopyPatient).not.toHaveBeenCalled();
      expect(actions.copyPatientToDate).not.toHaveBeenCalled();
      expect((await move('move', 'R1')).ok).toBe(true);
      expect(actions.moveOrCopyPatient).toHaveBeenCalledWith('move', 'E1', 'R1');
    });

    it('executes copy-to-date command and returns reset state', async () => {
      const record = DataFactory.createMockDailyRecord('2026-02-13', {
        beds: {
          R1: DataFactory.createMockPatient('R1', { patientName: 'Paciente 1' }),
          R2: DataFactory.createMockPatient('R2', { patientName: '' }),
        },
      });
      const actionState: ActionState = { type: 'copy', sourceBedId: 'R1', targetBedId: 'R2' };
      const moveOrCopyPatient = vi.fn();
      const copyPatientToDate = vi.fn().mockResolvedValue(undefined);

      const result = await executeMoveOrCopyController({
        actionState,
        record,
        targetDate: '2026-02-14',
        actions: { moveOrCopyPatient, copyPatientToDate },
      });

      expect(result.ok).toBe(true);
      expect(copyPatientToDate).toHaveBeenCalledWith('R1', '2026-02-14', 'R2');
      expect(moveOrCopyPatient).not.toHaveBeenCalled();
    });

    it('returns explicit error when copy-to-date persistence fails', async () => {
      const record = DataFactory.createMockDailyRecord('2026-02-13', {
        beds: {
          R1: DataFactory.createMockPatient('R1', { patientName: 'Paciente 1' }),
          R2: DataFactory.createMockPatient('R2', { patientName: '' }),
        },
      });
      const actionState: ActionState = { type: 'copy', sourceBedId: 'R1', targetBedId: 'R2' };

      const result = await executeMoveOrCopyController({
        actionState,
        record,
        targetDate: '2026-02-14',
        actions: {
          moveOrCopyPatient: vi.fn(),
          copyPatientToDate: vi.fn().mockRejectedValue(new Error('persistence error')),
        },
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('COPY_TO_DATE_FAILED');
      }
    });

    it('returns command-resolution errors without executing movement actions', async () => {
      const moveOrCopyPatient = vi.fn();
      const copyPatientToDate = vi.fn();

      const result = await executeMoveOrCopyController({
        actionState: { type: 'copy', sourceBedId: 'R1', targetBedId: 'R2' },
        record: null,
        targetDate: '2026-02-14',
        actions: { moveOrCopyPatient, copyPatientToDate },
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('RECORD_NOT_AVAILABLE');
      }
      expect(moveOrCopyPatient).not.toHaveBeenCalled();
      expect(copyPatientToDate).not.toHaveBeenCalled();
    });

    it('executes discharge add and returns modal close patch', () => {
      const dischargeState: DischargeState = {
        bedId: 'R1',
        isOpen: true,
        status: DEFAULT_DISCHARGE_STATUS,
      };
      const addDischarge = vi.fn();
      const updateDischarge = vi.fn();

      const result = executeDischargeController({
        dischargeState,
        data: { status: 'Vivo', time: '11:20' },
        stabilityRules: unlockedRules,
        nowTime: '10:00',
        actions: { addDischarge, updateDischarge },
      });

      expect(result).toEqual({
        ok: true,
        value: {
          closeModalPatch: {
            isOpen: false,
          },
        },
      });
      expect(addDischarge).toHaveBeenCalledWith('R1', { status: 'Vivo', time: '11:20' });
      expect(updateDischarge).not.toHaveBeenCalled();
    });

    it('propagates discharge validation field when time is invalid', () => {
      const dischargeState: DischargeState = {
        bedId: 'R1',
        isOpen: true,
        status: DEFAULT_DISCHARGE_STATUS,
      };

      const result = executeDischargeController({
        dischargeState,
        data: { status: 'Vivo', time: '2360' },
        stabilityRules: unlockedRules,
        nowTime: '10:00',
        actions: { addDischarge: vi.fn(), updateDischarge: vi.fn() },
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('INVALID_TIME_FORMAT');
        expect(result.error.field).toBe('time');
      }
    });

    it('executes transfer update and returns modal close patch', () => {
      const transferState: TransferState = {
        bedId: null,
        recordId: 'tr-1',
        isOpen: true,
        evacuationMethod: DEFAULT_EVACUATION_METHOD,
        evacuationMethodOther: '',
        receivingCenter: DEFAULT_RECEIVING_CENTER,
        receivingCenterOther: '',
        transferEscort: DEFAULT_TRANSFER_ESCORT,
      };
      const addTransfer = vi.fn();
      const updateTransfer = vi.fn();

      const result = executeTransferController({
        transferState,
        data: { time: '09:45' },
        stabilityRules: unlockedRules,
        nowTime: '10:00',
        actions: { addTransfer, updateTransfer },
      });

      expect(result).toEqual({
        ok: true,
        value: {
          closeModalPatch: {
            isOpen: false,
          },
        },
      });
      expect(updateTransfer).toHaveBeenCalledWith('tr-1', {
        evacuationMethod: DEFAULT_EVACUATION_METHOD,
        receivingCenter: DEFAULT_RECEIVING_CENTER,
        receivingCenterOther: '',
        transferEscort: DEFAULT_TRANSFER_ESCORT,
        time: '09:45',
      });
      expect(addTransfer).not.toHaveBeenCalled();
    });
  });
});

describe('censusActionValidation', () => {
  describe('censusActionValidation', () => {
    it('normalizes optional text values', () => {
      expect(normalizeOptionalText(undefined)).toBeUndefined();
      expect(normalizeOptionalText('   ')).toBeUndefined();
      expect(normalizeOptionalText('  abc  ')).toBe('abc');
    });

    it('validates discharge time and "Otra" details', () => {
      const errors = validateDischargeExecutionInput({
        status: 'Vivo',
        type: 'Otra',
        typeOther: '   ',
        time: '25:00',
      });

      expect(errors.map(error => error.code)).toEqual([
        'INVALID_TIME_FORMAT',
        'DISCHARGE_TYPE_OTHER_REQUIRED',
      ]);
    });

    it('returns no discharge validation errors for valid payload', () => {
      const errors = validateDischargeExecutionInput({
        status: 'Vivo',
        type: 'Domicilio (Habitual)',
        typeOther: undefined,
        time: '10:30',
      });

      expect(errors).toEqual([]);
    });

    it('validates transfer dependent fields and time', () => {
      const errors = validateTransferExecutionInput({
        evacuationMethod: EVACUATION_METHOD_OTHER,
        evacuationMethodOther: '',
        receivingCenter: RECEIVING_CENTER_OTHER,
        receivingCenterOther: '',
        transferEscort: '',
        time: '30:61',
      });

      expect(errors.map(error => error.code)).toEqual([
        'INVALID_TIME_FORMAT',
        'TRANSFER_EVACUATION_METHOD_OTHER_REQUIRED',
        'TRANSFER_RECEIVING_CENTER_OTHER_REQUIRED',
        'TRANSFER_ESCORT_REQUIRED',
      ]);
    });

    it('returns no transfer validation errors for valid payload', () => {
      const errors = validateTransferExecutionInput({
        evacuationMethod: DEFAULT_EVACUATION_METHOD,
        evacuationMethodOther: '',
        receivingCenter: DEFAULT_RECEIVING_CENTER,
        receivingCenterOther: '',
        transferEscort: DEFAULT_TRANSFER_ESCORT,
        time: '09:15',
      });

      expect(errors).toEqual([]);
    });
  });
});

describe('censusBrowserRuntimeAdapter', () => {
  const createMockBrowserRuntime = (): BrowserWindowRuntime => ({
    alert: vi.fn(),
    confirm: vi.fn().mockReturnValue(true),
    open: vi.fn(),
    reload: vi.fn(),
    getLocationOrigin: vi.fn().mockReturnValue(''),
    getLocationPathname: vi.fn().mockReturnValue(''),
    getLocationHref: vi.fn().mockReturnValue(''),
    getViewportWidth: vi.fn().mockReturnValue(0),
    getLocalStorageItem: vi.fn().mockReturnValue('v'),
    setLocalStorageItem: vi.fn(),
    removeLocalStorageItem: vi.fn(),
  });

  describe('censusBrowserRuntimeAdapter', () => {
    it('maps dialog operations to browser runtime', () => {
      const runtime = createMockBrowserRuntime();
      const dialog = createCensusDialogRuntime(runtime);

      dialog.alert('hola');
      const confirmed = dialog.confirm('ok?');
      dialog.open('https://example.com');

      expect(runtime.alert).toHaveBeenCalledWith('hola');
      expect(runtime.confirm).toHaveBeenCalledWith('ok?');
      expect(confirmed).toBe(true);
      expect(runtime.open).toHaveBeenCalledWith('https://example.com', '_blank');
    });
  });
});
