import {
  DEFAULT_EVACUATION_METHOD,
  DEFAULT_RECEIVING_CENTER,
  DEFAULT_TRANSFER_ESCORT,
  EVACUATION_METHOD_OTHER,
  RECEIVING_CENTER_OTHER,
} from '@/constants/clinicalMovementConstants';
import {
  type ActionState,
  createInitialDischargeState,
  createInitialTransferState,
} from '@/domain/censusActionContracts';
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

  describe('move or copy', () => {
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
  });

  const common = { stabilityRules: unlockedRules, nowTime: '10:30' };
  const dischargeState = { ...createInitialDischargeState(), bedId: 'R1', isOpen: true };
  const transferState = { ...createInitialTransferState(), bedId: 'R2', isOpen: true };

  it('adds the joint discharge with its date and crib status', () => {
    const actions = { addDischarge: vi.fn(), updateDischarge: vi.fn() };
    const data = {
      status: 'Vivo',
      time: '09:30',
      movementDate: '2026-02-15',
      type: 'Domicilio (Habitual)',
      dischargeTarget: 'both',
    } as const;
    const result = executeDischargeController({
      ...common,
      dischargeState: { ...dischargeState, clinicalCribStatus: 'Vivo' },
      data,
      actions,
    });
    expect(result.ok).toBe(true);
    expect(actions.addDischarge).toHaveBeenCalledExactlyOnceWith('R1', {
      ...data,
      cribStatus: 'Vivo',
      typeOther: undefined,
      diagnosis: undefined,
    });
    expect(actions.updateDischarge).not.toHaveBeenCalled();
  });

  it('edits only the discharge, retaining the form time and the diagnosis argument position', () => {
    const actions = { addDischarge: vi.fn(), updateDischarge: vi.fn() };
    const result = executeDischargeController({
      ...common,
      dischargeState: { ...dischargeState, bedId: null, recordId: 'd-1', time: '11:05' },
      data: { status: 'Fallecido', diagnosis: ' Diagnóstico actualizado ' },
      actions,
    });
    expect(result.ok).toBe(true);
    expect(actions.updateDischarge).toHaveBeenCalledExactlyOnceWith(
      'd-1',
      'Fallecido',
      undefined,
      undefined,
      '11:05',
      undefined,
      undefined,
      'Diagnóstico actualizado'
    );
    expect(actions.addDischarge).not.toHaveBeenCalled();
  });

  it('adds a transfer using the selected destination, escort and date', () => {
    const actions = { addTransfer: vi.fn(), updateTransfer: vi.fn() };
    const destination = {
      evacuationMethod: 'Avión comercial',
      receivingCenter: 'Hospital Salvador',
      transferEscort: 'Médico',
    } as const;
    const data = { time: '16:20', movementDate: '2026-02-15' };
    const result = executeTransferController({
      ...common,
      transferState: { ...transferState, ...destination },
      data,
      actions,
    });
    expect(result.ok).toBe(true);
    expect(actions.addTransfer).toHaveBeenCalledExactlyOnceWith('R2', {
      ...destination,
      ...data,
      receivingCenterOther: '',
      diagnosis: undefined,
    });
    expect(actions.updateTransfer).not.toHaveBeenCalled();
  });

  it.each([
    ['Diagnóstico actualizado', 'Diagnóstico actualizado'],
    ['   ', undefined],
    [undefined, 'Diagnóstico previo'],
  ])('edits a transfer with diagnosis input %s', (diagnosis, expected) => {
    const actions = { addTransfer: vi.fn(), updateTransfer: vi.fn() };
    const result = executeTransferController({
      ...common,
      transferState: {
        ...transferState,
        bedId: null,
        recordId: 't-1',
        diagnosis: 'Diagnóstico previo',
      },
      data: { time: '12:20', diagnosis },
      actions,
    });
    expect(result.ok).toBe(true);
    expect(actions.addTransfer).not.toHaveBeenCalled();
    expect(actions.updateTransfer).toHaveBeenCalledExactlyOnceWith('t-1', {
      evacuationMethod: DEFAULT_EVACUATION_METHOD,
      receivingCenter: DEFAULT_RECEIVING_CENTER,
      receivingCenterOther: '',
      transferEscort: DEFAULT_TRANSFER_ESCORT,
      time: '12:20',
      movementDate: undefined,
      diagnosis: expected,
    });
  });

  it('rejects both new movements while locked', () => {
    const stabilityRules = { ...unlockedRules, canPerformActions: false, lockReason: 'Bloqueado' };
    const actions = {
      addDischarge: vi.fn(),
      updateDischarge: vi.fn(),
      addTransfer: vi.fn(),
      updateTransfer: vi.fn(),
    };
    const locked = { ok: false, error: { code: 'ACTIONS_LOCKED', message: 'Bloqueado' } };
    expect(
      executeDischargeController({ ...common, stabilityRules, actions, dischargeState })
    ).toEqual(locked);
    expect(
      executeTransferController({ ...common, stabilityRules, actions, transferState })
    ).toEqual(locked);
    for (const write of Object.values(actions)) expect(write).not.toHaveBeenCalled();
  });

  it.each([
    [{ time: '2500' }, 'INVALID_TIME_FORMAT', 'time'],
    [{ type: 'Otra', typeOther: '   ' }, 'DISCHARGE_TYPE_OTHER_REQUIRED', 'typeOther'],
  ] as const)('prevents discharge for %s', (data, code, field) => {
    const actions = { addDischarge: vi.fn(), updateDischarge: vi.fn() };
    expect(
      executeDischargeController({
        ...common,
        dischargeState,
        data: { status: 'Vivo', ...data },
        actions,
      })
    ).toMatchObject({ ok: false, error: { code, field } });
    expect(actions.addDischarge).not.toHaveBeenCalled();
    expect(actions.updateDischarge).not.toHaveBeenCalled();
  });

  it.each([
    [
      { receivingCenter: RECEIVING_CENTER_OTHER, receivingCenterOther: '  ' },
      'TRANSFER_RECEIVING_CENTER_OTHER_REQUIRED',
      'receivingCenterOther',
    ],
    [
      { evacuationMethod: EVACUATION_METHOD_OTHER, evacuationMethodOther: '   ' },
      'TRANSFER_EVACUATION_METHOD_OTHER_REQUIRED',
      'evacuationMethodOther',
    ],
  ] as const)('prevents transfer for %s', (patch, code, field) => {
    const actions = { addTransfer: vi.fn(), updateTransfer: vi.fn() };
    expect(
      executeTransferController({
        ...common,
        transferState: { ...transferState, ...patch },
        actions,
      })
    ).toMatchObject({ ok: false, error: { code, field } });
    expect(actions.addTransfer).not.toHaveBeenCalled();
    expect(actions.updateTransfer).not.toHaveBeenCalled();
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
