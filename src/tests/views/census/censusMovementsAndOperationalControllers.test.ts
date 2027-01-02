import {
  DEFAULT_DISCHARGE_STATUS,
  DEFAULT_EVACUATION_METHOD,
  DEFAULT_RECEIVING_CENTER,
  DEFAULT_TRANSFER_ESCORT,
} from '@/constants/clinicalMovementConstants';
import type { ActionState, DischargeState, TransferState } from '@/domain/censusActionContracts';
import {
  applyDischargePatch,
  applyTransferPatch,
  closeDischargeModalState,
  closeMoveCopyModalState,
  closeTransferModalState,
  patchDischargeClinicalCribStatus,
  patchDischargeStatus,
  patchDischargeTarget,
  patchMoveCopyTargetBed,
  patchTransferField,
} from '@/features/census/controllers/censusModalStateController';
import {
  DISCHARGE_DELETE_CONFIRM_DIALOG,
  DISCHARGE_UNDO_CONFIRM_DIALOG,
  runConfirmedMovementAction,
  TRANSFER_DELETE_CONFIRM_DIALOG,
  TRANSFER_UNDO_CONFIRM_DIALOG,
} from '@/features/census/controllers/censusMovementActionConfirmController';
import {
  resolveMovementDateTimeDisplayValue,
  resolveMovementDisplayDate,
  resolveMovementDisplayDateLabel,
} from '@/features/census/controllers/censusMovementDatePresentationController';
import {
  buildMovementRowActions,
  resolveMovementSectionState,
} from '@/features/census/controllers/censusMovementTableHeaders';
import { resolveCensusOperationalState } from '@/features/census/controllers/censusOperationalStateController';
import {
  executeResetDayController,
  resolveResetDayPermission,
} from '@/features/census/controllers/censusResetDayController';
import {
  resolveAdmissionsCountForRecord,
  resolveHeaderStaff,
  resolveMovementSummaryState,
} from '@/features/census/controllers/censusStaffHeaderController';
import {
  resolveBulkRecipients,
  resolveLegacyRecipients,
  resolveRecipientEdit,
  resolveRemoveRecipient,
  resolveSafeRecipients,
  resolveSendingRecipients,
  resolveStoredRecipients,
  resolveVisibleRecipients,
} from '@/features/census/email/controllers/censusEmailRecipientsController';
import {
  resolveDetailedStaffingState,
  updateDetailedStaffingStandardSlot,
} from '@/services/staff/dailyRecordDetailedStaffing';
import { normalizeEmail } from '@/shared/contracts/censusEmailRecipients';
import { DataFactory } from '@/tests/factories/DataFactory';
import { isNewAdmissionForClinicalDay } from '@/utils/clinicalDayUtils';
import { describe, expect, it, vi } from 'vitest';

