// @vitest-environment jsdom
import {
  createInitialActionState,
  createInitialDischargeState,
  createInitialTransferState,
} from '@/domain/censusActionContracts';
import { useCensusActionStateStore } from '@/features/census/hooks/useCensusActionStateStore';
import { useCensusEmailRecipientsEditor } from '@/features/census/hooks/useCensusEmailRecipientsEditor';
import { useCensusModalBindings } from '@/features/census/hooks/useCensusModalBindings';
import { useCensusModalsHandlers } from '@/features/census/hooks/useCensusModalsHandlers';
import { useCensusMovementActionsCellModel } from '@/features/census/hooks/useCensusMovementActionsCellModel';
import { useCensusTableModel } from '@/features/census/hooks/useCensusTableModel';
import type { CensusMovementActionDescriptor } from '@/features/census/types/censusMovementActionTypes';
import { DataFactory } from '@/tests/factories/DataFactory';
import { BedType } from '@/types/domain/beds';
import { getTodayISO } from '@/utils/dateCoreUtils';
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

describe('useCensusActionStateStore', () => {
  describe('useCensusActionStateStore', () => {
    it('exposes default action/discharge/transfer state', () => {
      const { result } = renderHook(() => useCensusActionStateStore());

      expect(result.current.actionState).toEqual({
        type: null,
        sourceBedId: null,
        targetBedId: null,
      });
      expect(result.current.dischargeState).toMatchObject({
        bedId: null,
        isOpen: false,
      });
      expect(result.current.transferState).toMatchObject({
        bedId: null,
        isOpen: false,
      });
    });

    it('maps edit handlers to discharge and transfer edit state', () => {
      const { result } = renderHook(() => useCensusActionStateStore());
      const discharge = DataFactory.createMockDischarge({
        id: 'd-1',
        status: 'Vivo',
        dischargeType: 'Voluntaria',
        time: '11:00',
      });
      const transfer = DataFactory.createMockTransfer({
        id: 't-1',
        evacuationMethod: 'Aerocardal',
        receivingCenter: 'Hospital Salvador',
        time: '12:00',
      });

      act(() => {
        result.current.handleEditDischarge(discharge);
        result.current.handleEditTransfer(transfer);
      });

      expect(result.current.dischargeState).toMatchObject({
        recordId: 'd-1',
        isOpen: true,
        status: 'Vivo',
        type: 'Voluntaria',
        time: '11:00',
      });
      expect(result.current.transferState).toMatchObject({
        recordId: 't-1',
        isOpen: true,
        evacuationMethod: 'Aerocardal',
        receivingCenter: 'Hospital Salvador',
        time: '12:00',
      });
    });
  });
});

describe('useCensusEmailRecipientsEditor', () => {
  describe('useCensusEmailRecipientsEditor', () => {
    it('adds a recipient and clears input/error', () => {
      const onRecipientsChange = vi.fn();
      const { result } = renderHook(() =>
        useCensusEmailRecipientsEditor({
          isOpen: true,
          recipients: ['a@mail.com'],
          onRecipientsChange,
        })
      );

      act(() => {
        result.current.setNewRecipient('b@mail.com');
      });

      act(() => {
        result.current.addRecipient();
      });

      expect(onRecipientsChange).toHaveBeenCalledWith(['a@mail.com', 'b@mail.com']);
      expect(result.current.newRecipient).toBe('');
      expect(result.current.error).toBeNull();
    });

    it('shows validation error for duplicate recipient', () => {
      const { result } = renderHook(() =>
        useCensusEmailRecipientsEditor({
          isOpen: true,
          recipients: ['a@mail.com'],
          onRecipientsChange: vi.fn(),
        })
      );

      act(() => {
        result.current.setNewRecipient('A@mail.com');
      });

      act(() => {
        result.current.addRecipient();
      });

      expect(result.current.error).toMatch(/ya está agregado/i);
    });

    it('resets transient state when modal opens', async () => {
      const onRecipientsChange = vi.fn();
      const { result, rerender } = renderHook(
        ({ isOpen }) =>
          useCensusEmailRecipientsEditor({
            isOpen,
            recipients: ['a@mail.com', 'b@mail.com'],
            onRecipientsChange,
          }),
        {
          initialProps: { isOpen: false },
        }
      );

      act(() => {
        result.current.setNewRecipient('temp@mail.com');
        result.current.toggleBulkEditor();
      });

      rerender({ isOpen: true });

      await waitFor(() => {
        expect(result.current.newRecipient).toBe('');
        expect(result.current.showBulkEditor).toBe(false);
        expect(result.current.bulkRecipients).toContain('a@mail.com');
      });
    });

    it('restores bulk editor text from safe recipients when cancelling', () => {
      const { result } = renderHook(() =>
        useCensusEmailRecipientsEditor({
          isOpen: true,
          recipients: ['a@mail.com', 'b@mail.com'],
          onRecipientsChange: vi.fn(),
        })
      );

      act(() => {
        result.current.toggleBulkEditor();
        result.current.setBulkRecipients('manual\nedit');
        result.current.cancelBulkEdit();
      });

      expect(result.current.showBulkEditor).toBe(false);
      expect(result.current.bulkRecipients).toBe('a@mail.com\nb@mail.com');
      expect(result.current.error).toBeNull();
    });
  });
});

