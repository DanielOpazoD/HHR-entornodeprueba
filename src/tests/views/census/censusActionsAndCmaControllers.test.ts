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
import {
  buildDeleteCmaDialog,
  buildRestoreCmaDialog,
  buildUndoCmaPatch,
  executeDeleteCmaController,
  executeUndoCmaController,
  NO_ORIGINAL_DATA_DIALOG,
} from '@/features/census/controllers/censusCmaController';
import {
  buildDischargeRowActions,
  DISCHARGES_TABLE_HEADERS,
  getDischargeStatusBadgeClassName,
} from '@/features/census/controllers/censusDischargesTableController';
import {
  CMA_TABLE_HEADERS,
  resolveCmaUndoButtonTitle,
} from '@/features/census/controllers/censusMovementTableHeaders';
import {
  normalizeOptionalText,
  validateDischargeExecutionInput,
  validateTransferExecutionInput,
} from '@/features/census/domain/censusActionValidation';
import {
  buildCopyUnlockDescription,
  formatCopyUnlockCountdown,
  resolveCreateDayCopyAvailability,
} from '@/hooks/controllers/createDayCopyAvailabilityController';
import type { StabilityRules } from '@/hooks/useStabilityRules';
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

    it('rejects removed extra beds E1-E5 as movement or copy destinations', async () => {
      const record = DataFactory.createMockDailyRecord('2026-02-13', {
        beds: { R2: DataFactory.createMockPatient('R2', { patientName: 'Persona de prueba' }) },
      });
      const actions = { moveOrCopyPatient: vi.fn(), copyPatientToDate: vi.fn() };
      const move = (type: 'copy' | 'move', targetBedId: string, targetDate?: string) =>
        executeMoveOrCopyController({
          actionState: { type, sourceBedId: 'R2', targetBedId },
          targetDate,
          record,
          actions,
        });
      expect((await move('move', 'E2')).ok).toBe(false);
      expect((await move('copy', 'E2', '2026-02-14')).ok).toBe(false);
      expect(actions.moveOrCopyPatient).not.toHaveBeenCalled();
      expect(actions.copyPatientToDate).not.toHaveBeenCalled();
      expect((await move('move', 'R1')).ok).toBe(true);
      expect(actions.moveOrCopyPatient).toHaveBeenCalledWith('move', 'R2', 'R1');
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

  it('adds the joint discharge with its date and crib status', async () => {
    const actions = { addDischarge: vi.fn(), updateDischarge: vi.fn() };
    const data = {
      status: 'Vivo',
      time: '09:30',
      movementDate: '2026-02-15',
      type: 'Domicilio (Habitual)',
      dischargeTarget: 'both',
    } as const;
    const result = await executeDischargeController({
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

  it('edits only the discharge, retaining the form time and the diagnosis argument position', async () => {
    const actions = { addDischarge: vi.fn(), updateDischarge: vi.fn() };
    const result = await executeDischargeController({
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

  it('adds a transfer using the selected destination, escort and date', async () => {
    const actions = { addTransfer: vi.fn(), updateTransfer: vi.fn() };
    const destination = {
      evacuationMethod: 'Avión comercial',
      receivingCenter: 'Hospital Salvador',
      transferEscort: 'Médico',
    } as const;
    const data = { time: '16:20', movementDate: '2026-02-15' };
    const result = await executeTransferController({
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
    [' Diagnóstico actualizado ', 'Diagnóstico actualizado'],
    ['   ', undefined],
    [undefined, 'Diagnóstico previo'],
  ])('edits a transfer with diagnosis input %s', async (diagnosis, expected) => {
    const actions = { addTransfer: vi.fn(), updateTransfer: vi.fn() };
    const result = await executeTransferController({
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
      evacuationMethodOther: '',
      receivingCenter: DEFAULT_RECEIVING_CENTER,
      receivingCenterOther: '',
      transferEscort: DEFAULT_TRANSFER_ESCORT,
      time: '12:20',
      movementDate: undefined,
      diagnosis: expected,
    });
  });

  it('rejects both new movements while locked', async () => {
    const stabilityRules = { ...unlockedRules, canPerformActions: false, lockReason: 'Bloqueado' };
    const actions = {
      addDischarge: vi.fn(),
      updateDischarge: vi.fn(),
      addTransfer: vi.fn(),
      updateTransfer: vi.fn(),
    };
    const locked = { ok: false, error: { code: 'ACTIONS_LOCKED', message: 'Bloqueado' } };
    expect(
      await executeDischargeController({ ...common, stabilityRules, actions, dischargeState })
    ).toEqual(locked);
    expect(
      await executeTransferController({ ...common, stabilityRules, actions, transferState })
    ).toEqual(locked);
    for (const write of Object.values(actions)) expect(write).not.toHaveBeenCalled();
  });

  it.each([
    [{ time: '2500' }, 'INVALID_TIME_FORMAT', 'time'],
    [{ type: 'Otra', typeOther: '   ' }, 'DISCHARGE_TYPE_OTHER_REQUIRED', 'typeOther'],
  ] as const)('prevents discharge for %s', async (data, code, field) => {
    const actions = { addDischarge: vi.fn(), updateDischarge: vi.fn() };
    expect(
      await executeDischargeController({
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
  ] as const)('prevents transfer for %s', async (patch, code, field) => {
    const actions = { addTransfer: vi.fn(), updateTransfer: vi.fn() };
    expect(
      await executeTransferController({
        ...common,
        transferState: { ...transferState, ...patch },
        actions,
      })
    ).toMatchObject({ ok: false, error: { code, field } });
    expect(actions.addTransfer).not.toHaveBeenCalled();
    expect(actions.updateTransfer).not.toHaveBeenCalled();
  });

  it('returns PERSISTENCE_FAILED when movement persistence resolves false', async () => {
    const actions = {
      addDischarge: vi.fn().mockResolvedValue(false),
      updateDischarge: vi.fn(),
      addTransfer: vi.fn().mockResolvedValue(false),
      updateTransfer: vi.fn(),
    };
    expect(
      await executeDischargeController({
        ...common,
        dischargeState,
        data: { status: 'Vivo', time: '09:30' },
        actions,
      })
    ).toMatchObject({ ok: false, error: { code: 'PERSISTENCE_FAILED' } });
    expect(
      await executeTransferController({
        ...common,
        transferState,
        data: { time: '16:20' },
        actions,
      })
    ).toMatchObject({ ok: false, error: { code: 'PERSISTENCE_FAILED' } });
  });
});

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
});

describe('censusCmaController', () => {
  it('returns informational outcome when original data is missing', async () => {
    const item = DataFactory.createMockCMA({
      originalBedId: undefined,
      originalData: undefined,
    });
    const confirm = vi.fn().mockResolvedValue(true);

    const result = await executeUndoCmaController(item, {
      confirm,
      updatePatientMultiple: vi.fn(),
      deleteCMA: vi.fn(),
    });

    expect(result).toEqual({
      ok: true,
      value: { outcome: 'not_restorable' },
    });
    expect(confirm).toHaveBeenCalledWith(NO_ORIGINAL_DATA_DIALOG);
  });

  it('builds restore dialog with patient and bed data', () => {
    const item = DataFactory.createMockCMA({
      patientName: 'Paciente Uno',
      originalBedId: 'R2',
    });

    expect(buildRestoreCmaDialog(item)).toMatchObject({
      title: 'Deshacer Egreso CMA',
      message: '¿Restaurar a Paciente Uno a la cama R2?',
    });
  });

  it('builds delete dialog with patient identity and danger variant', () => {
    const item = DataFactory.createMockCMA({
      patientName: 'Paciente CMA',
    });

    expect(buildDeleteCmaDialog(item)).toMatchObject({
      title: 'Eliminar registro CMA',
      message: expect.stringContaining('Paciente CMA'),
      confirmText: 'Eliminar',
      cancelText: 'Cancelar',
      variant: 'danger',
    });
  });

  it('returns cancelled outcome when restore is rejected', async () => {
    const item = DataFactory.createMockCMA({
      originalBedId: 'R1',
      originalData: DataFactory.createMockPatient('R1'),
    });

    const updatePatientMultiple = vi.fn();
    const deleteCMA = vi.fn();
    const result = await executeUndoCmaController(item, {
      confirm: vi.fn().mockResolvedValue(false),
      updatePatientMultiple,
      deleteCMA,
    });

    expect(result).toEqual({
      ok: true,
      value: { outcome: 'cancelled' },
    });
    expect(updatePatientMultiple).not.toHaveBeenCalled();
    expect(deleteCMA).not.toHaveBeenCalled();
  });

  it('restores patient and deletes CMA entry when confirmed', async () => {
    const originalData = DataFactory.createMockPatient('R3', { patientName: 'Restaurado' });
    const item = DataFactory.createMockCMA({
      id: 'cma-1',
      originalBedId: 'R3',
      originalData,
    });

    const updatePatientMultiple = vi.fn();
    const deleteCMA = vi.fn();

    const result = await executeUndoCmaController(item, {
      confirm: vi.fn().mockResolvedValue(true),
      updatePatientMultiple,
      deleteCMA,
    });

    expect(result).toEqual({
      ok: true,
      value: { outcome: 'restored' },
    });
    expect(updatePatientMultiple).toHaveBeenCalledWith('R3', originalData);
    expect(deleteCMA).toHaveBeenCalledWith('cma-1');
  });

  it('uses the atomic CMA undo action when available', async () => {
    const item = DataFactory.createMockCMA({
      id: 'cma-atomic',
      originalBedId: 'R3',
      originalData: DataFactory.createMockPatient('R3', { patientName: 'Restaurado' }),
    });
    const undoCMA = vi.fn();
    const updatePatientMultiple = vi.fn();
    const deleteCMA = vi.fn();

    const result = await executeUndoCmaController(item, {
      confirm: vi.fn().mockResolvedValue(true),
      updatePatientMultiple,
      deleteCMA,
      undoCMA,
    });

    expect(result).toEqual({
      ok: true,
      value: { outcome: 'restored' },
    });
    expect(undoCMA).toHaveBeenCalledWith(item);
    expect(updatePatientMultiple).not.toHaveBeenCalled();
    expect(deleteCMA).not.toHaveBeenCalled();
  });

  it('builds an atomic patch to restore a CMA patient and remove restored movement echoes', () => {
    const originalData = DataFactory.createMockPatient('R3', {
      patientName: 'Restaurado',
      rut: '11.111.111-1',
    });
    const item = DataFactory.createMockCMA({
      id: 'cma-atomic',
      originalBedId: 'R3',
      patientName: 'Restaurado',
      rut: '11.111.111-1',
      originalData,
    });
    const record = DataFactory.createMockDailyRecord('2026-03-20', {
      beds: {
        R3: DataFactory.createMockPatient('R3', { patientName: '' }),
      },
      cma: [item],
      discharges: [
        {
          ...DataFactory.createMockDischarge({
            id: 'discharge-echo',
            bedId: 'R3',
            patientName: 'Restaurado',
            rut: '11.111.111-1',
          }),
        },
      ],
      transfers: [],
    });

    expect(buildUndoCmaPatch(record, item)).toEqual({
      'beds.R3': originalData,
      discharges: [
        expect.objectContaining({
          id: 'discharge-echo',
          deletedAt: expect.any(String),
        }),
      ],
      transfers: [],
      cma: [
        expect.objectContaining({
          id: 'cma-atomic',
          deletedAt: expect.any(String),
        }),
      ],
    });
  });

  it('refuses to build a CMA undo patch when the original bed is occupied or blocked', () => {
    const originalData = DataFactory.createMockPatient('R3', {
      patientName: 'Paciente A',
      clinicalEpisodeId: 'ep-a',
    });
    const item = DataFactory.createMockCMA({
      id: 'cma-guard',
      originalBedId: 'R3',
      patientName: 'Paciente A',
      originalData,
    });

    const occupiedRecord = DataFactory.createMockDailyRecord('2026-03-20', {
      beds: {
        R3: DataFactory.createMockPatient('R3', {
          patientName: 'Paciente B',
          clinicalEpisodeId: 'ep-b',
        }),
      },
      cma: [item],
    });
    expect(buildUndoCmaPatch(occupiedRecord, item)).toBeNull();

    const blockedRecord = DataFactory.createMockDailyRecord('2026-03-20', {
      beds: {
        R3: DataFactory.createMockPatient('R3', {
          patientName: '',
          isBlocked: true,
          blockedReason: 'Aislamiento',
        }),
      },
      cma: [item],
    });
    expect(buildUndoCmaPatch(blockedRecord, item)).toBeNull();
  });

  it('returns explicit error when confirm dialog rejects', async () => {
    const item = DataFactory.createMockCMA({
      originalBedId: 'R1',
      originalData: DataFactory.createMockPatient('R1'),
    });

    const result = await executeUndoCmaController(item, {
      confirm: vi.fn().mockRejectedValue(new Error('dialog failed')),
      updatePatientMultiple: vi.fn(),
      deleteCMA: vi.fn(),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('CONFIRMATION_FAILED');
    }
  });

  it('does not delete CMA entry when delete confirmation is rejected', async () => {
    const item = DataFactory.createMockCMA({ id: 'cma-delete-1' });
    const deleteCMA = vi.fn();

    const result = await executeDeleteCmaController(item, {
      confirm: vi.fn().mockResolvedValue(false),
      deleteCMA,
    });

    expect(result).toEqual({
      ok: true,
      value: { outcome: 'cancelled' },
    });
    expect(deleteCMA).not.toHaveBeenCalled();
  });

  it('deletes CMA entry only when delete confirmation is accepted', async () => {
    const item = DataFactory.createMockCMA({ id: 'cma-delete-2' });
    const confirm = vi.fn().mockResolvedValue(true);
    const deleteCMA = vi.fn();

    const result = await executeDeleteCmaController(item, {
      confirm,
      deleteCMA,
    });

    expect(result).toEqual({
      ok: true,
      value: { outcome: 'deleted' },
    });
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Eliminar registro CMA',
        confirmText: 'Eliminar',
        variant: 'danger',
      })
    );
    expect(deleteCMA).toHaveBeenCalledWith('cma-delete-2');
  });
});

describe('censusCmaTableController', () => {
  it('defines expected cma table headers', () => {
    expect(CMA_TABLE_HEADERS.map(header => header.label)).toEqual([
      'Cama',
      'Paciente',
      'Diagnóstico',
      'Fecha',
      'Acciones',
    ]);
  });

  it('builds undo title depending on original bed presence', () => {
    expect(resolveCmaUndoButtonTitle({ originalBedId: 'R1' })).toBe(
      'Deshacer: Restaurar paciente a la cama'
    );
    expect(resolveCmaUndoButtonTitle({ originalBedId: undefined })).toBe(
      'Deshacer (sin datos originales)'
    );
  });
});

describe('censusCreateDayAvailabilityController', () => {
  describe('createDayCopyAvailabilityController', () => {
    it('locks copy-from-previous before 08:00 when the selected date is today', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-03-03T07:30:00-05:00'));

      const availability = resolveCreateDayCopyAvailability('2026-03-03', new Date());

      expect(availability.isCopyLocked).toBe(true);
      expect(availability.countdownLabel).toBe('00:30:00');

      vi.useRealTimers();
    });

    it('unlocks copy-from-previous from 08:00 onward on the same day', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-03-03T08:00:00-05:00'));

      const availability = resolveCreateDayCopyAvailability('2026-03-03', new Date());

      expect(availability.isCopyLocked).toBe(false);
      expect(availability.countdownLabel).toBeNull();

      vi.useRealTimers();
    });

    it('does not lock copy-from-previous for dates that are not today', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-03-03T06:00:00-05:00'));

      const availability = resolveCreateDayCopyAvailability('2026-03-02', new Date());

      expect(availability.isCopyLocked).toBe(false);
      expect(availability.countdownLabel).toBeNull();
      expect(availability.isTargetToday).toBe(false);

      vi.useRealTimers();
    });

    it('locks copy-from-previous for tomorrow until 08:00 of the selected day', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-03-03T08:00:00-05:00'));

      const availability = resolveCreateDayCopyAvailability('2026-03-04', new Date());

      expect(availability.isCopyLocked).toBe(true);
      expect(availability.countdownLabel).toBe('24:00:00');
      expect(availability.isTargetToday).toBe(false);

      vi.useRealTimers();
    });

    it('waits for 08:00 in Rapa Nui even when a mainland device already shows a later hour', () => {
      // 08:30 in Santiago is 06:30 at the hospital: the night shift has not handed over yet.
      const availability = resolveCreateDayCopyAvailability(
        '2026-03-03',
        new Date('2026-03-03T08:30:00-03:00')
      );

      expect(availability.isCopyLocked).toBe(true);
      expect(availability.countdownLabel).toBe('01:30:00');
      expect(availability.unlockAt?.toISOString()).toBe('2026-03-03T13:00:00.000Z');
    });

    it('keeps the hospital date as today after mainland midnight', () => {
      // 23:30 at the hospital is already 01:30 of the next day in Santiago.
      const lateEvening = new Date('2026-03-03T23:30:00-05:00');

      expect(resolveCreateDayCopyAvailability('2026-03-03', lateEvening)).toMatchObject({
        isTargetToday: true,
        isCopyLocked: false,
      });
      expect(resolveCreateDayCopyAvailability('2026-03-04', lateEvening)).toMatchObject({
        isTargetToday: false,
        isCopyLocked: true,
        countdownLabel: '08:30:00',
      });
    });

    it.each(['2026-11-21', '2026-12-25'])(
      'waits for night handoff on %s until 09:00 in Rapa Nui',
      date => {
        const beforeClose = new Date(date + 'T08:59:00-05:00');
        expect(resolveCreateDayCopyAvailability(date, beforeClose).countdownLabel).toBe('00:01:00');
        expect(buildCopyUnlockDescription(date, beforeClose)).toContain('09:00');
        const dayShift = new Date(date + 'T09:00:00-05:00');
        expect(resolveCreateDayCopyAvailability(date, dayShift).isCopyLocked).toBe(false);
      }
    );

    it('formats countdown in hh:mm:ss', () => {
      expect(formatCopyUnlockCountdown(3723000)).toBe('01:02:03');
    });
  });
});

describe('censusDischargesTableController', () => {
  it('defines stable table headers for discharges section', () => {
    expect(DISCHARGES_TABLE_HEADERS.map(header => header.label)).toEqual([
      'Cama',
      'Paciente',
      'Diagnóstico',
      'Tipo Alta',
      'Estado',
      'Fecha',
      'Acciones',
    ]);
  });

  it('maps discharge status to badge classes', () => {
    expect(getDischargeStatusBadgeClassName('Fallecido')).toBe('bg-slate-900 text-white');
    expect(getDischargeStatusBadgeClassName('Vivo')).toBe('bg-emerald-50 text-emerald-700');
  });

  it('builds row action descriptors that invoke typed handlers', () => {
    const discharge = DataFactory.createMockDischarge({
      id: 'd-2',
      status: 'Vivo',
      dischargeType: 'Domicilio (Habitual)',
    });
    let undoCalledWith = '';
    let viewedId = '';
    let editedId = '';
    let deleteCalledWith = '';
    let convertedId = '';
    let convertedTransferId = '';

    const actions = buildDischargeRowActions(discharge, {
      undoDischarge: id => {
        undoCalledWith = id;
      },
      editDischarge: entry => {
        editedId = entry.id;
      },
      viewClinicalDocuments: entry => {
        viewedId = entry.id;
      },
      deleteDischarge: id => {
        deleteCalledWith = id;
      },
      convertDischargeToCma: id => {
        convertedId = id;
      },
      convertDischargeToTransfer: id => {
        convertedTransferId = id;
      },
    });
    expect(actions.map(action => action.kind)).toEqual([
      'undo',
      'viewDocuments',
      'edit',
      'convert',
      'convert',
      'delete',
    ]);
    expect(actions.map(action => action.title)).toContain('Convertir a traslado');
    expect(actions.map(action => action.title)).toContain('Convertir a CMA');

    actions[0].onClick();
    actions[1].onClick();
    actions[2].onClick();
    actions[3].onClick();
    actions[4].onClick();
    actions[5].onClick();

    expect(undoCalledWith).toBe('d-2');
    expect(viewedId).toBe('d-2');
    expect(editedId).toBe('d-2');
    expect(deleteCalledWith).toBe('d-2');
    expect(convertedId).toBe('d-2');
    expect(convertedTransferId).toBe('d-2');
  });

  it('does not expose CMA conversion for non-home discharges', () => {
    const actions = buildDischargeRowActions(
      DataFactory.createMockDischarge({ id: 'd-fuga', status: 'Vivo', dischargeType: 'Fuga' }),
      {
        undoDischarge: () => undefined,
        editDischarge: () => undefined,
        viewClinicalDocuments: () => undefined,
        deleteDischarge: () => undefined,
        convertDischargeToCma: () => undefined,
      }
    );

    expect(actions.map(action => action.kind)).toEqual(['undo', 'viewDocuments', 'edit', 'delete']);
  });
});