describe('censusEmailRecipientsController', () => {
  it('normalizes and sanitizes recipients safely', () => {
    expect(normalizeEmail('  TEST@MAIL.COM  ')).toBe('test@mail.com');
    expect(resolveSafeRecipients(undefined)).toEqual([]);
    expect(resolveSafeRecipients([' A@MAIL.COM ', '', 'b@mail.com'])).toEqual([
      'a@mail.com',
      'b@mail.com',
    ]);
  });

  it('resolves recipients from stored settings and legacy payloads safely', () => {
    expect(resolveStoredRecipients(['a@test.com'])).toEqual(['a@test.com']);
    expect(resolveStoredRecipients([])).toBeNull();
    expect(resolveStoredRecipients(null)).toBeNull();

    expect(resolveLegacyRecipients('["legacy@test.com"]')).toEqual(['legacy@test.com']);
    expect(resolveLegacyRecipients('{bad json}')).toBeNull();
  });

  it('adds recipient only when valid and unique', () => {
    const success = resolveRecipientEdit({
      recipients: ['a@mail.com'],
      input: '  B@MAIL.COM ',
    });

    expect(success.ok).toBe(true);
    if (success.ok) {
      expect(success.value.recipients).toEqual(['a@mail.com', 'b@mail.com']);
    }

    const duplicate = resolveRecipientEdit({
      recipients: ['a@mail.com'],
      input: 'A@MAIL.COM',
    });

    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) {
      expect(duplicate.error.code).toBe('DUPLICATE_EMAIL');
    }
  });

  it('parses bulk recipients with dedupe and validation', () => {
    const success = resolveBulkRecipients({
      rawInput: 'a@mail.com\nA@mail.com,b@mail.com',
    });

    expect(success.ok).toBe(true);
    if (success.ok) {
      expect(success.value.recipients).toEqual(['a@mail.com', 'b@mail.com']);
    }

    const invalid = resolveBulkRecipients({
      rawInput: 'ok@mail.com,not-an-email',
    });

    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.error.code).toBe('INVALID_EMAIL');
    }
  });

  it('updates and removes recipients with explicit index validation', () => {
    const updated = resolveRecipientEdit({
      recipients: ['a@mail.com', 'b@mail.com'],
      index: 1,
      input: 'c@mail.com',
    });

    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(updated.value.recipients).toEqual(['a@mail.com', 'c@mail.com']);
    }

    const invalidUpdate = resolveRecipientEdit({
      recipients: ['a@mail.com'],
      index: 5,
      input: 'b@mail.com',
    });
    expect(invalidUpdate.ok).toBe(false);

    const removed = resolveRemoveRecipient({
      recipients: ['a@mail.com', 'b@mail.com'],
      index: 0,
    });

    expect(removed.ok).toBe(true);
    if (removed.ok) {
      expect(removed.value.recipients).toEqual(['b@mail.com']);
    }
  });

  it('resolves visible recipients and hidden count', () => {
    const resolution = resolveVisibleRecipients({
      recipients: ['1@mail.com', '2@mail.com', '3@mail.com'],
      showAll: false,
      maxVisible: 2,
    });

    expect(resolution.visibleRecipients).toEqual(['1@mail.com', '2@mail.com']);
    expect(resolution.hiddenCount).toBe(1);
  });

  it('counts unique addresses before enforcing the delivery limit', () => {
    const full = Array.from({ length: 25 }, (_, i) => `test${i}@example.invalid`);
    const extra = 'extra@example.invalid';
    const normal = { shouldUseTestMode: false, testRecipient: '' };
    expect(resolveBulkRecipients({ rawInput: [...full, full[0].toUpperCase()].join(',') })).toEqual(
      { ok: true, value: { recipients: full } }
    );
    expect(resolveSendingRecipients({ ...normal, recipients: [...full, full[0]] })).toEqual({
      ok: true,
      recipients: full,
    });
    expect(resolveRecipientEdit({ recipients: full, input: extra })).toMatchObject({
      ok: false,
      error: { code: 'TOO_MANY_RECIPIENTS' },
    });
    expect(resolveBulkRecipients({ rawInput: [...full, extra].join(',') })).toMatchObject({
      ok: false,
      error: { code: 'TOO_MANY_RECIPIENTS' },
    });
    expect(resolveSendingRecipients({ ...normal, recipients: [...full, extra] })).toMatchObject({
      ok: false,
      error: expect.stringContaining('25'),
    });
    expect(
      resolveSendingRecipients({
        shouldUseTestMode: true,
        testRecipient: extra,
        recipients: [...full, extra],
      })
    ).toEqual({ ok: true, recipients: [extra] });
  });

  it.each(['a;@example.invalid', '<a@example.invalid>', 'a'.repeat(240) + '@example.invalid'])(
    'rejects a malformed address before any partial delivery (%s)',
    input => {
      const recipients = ['valid@example.invalid'];
      expect(resolveRecipientEdit({ recipients, input }).ok).toBe(false);
      expect(resolveRecipientEdit({ recipients, input, index: 0 }).ok).toBe(false);
      expect(resolveBulkRecipients({ rawInput: input }).ok).toBe(false);
      expect(
        resolveSendingRecipients({
          recipients: [...recipients, input],
          shouldUseTestMode: false,
          testRecipient: '',
        }).ok
      ).toBe(false);
      expect(
        resolveSendingRecipients({ recipients, shouldUseTestMode: true, testRecipient: input }).ok
      ).toBe(false);
    }
  );

  it('validates test mode recipient and normalizes main recipients', () => {
    const invalidTestMode = resolveSendingRecipients({
      recipients: ['a@test.com'],
      shouldUseTestMode: true,
      testRecipient: 'bad-email',
    });
    expect(invalidTestMode.ok).toBe(false);

    const normalMode = resolveSendingRecipients({
      recipients: [' A@TEST.COM ', ''],
      shouldUseTestMode: false,
      testRecipient: '',
    });
    expect(normalMode).toEqual({ ok: true, recipients: ['a@test.com'] });
  });
});