describe('useCensusModalBindings', () => {
  describe('useCensusModalBindings', () => {
    it('builds move/discharge/transfer modal bindings from state', () => {
      const { result } = renderHook(() =>
        useCensusModalBindings({
          actionState: {
            type: 'copy',
            sourceBedId: 'R1',
            targetBedId: 'R2',
          },
          dischargeState: {
            ...createInitialDischargeState(),
            isOpen: true,
            status: 'Vivo',
          },
          transferState: {
            ...createInitialTransferState(),
            isOpen: true,
          },
        })
      );

      expect(result.current.moveCopy).toEqual({
        isOpen: true,
        type: 'copy',
        sourceBedId: 'R1',
        targetBedId: 'R2',
      });
      expect(result.current.discharge.isOpen).toBe(true);
      expect(result.current.transfer.isOpen).toBe(true);
    });

    it('keeps reference stable when input references do not change', () => {
      const actionState = createInitialActionState();
      const dischargeState = createInitialDischargeState();
      const transferState = createInitialTransferState();

      const { result, rerender } = renderHook(() =>
        useCensusModalBindings({
          actionState,
          dischargeState,
          transferState,
        })
      );

      const firstValue = result.current;
      rerender();
      expect(result.current).toBe(firstValue);
    });
  });
});

describe('useCensusModalsHandlers', () => {
  describe('useCensusModalsHandlers', () => {
    it('handles move/copy close and target updates', () => {
      const setActionState = vi.fn();
      const setDischargeState = vi.fn();
      const setTransferState = vi.fn();

      const { result } = renderHook(() =>
        useCensusModalsHandlers({
          setActionState,
          setDischargeState,
          setTransferState,
        })
      );

      act(() => {
        result.current.closeMoveCopy();
        result.current.setMoveCopyTarget('R9');
      });

      expect(setActionState).toHaveBeenCalledWith(createInitialActionState());

      const targetUpdater = setActionState.mock.calls[1][0] as (
        previous: ReturnType<typeof createInitialActionState>
      ) => ReturnType<typeof createInitialActionState>;
      expect(
        targetUpdater({
          type: 'move',
          sourceBedId: 'R1',
          targetBedId: null,
        })
      ).toEqual({
        type: 'move',
        sourceBedId: 'R1',
        targetBedId: 'R9',
      });
    });

    it('handles discharge updates and ignores undefined target patches', () => {
      const setActionState = vi.fn();
      const setDischargeState = vi.fn();
      const setTransferState = vi.fn();

      const { result } = renderHook(() =>
        useCensusModalsHandlers({
          setActionState,
          setDischargeState,
          setTransferState,
        })
      );

      act(() => {
        result.current.updateDischargeStatus('Fallecido');
        result.current.updateDischargeClinicalCribStatus('Vivo');
        result.current.updateDischargeTarget(undefined);
        result.current.closeDischarge();
      });

      expect(setDischargeState).toHaveBeenCalledTimes(3);

      const statusUpdater = setDischargeState.mock.calls[0][0] as (
        previous: ReturnType<typeof createInitialDischargeState>
      ) => ReturnType<typeof createInitialDischargeState>;
      expect(statusUpdater(createInitialDischargeState()).status).toBe('Fallecido');

      const cribUpdater = setDischargeState.mock.calls[1][0] as (
        previous: ReturnType<typeof createInitialDischargeState>
      ) => ReturnType<typeof createInitialDischargeState>;
      expect(cribUpdater(createInitialDischargeState()).clinicalCribStatus).toBe('Vivo');

      const closeUpdater = setDischargeState.mock.calls[2][0] as (
        previous: ReturnType<typeof createInitialDischargeState>
      ) => ReturnType<typeof createInitialDischargeState>;
      expect(
        closeUpdater({
          ...createInitialDischargeState(),
          isOpen: true,
        }).isOpen
      ).toBe(false);
    });

    it('handles transfer updates and close', () => {
      const setActionState = vi.fn();
      const setDischargeState = vi.fn();
      const setTransferState = vi.fn();

      const { result } = renderHook(() =>
        useCensusModalsHandlers({
          setActionState,
          setDischargeState,
          setTransferState,
        })
      );

      act(() => {
        result.current.updateTransfer('transferEscort', 'TENS');
        result.current.closeTransfer();
      });

      const updateUpdater = setTransferState.mock.calls[0][0] as (
        previous: ReturnType<typeof createInitialTransferState>
      ) => ReturnType<typeof createInitialTransferState>;
      expect(updateUpdater(createInitialTransferState()).transferEscort).toBe('TENS');

      const closeUpdater = setTransferState.mock.calls[1][0] as (
        previous: ReturnType<typeof createInitialTransferState>
      ) => ReturnType<typeof createInitialTransferState>;
      expect(
        closeUpdater({
          ...createInitialTransferState(),
          isOpen: true,
        }).isOpen
      ).toBe(false);
    });

    it('keeps handlers object reference stable when inputs do not change', () => {
      const setActionState = vi.fn();
      const setDischargeState = vi.fn();
      const setTransferState = vi.fn();

      const { result, rerender } = renderHook(() =>
        useCensusModalsHandlers({
          setActionState,
          setDischargeState,
          setTransferState,
        })
      );

      const firstValue = result.current;
      rerender();
      expect(result.current).toBe(firstValue);
    });
  });
});

