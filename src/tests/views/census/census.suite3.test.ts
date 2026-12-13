import { normalizeEmail } from '@/shared/contracts/censusEmailRecipients';
import { buildTestCensusRows } from './censusBedRows.testSupport';
import { BEDS } from '@/constants/beds';
import {
  DEFAULT_DISCHARGE_STATUS,
  DEFAULT_EVACUATION_METHOD,
  DEFAULT_RECEIVING_CENTER,
  DEFAULT_TRANSFER_ESCORT,
} from '@/constants/clinicalMovementConstants';
import type { ActionState, DischargeState, TransferState } from '@/domain/censusActionContracts';
import { buildCensusLaboratoryCohort } from '@/features/census/controllers/censusLaboratoryController';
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
import { buildMovementRowActions } from '@/features/census/controllers/censusMovementRowActionsController';
import { resolveMovementSectionState } from '@/features/census/controllers/censusMovementTableHeaders';
import {
  resolveAddRecipient,
  resolveBulkRecipients,
  resolveLegacyRecipients,
  resolveRemoveRecipient,
  resolveSafeRecipients,
  resolveSendingRecipients,
  resolveStoredRecipients,
  resolveUpdateRecipient,
  resolveVisibleRecipients,
} from '@/features/census/email/controllers/censusEmailRecipientsController';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { PatientData } from '@/types/domain/patient';
import { describe, expect, it, vi } from 'vitest';

describe('censusEmailRecipientsController', () => {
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
      const success = resolveAddRecipient({
        recipients: ['a@mail.com'],
        input: '  B@MAIL.COM ',
      });

      expect(success.ok).toBe(true);
      if (success.ok) {
        expect(success.value.recipients).toEqual(['a@mail.com', 'b@mail.com']);
      }

      const duplicate = resolveAddRecipient({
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
      const updated = resolveUpdateRecipient({
        recipients: ['a@mail.com', 'b@mail.com'],
        index: 1,
        input: 'c@mail.com',
      });

      expect(updated.ok).toBe(true);
      if (updated.ok) {
        expect(updated.value.recipients).toEqual(['a@mail.com', 'c@mail.com']);
      }

      const invalidUpdate = resolveUpdateRecipient({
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
      expect(
        resolveBulkRecipients({ rawInput: [...full, full[0].toUpperCase()].join(',') })
      ).toEqual({ ok: true, value: { recipients: full } });
      expect(resolveSendingRecipients({ ...normal, recipients: [...full, full[0]] })).toEqual({
        ok: true,
        recipients: full,
      });
      expect(resolveAddRecipient({ recipients: full, input: extra })).toMatchObject({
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
        expect(resolveAddRecipient({ recipients, input }).ok).toBe(false);
        expect(resolveUpdateRecipient({ recipients, input, index: 0 }).ok).toBe(false);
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
});

describe('censusLaboratoryController', () => {
  const patient = (bed: string, overrides = {}) =>
    DataFactory.createMockPatient(bed, {
      patientName: 'PACIENTE SINTÉTICO',
      rut: '12.345.678-5',
      admissionDate: '2026-11-01',
      clinicalEpisodeId: 'synthetic-episode',
      ...overrides,
    });
  const laboratoryCohortFor = (beds: Record<string, PatientData>, censusDate: string) =>
    buildCensusLaboratoryCohort(buildTestCensusRows(beds, BEDS), beds, censusDate);

  describe('census laboratory cohort', () => {
    it('uses the numeric RUN body, deduplicates an episode, and keeps readmissions separate', () => {
      const cohort = laboratoryCohortFor(
        {
          R1: patient('R1'),
          R2: patient('R2'),
          R3: patient('R3', { clinicalEpisodeId: 'new-episode' }),
        },
        '2026-11-07'
      );
      expect(cohort.patients.map(p => [p.rutBody, p.episodeId])).toEqual([
        ['12345678', 'synthetic-episode'],
        ['12345678', 'new-episode'],
      ]);
    });
    it('includes a newborn only with their own RUN and episode, and excludes passports and uncertain admissions', () => {
      const cohort = laboratoryCohortFor(
        {
          R1: patient('R1', {
            clinicalCrib: patient('R1', {
              rut: '1.000.105-6',
              clinicalEpisodeId: 'newborn',
              patientName: 'RN SINTÉTICO',
            }),
          }),
          R2: patient('R2', {
            clinicalCrib: patient('R2', {
              rut: '12.345.678-5',
              clinicalEpisodeId: 'unidentified-newborn',
            }),
          }),
          R3: patient('R3', { documentType: 'Pasaporte' }),
          R4: patient('R4', { admissionDate: '' }),
          H1C1: patient('H1C1', { admissionDate: '2026-02-30' }),
        },
        '2026-11-07'
      );
      expect(cohort.patients.map(p => p.rutBody)).toEqual(['12345678', '1000105']);
      expect(cohort.excluded).toBe(4);
      expect(cohort.patients[1].bedLabel).toContain('Cuna');
    });
  });

  it('includes the child own RUN when only the mother passport shares its digits', () => {
    const cohort = laboratoryCohortFor(
      {
        R1: patient('R1', {
          rut: 'P123456785',
          documentType: 'Pasaporte',
          clinicalCrib: patient('R1', { clinicalEpisodeId: 'child' }),
        }),
      },
      '2026-11-07'
    );
    expect(cohort.patients.map(p => p.episodeId)).toEqual(['child']);
  });
});

describe('censusModalStateController', () => {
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
});

describe('censusMovementActionConfirmController', () => {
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
});

describe('censusMovementDatePresentationController', () => {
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
});

describe('censusMovementRowActionsController', () => {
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
});

describe('censusMovementSectionController', () => {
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
});