describe('censusModalStateController', () => {
  it('resets move/copy modal state and updates target bed', () => {
    const state: ActionState = { type: 'move', sourceBedId: 'R1', targetBedId: null };

    expect(patchMoveCopyTargetBed(state, 'R2')).toEqual({
      type: 'move',
      sourceBedId: 'R1',
      targetBedId: 'R2',
    });

    expect(closeMoveCopyModalState()).toEqual({
      type: null,
      sourceBedId: null,
      targetBedId: null,
    });
  });

  it('patches discharge state fields and closes modal', () => {
    const state: DischargeState = {
      bedId: 'R1',
      isOpen: true,
      status: DEFAULT_DISCHARGE_STATUS,
    };

    const withStatus = patchDischargeStatus(state, 'Fallecido');
    const withCrib = patchDischargeClinicalCribStatus(withStatus, 'Vivo');
    const withTarget = patchDischargeTarget(withCrib, 'mother');
    const withPatch = applyDischargePatch(withTarget, { bedId: 'R2' });
    const closed = closeDischargeModalState(withPatch);

    expect(closed).toEqual({
      bedId: 'R2',
      isOpen: false,
      status: 'Fallecido',
      clinicalCribStatus: 'Vivo',
      dischargeTarget: 'mother',
    });
  });

  it('patches transfer fields and closes modal', () => {
    const state: TransferState = {
      bedId: 'R1',
      isOpen: true,
      evacuationMethod: DEFAULT_EVACUATION_METHOD,
      evacuationMethodOther: '',
      receivingCenter: DEFAULT_RECEIVING_CENTER,
      receivingCenterOther: '',
      transferEscort: DEFAULT_TRANSFER_ESCORT,
    };

    const withEscort = patchTransferField(state, 'transferEscort', 'Matrona');
    const withPatch = applyTransferPatch(withEscort, { bedId: 'R2' });
    const closed = closeTransferModalState(withPatch);

    expect(closed.isOpen).toBe(false);
    expect(closed.bedId).toBe('R2');
    expect(closed.transferEscort).toBe('Matrona');
  });
});

describe('censusMovementActionConfirmController', () => {
  it('executes action when confirm resolves true', async () => {
    const run = vi.fn();
    const confirm = vi.fn().mockResolvedValue(true);

    const result = await runConfirmedMovementAction({
      runtime: { confirm },
      dialog: DISCHARGE_UNDO_CONFIRM_DIALOG,
      run,
    });

    expect(confirm).toHaveBeenCalledWith(DISCHARGE_UNDO_CONFIRM_DIALOG);
    expect(run).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ ok: true, executed: true });
  });

  it('skips action when confirm resolves false', async () => {
    const run = vi.fn();
    const confirm = vi.fn().mockResolvedValue(false);

    const result = await runConfirmedMovementAction({
      runtime: { confirm },
      dialog: TRANSFER_DELETE_CONFIRM_DIALOG,
      run,
    });

    expect(confirm).toHaveBeenCalledWith(TRANSFER_DELETE_CONFIRM_DIALOG);
    expect(run).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, executed: false });
  });

  it('returns explicit error when confirm throws', async () => {
    const run = vi.fn();
    const confirm = vi.fn().mockRejectedValue(new Error('confirm crashed'));

    const result = await runConfirmedMovementAction({
      runtime: { confirm },
      dialog: DISCHARGE_DELETE_CONFIRM_DIALOG,
      run,
    });

    expect(run).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain('confirm crashed');
    }
  });

  it('returns explicit error when confirmed action rejects asynchronously', async () => {
    const run = vi.fn().mockRejectedValue(new Error('action failed'));
    const confirm = vi.fn().mockResolvedValue(true);

    const result = await runConfirmedMovementAction({
      runtime: { confirm },
      dialog: DISCHARGE_DELETE_CONFIRM_DIALOG,
      run,
    });

    expect(confirm).toHaveBeenCalledWith(DISCHARGE_DELETE_CONFIRM_DIALOG);
    expect(run).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain('action failed');
    }
  });

  it('exports expected transfer undo dialog metadata', () => {
    expect(TRANSFER_UNDO_CONFIRM_DIALOG).toEqual({
      title: 'Deshacer traslado',
      message: 'Esta acción restaurará al paciente a su cama. ¿Deseas continuar?',
      confirmText: 'Deshacer',
      cancelText: 'Cancelar',
      variant: 'warning',
    });
  });
});