describe('useCensusMovementActionsCellModel', () => {
  describe('useCensusMovementActionsCellModel', () => {
    it('preserves typed actions and builds unique keys', () => {
      const actions: CensusMovementActionDescriptor[] = [
        { kind: 'undo', title: 'Undo', onClick: vi.fn() },
        {
          kind: 'viewDocuments',
          title: 'View docs',
          onClick: vi.fn(),
        },
        { kind: 'edit', title: 'Edit', onClick: vi.fn() },
        { kind: 'delete', title: 'Delete', onClick: vi.fn() },
      ];

      const { result } = renderHook(() => useCensusMovementActionsCellModel(actions));

      expect(result.current).toEqual([
        expect.objectContaining({ key: 'undo-0', kind: 'undo', title: 'Undo' }),
        expect.objectContaining({
          key: 'viewDocuments-1',
          kind: 'viewDocuments',
          title: 'View docs',
        }),
        expect.objectContaining({ key: 'edit-2', kind: 'edit', title: 'Edit' }),
        expect.objectContaining({ key: 'delete-3', kind: 'delete', title: 'Delete' }),
      ]);
    });
  });
});

describe('useCensusTableModel', () => {
  describe('useCensusTableModel', () => {
    it('builds rows and bed types', () => {
      const warning = vi.fn();
      const confirm = vi.fn();
      const resetDay = vi.fn();
      const today = getTodayISO();

      const beds = {
        R1: DataFactory.createMockPatient('R1', {
          patientName: 'Paciente',
          clinicalCrib: DataFactory.createMockPatient('R1-cuna', {
            patientName: 'RN',
          }),
        }),
        R2: DataFactory.createMockPatient('R2', {
          patientName: '',
          rut: '',
        }),
        E1: DataFactory.createMockPatient('E1', {
          patientName: '',
          rut: '12345678-9',
        }),
      };

      const { result } = renderHook(() =>
        useCensusTableModel({
          currentDateString: today,
          role: 'admin',
          beds,
          activeExtraBeds: [],
          overrides: {
            R1: BedType.UCI,
          },
          resetDay,
          confirm,
          warning,
        })
      );

      expect(result.current.canDeleteRecord).toBe(true);
      expect(
        result.current.unifiedRows.filter(row => row.kind === 'occupied').map(row => row.id)
      ).toContain('R1-cuna');
      expect(
        result.current.unifiedRows.filter(row => row.kind === 'occupied').map(row => row.id)
      ).toContain('E1');
      expect(
        result.current.unifiedRows.filter(row => row.kind === 'empty').some(row => row.id === 'R2')
      ).toBe(true);
      expect(result.current.bedTypes.R1).toBe(BedType.UCI);
    });

    it('warns and skips confirm flow when deletion is denied', async () => {
      const warning = vi.fn();
      const confirm = vi.fn();
      const resetDay = vi.fn();

      const { result } = renderHook(() =>
        useCensusTableModel({
          currentDateString: '2000-01-01',
          role: 'nurse_hospital',
          beds: {},
          activeExtraBeds: [],
          overrides: {},
          resetDay,
          confirm,
          warning,
        })
      );

      await act(async () => {
        await result.current.handleClearAll();
      });

      expect(warning).toHaveBeenCalledWith(
        'Acceso Denegado',
        expect.stringContaining('Solo el administrador puede eliminar registros de días anteriores')
      );
      expect(confirm).not.toHaveBeenCalled();
      expect(resetDay).not.toHaveBeenCalled();
    });

    it('confirms and resets day when deletion is allowed', async () => {
      const warning = vi.fn();
      const confirm = vi.fn().mockResolvedValue(true);
      const resetDay = vi.fn();

      const { result } = renderHook(() =>
        useCensusTableModel({
          currentDateString: getTodayISO(),
          role: 'admin',
          beds: {},
          activeExtraBeds: [],
          overrides: {},
          resetDay,
          confirm,
          warning,
        })
      );

      await act(async () => {
        await result.current.handleClearAll();
      });

      expect(confirm).toHaveBeenCalledTimes(1);
      expect(resetDay).toHaveBeenCalledTimes(1);
      expect(warning).not.toHaveBeenCalled();
    });

    it('does not reset when user cancels confirmation', async () => {
      const warning = vi.fn();
      const confirm = vi.fn().mockResolvedValue(false);
      const resetDay = vi.fn();

      const { result } = renderHook(() =>
        useCensusTableModel({
          currentDateString: getTodayISO(),
          role: 'admin',
          beds: {},
          activeExtraBeds: [],
          overrides: {},
          resetDay,
          confirm,
          warning,
        })
      );

      await act(async () => {
        await result.current.handleClearAll();
      });

      expect(confirm).toHaveBeenCalledTimes(1);
      expect(resetDay).not.toHaveBeenCalled();
      expect(warning).not.toHaveBeenCalled();
    });

    it('warns with fallback message when confirm dialog fails', async () => {
      const warning = vi.fn();
      const confirm = vi.fn().mockRejectedValue(new Error('dialog failure'));
      const resetDay = vi.fn();

      const { result } = renderHook(() =>
        useCensusTableModel({
          currentDateString: getTodayISO(),
          role: 'admin',
          beds: {},
          activeExtraBeds: [],
          overrides: {},
          resetDay,
          confirm,
          warning,
        })
      );

      await act(async () => {
        await result.current.handleClearAll();
      });

      expect(resetDay).not.toHaveBeenCalled();
      expect(warning).toHaveBeenCalledWith(
        'No se pudo reiniciar',
        expect.stringContaining('No se pudo confirmar el reinicio del registro')
      );
    });
  });
});