describe('censusMovementDatePresentationController', () => {
  it('returns record date when movement time is missing', () => {
    expect(resolveMovementDisplayDate('2024-12-11')).toBe('2024-12-11');
    expect(resolveMovementDisplayDateLabel('2024-12-11')).toBe('11-12-2024');
  });

  it('keeps same-day date for daytime movements', () => {
    expect(resolveMovementDisplayDate('2024-12-11', undefined, '12:30')).toBe('2024-12-11');
    expect(resolveMovementDisplayDateLabel('2024-12-11', undefined, '12:30')).toBe('11-12-2024');
  });

  it('moves madrugada movements to next day for display', () => {
    expect(resolveMovementDisplayDate('2024-12-11', undefined, '02:00')).toBe('2024-12-12');
    expect(resolveMovementDisplayDateLabel('2024-12-11', undefined, '02:00')).toBe('12-12-2024');
  });

  it('uses dynamic night end (09:00) when next day is non-business day', () => {
    // 2026-02-14 (sábado) -> next day domingo => nightEnd 09:00
    expect(resolveMovementDisplayDate('2026-02-14', undefined, '08:30')).toBe('2026-02-15');
    expect(resolveMovementDisplayDate('2026-02-14', undefined, '09:00')).toBe('2026-02-14');
  });

  it('returns fallback label for empty record date', () => {
    expect(resolveMovementDisplayDateLabel('', undefined, '10:00')).toBe('-');
  });

  it('prioritizes explicit movement date over inferred date', () => {
    expect(resolveMovementDisplayDate('2024-12-11', '2024-12-11', '02:00')).toBe('2024-12-11');
  });

  it('keeps the record date for an invalid time', () => {
    expect(resolveMovementDisplayDate('2024-12-11', undefined, 'xx:yy')).toBe('2024-12-11');
  });

  it('builds unified display value with fallback time and inferred date', () => {
    expect(resolveMovementDateTimeDisplayValue('2024-12-11', undefined, undefined)).toEqual({
      timeLabel: '--:--',
      dateLabel: '11-12-2024',
    });

    expect(resolveMovementDateTimeDisplayValue('2024-12-11', undefined, '02:00')).toEqual({
      timeLabel: '02:00',
      dateLabel: '12-12-2024',
    });
  });
});

describe('censusMovementRowActionsController', () => {
  it('builds undo/edit/delete actions and routes identifiers correctly', () => {
    const item = { id: 'x-1', label: 'Item X' };
    let undoId = '';
    let editId = '';
    let deleteId = '';

    const actions = buildMovementRowActions(item, {
      onUndo: id => {
        undoId = id;
      },
      onEdit: current => {
        editId = current.id;
      },
      onDelete: id => {
        deleteId = id;
      },
    });

    expect(actions.map(action => action.kind)).toEqual(['undo', 'edit', 'delete']);
    expect(actions.map(action => action.title)).toEqual([
      'Deshacer (Restaurar a Cama)',
      'Editar',
      'Eliminar Registro',
    ]);

    actions[0].onClick();
    actions[1].onClick();
    actions[2].onClick();

    expect(undoId).toBe('x-1');
    expect(editId).toBe('x-1');
    expect(deleteId).toBe('x-1');
  });
});

describe('censusMovementSectionController', () => {
  it('returns non-renderable state when list is null', () => {
    expect(resolveMovementSectionState<string>(null)).toEqual({
      isRenderable: false,
      isEmpty: true,
      items: [],
    });
  });

  it('returns renderable empty state when list is undefined', () => {
    expect(resolveMovementSectionState<string>(undefined)).toEqual({
      isRenderable: true,
      isEmpty: true,
      items: [],
    });
  });

  it('keeps items and marks non-empty when list has data', () => {
    expect(resolveMovementSectionState([{ id: '1' }])).toEqual({
      isRenderable: true,
      isEmpty: false,
      items: [{ id: '1' }],
    });
  });
});

describe('censusOperationalStateController', () => {
  it('treats a present record as local cache while remote runtime is not ready', () => {
    expect(
      resolveCensusOperationalState({
        branch: 'register',
        bootstrapPhase: 'local_only',
        syncStatus: 'idle',
        hasRecord: true,
        isAuthenticated: true,
      })
    ).toMatchObject({
      phase: 'using_local_cache',
      isSettled: false,
      shouldShowBanner: false,
      severity: 'warning',
      message: expect.stringContaining('últimos datos'),
    });
  });

  it('marks a visible record as reconciling with friendly copy while resolution is still pending', () => {
    expect(
      resolveCensusOperationalState({
        branch: 'register',
        bootstrapPhase: 'remote_record_bootstrapping',
        syncStatus: 'idle',
        hasRecord: true,
        isAuthenticated: true,
      })
    ).toMatchObject({
      phase: 'reconciling_remote',
      isSettled: false,
      shouldShowBanner: false,
      severity: 'info',
      label: 'Actualizando censo',
      message: expect.stringContaining('últimos datos'),
    });
  });

  it('keeps operational census messages free of technical sync wording', () => {
    const states = [
      resolveCensusOperationalState({
        branch: 'register',
        bootstrapPhase: 'local_only',
        syncStatus: 'idle',
        hasRecord: true,
        isAuthenticated: true,
      }),
      resolveCensusOperationalState({
        branch: 'register',
        bootstrapPhase: 'remote_record_bootstrapping',
        syncStatus: 'idle',
        hasRecord: true,
        isAuthenticated: true,
      }),
      resolveCensusOperationalState({
        branch: 'empty',
        bootstrapPhase: 'remote_record_bootstrapping',
        syncStatus: 'idle',
        hasRecord: false,
        isAuthenticated: true,
      }),
      resolveCensusOperationalState({
        branch: 'empty',
        bootstrapPhase: 'confirmed_empty',
        syncStatus: 'idle',
        hasRecord: false,
        isAuthenticated: true,
      }),
    ];
    const forbiddenTechnicalWording = /firebase|remot[oa]|stale|cache|concurr/i;

    for (const state of states) {
      expect(`${state.label} ${state.message}`).not.toMatch(forbiddenTechnicalWording);
    }
  });

  it('does not show an operational banner once the remote-backed census is ready', () => {
    expect(
      resolveCensusOperationalState({
        branch: 'register',
        bootstrapPhase: 'record_ready',
        syncStatus: 'idle',
        hasRecord: true,
        isAuthenticated: true,
      })
    ).toMatchObject({
      phase: 'remote_confirmed',
      isSettled: true,
      shouldShowBanner: false,
    });
  });

  it('keeps empty days pending until absence is confirmed', () => {
    expect(
      resolveCensusOperationalState({
        branch: 'empty',
        bootstrapPhase: 'remote_record_bootstrapping',
        syncStatus: 'idle',
        hasRecord: false,
        isAuthenticated: true,
      })
    ).toMatchObject({
      phase: 'sync_pending',
      isSettled: false,
      shouldShowBanner: false,
      severity: 'warning',
    });

    expect(
      resolveCensusOperationalState({
        branch: 'empty',
        bootstrapPhase: 'confirmed_empty',
        syncStatus: 'idle',
        hasRecord: false,
        isAuthenticated: true,
      })
    ).toMatchObject({
      phase: 'confirmed_empty',
      isSettled: true,
      shouldShowBanner: false,
    });
  });

  it('prioritizes sync errors over availability phases', () => {
    expect(
      resolveCensusOperationalState({
        branch: 'register',
        bootstrapPhase: 'record_ready',
        syncStatus: 'error',
        hasRecord: true,
        isAuthenticated: true,
      })
    ).toMatchObject({
      phase: 'error',
      isSettled: false,
      shouldShowBanner: true,
      severity: 'error',
    });
  });
});

describe('censusResetDayController', () => {
  const actions = () => ({
    warning: vi.fn(),
    confirm: vi.fn().mockResolvedValue(true),
    resetDay: vi.fn(),
  });

  it.each([
    ['nurse_hospital', false, 'Solo el administrador puede eliminar registros de días anteriores'],
    ['viewer', true, 'No tienes permisos para reiniciar este registro.'],
    [undefined, true, 'No tienes permisos para reiniciar este registro.'],
    [' admin', false, 'Solo el administrador puede eliminar registros de días anteriores'],
  ] as const)('denies %s (today = %s) before confirmation', async (role, isToday, message) => {
    const runtime = actions();
    const permission = resolveResetDayPermission({ role, isToday });
    expect(permission.canDeleteRecord).toBe(false);
    expect(await executeResetDayController(permission, runtime)).toEqual({
      ok: true,
      value: { outcome: 'denied' },
    });
    expect(runtime.warning).toHaveBeenCalledExactlyOnceWith(
      'Acceso Denegado',
      expect.stringContaining(message)
    );
    expect(runtime.confirm).not.toHaveBeenCalled();
    expect(runtime.resetDay).not.toHaveBeenCalled();
  });

  it.each([
    ['admin', false, true],
    ['admin', true, false],
    ['admin', true, true],
    ['nurse_hospital', true, true],
  ] as const)(
    'requires explicit confirmation for %s (today = %s, confirmed = %s)',
    async (role, isToday, confirmed) => {
      const runtime = actions();
      runtime.confirm.mockResolvedValue(confirmed);
      const permission = resolveResetDayPermission({ role, isToday });
      expect(permission).toEqual({ canDeleteRecord: true, denialMessage: '' });
      expect(await executeResetDayController(permission, runtime)).toEqual({
        ok: true,
        value: { outcome: confirmed ? 'reset' : 'cancelled' },
      });
      expect(runtime.confirm).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          title: 'Reiniciar registro del día',
          confirmText: 'Sí, reiniciar',
          cancelText: 'Cancelar',
          variant: 'danger',
          requireInputConfirm: 'Eliminardia',
        })
      );
      expect(runtime.resetDay).toHaveBeenCalledTimes(confirmed ? 1 : 0);
      expect(runtime.warning).not.toHaveBeenCalled();
    }
  );

  it('does not reset when the confirmation fails', async () => {
    const runtime = actions();
    runtime.confirm.mockRejectedValue(new Error('dialog failed'));
    const permission = resolveResetDayPermission({ role: 'admin', isToday: true });
    expect(await executeResetDayController(permission, runtime)).toMatchObject({
      ok: false,
      error: {
        code: 'CONFIRMATION_FAILED',
        message: expect.stringContaining('No se pudo confirmar'),
      },
    });
    expect(runtime.resetDay).not.toHaveBeenCalled();
  });
});

describe('censusStaffHeaderController', () => {
  it('normalizes nullable staff arrays to safe arrays', () => {
    const empty = resolveHeaderStaff(null);
    expect(empty.staffDetailsState).toBeNull();
    expect(empty.staffIndicatorsState.nurseIndicators.day).toEqual({
      extraCount: 0,
      hasSpecialSchedule: false,
    });
    expect(empty.staffSelectorsState).toEqual({
      nursesDayShift: [],
      nursesNightShift: [],
      tensDayShift: [],
      tensNightShift: [],
    });

    expect(
      resolveHeaderStaff({
        nursesDayShift: ['A'],
        nursesNightShift: undefined,
        tensDayShift: ['T1', 'T2'],
        tensNightShift: null,
      }).staffSelectorsState
    ).toEqual({
      nursesDayShift: ['A'],
      nursesNightShift: [],
      tensDayShift: ['T1', 'T2'],
      tensNightShift: [],
    });
  });

  it('uses canonical detailed staffing when legacy day arrays are stale', () => {
    const input = {
      date: '2026-08-11',
      nursesDayShift: ['', ''],
      nursesNightShift: ['Enfermera Noche 1', 'Enfermera Noche 2'],
      tensDayShift: ['', '', ''],
      tensNightShift: ['TENS Noche 1', 'TENS Noche 2', 'TENS Noche 3'],
    };
    let detail = resolveDetailedStaffingState(input, input.date);
    detail = updateDetailedStaffingStandardSlot(detail, 'day', 'nurse', 0, 'Enfermera Día');
    detail = updateDetailedStaffingStandardSlot(detail, 'day', 'tens', 0, 'TENS Día 1');
    detail = updateDetailedStaffingStandardSlot(detail, 'day', 'tens', 1, 'TENS Día 2');
    detail = updateDetailedStaffingStandardSlot(detail, 'day', 'tens', 2, 'TENS Día 3');

    const header = resolveHeaderStaff({ ...input, staffingDetailsV1: detail });
    expect(header.staffDetailsState).toEqual(detail);
    expect(header.staffSelectorsState).toEqual({
      nursesDayShift: ['Enfermera Día', ''],
      nursesNightShift: ['Enfermera Noche 1', 'Enfermera Noche 2'],
      tensDayShift: ['TENS Día 1', 'TENS Día 2', 'TENS Día 3'],
      tensNightShift: ['TENS Noche 1', 'TENS Noche 2', 'TENS Noche 3'],
    });
  });

  it('normalizes movement data and computes cmaCount', () => {
    const result = resolveMovementSummaryState({
      discharges: [DataFactory.createMockDischarge({ id: 'd1' })],
      transfers: [DataFactory.createMockTransfer({ id: 't1' })],
      cma: [DataFactory.createMockCMA({ id: 'c1' }), DataFactory.createMockCMA({ id: 'c2' })],
    });

    expect(result.discharges).toHaveLength(1);
    expect(result.transfers).toHaveLength(1);
    expect(result.cmaCount).toBe(2);
    expect(resolveMovementSummaryState(undefined)).toEqual({
      discharges: [],
      transfers: [],
      cmaCount: 0,
      admissionsCount: 0,
    });
  });

  it('counts beds and cribs independently using the same cutoff as the row indicator', () => {
    const recordDate = '2026-03-05';
    const entry = (admissionTime: string) => ({
      patientName: 'Caso',
      admissionDate: '2026-03-06',
      admissionTime,
    });
    const beds = {
      R1: { ...entry('12:00'), admissionDate: recordDate, clinicalCrib: entry('07:45') },
      R2: entry('08:15'),
      R3: { ...entry('07:30'), isBlocked: true, clinicalCrib: entry('07:59') },
      R4: {
        ...entry('07:30'),
        patientName: ' ',
        clinicalCrib: { ...entry('07:30'), isBlocked: true },
      },
    };
    const visible = [beds.R1, beds.R1.clinicalCrib, beds.R2, beds.R3.clinicalCrib];
    const count = resolveAdmissionsCountForRecord({ beds, recordDate });
    expect(count).toBe(3);
    expect(count).toBe(
      visible.filter(patient =>
        isNewAdmissionForClinicalDay(recordDate, patient.admissionDate, patient.admissionTime)
      ).length
    );
  });

  it('counts madrugada admissions under the owning night shift even when firstSeenDate was anchored on the next calendar day', () => {
    const beds = {
      R1: DataFactory.createMockPatient('R1', {
        patientName: 'Ingreso madrugada',
        firstSeenDate: '2026-03-06',
        admissionDate: '2026-03-06',
        admissionTime: '02:00',
      }),
    };

    expect(
      resolveAdmissionsCountForRecord({
        beds,
        recordDate: '2026-03-05',
      })
    ).toBe(1);

    expect(
      resolveAdmissionsCountForRecord({
        beds,
        recordDate: '2026-03-06',
      })
    ).toBe(0);
  });
});
