import { resolveCensusOperationalState } from '@/features/census/controllers/censusOperationalStateController';
import {
  executeResetDayController,
  RESET_DAY_CONFIRM_DIALOG,
  resolveResetDayPermission,
} from '@/features/census/controllers/censusResetDayController';
import { resolveRowActionCommand } from '@/features/census/controllers/censusRowActionController';
import {
  resolveAdmissionsCountForRecord,
  resolveMovementSummaryState,
  resolveStaffSelectorsClassName,
  resolveStaffSelectorsState,
} from '@/features/census/controllers/censusStaffHeaderController';
import { StabilityRules } from '@/hooks/useStabilityRules';
import {
  resolveDetailedStaffingState,
  updateDetailedStaffingStandardSlot,
} from '@/services/staff/dailyRecordDetailedStaffing';
import { DataFactory } from '@/tests/factories/DataFactory';
import { isNewAdmissionForClinicalDay } from '@/utils/clinicalDayUtils';
import { describe, expect, it, vi } from 'vitest';

describe('censusOperationalStateController', () => {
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
});

describe('censusResetDayController', () => {
  describe('censusResetDayController', () => {
    it('allows admin users to delete records regardless of date', () => {
      const result = resolveResetDayPermission({
        role: 'admin',
        isToday: false,
      });

      expect(result.canDeleteRecord).toBe(true);
      expect(result.denialTitle).toBe('Acceso Denegado');
      expect(result.denialMessage).toBe('');
    });

    it('blocks non-admin users on previous dates with explicit message', () => {
      const result = resolveResetDayPermission({
        role: 'nurse_hospital',
        isToday: false,
      });

      expect(result.canDeleteRecord).toBe(false);
      expect(result.denialMessage).toContain(
        'Solo el administrador puede eliminar registros de días anteriores'
      );
    });

    it('allows nursing users to delete records on the current day', () => {
      const result = resolveResetDayPermission({
        role: 'nurse_hospital',
        isToday: true,
      });

      expect(result.canDeleteRecord).toBe(true);
      expect(result.denialMessage).toBe('');
    });

    it('blocks current-day reset for roles without delete permission', () => {
      const result = resolveResetDayPermission({
        role: 'viewer',
        isToday: true,
      });

      expect(result.canDeleteRecord).toBe(false);
      expect(result.denialMessage).toBe('No tienes permisos para reiniciar este registro.');
    });

    it('exposes a stable confirmation descriptor for reset day action', () => {
      expect(RESET_DAY_CONFIRM_DIALOG).toMatchObject({
        title: 'Reiniciar registro del día',
        confirmText: 'Sí, reiniciar',
        cancelText: 'Cancelar',
        variant: 'danger',
      });
    });

    it('runtime warns and skips confirm when permission is denied', async () => {
      const warning = vi.fn();
      const confirm = vi.fn();
      const resetDay = vi.fn();
      const permission = resolveResetDayPermission({
        role: 'nurse_hospital',
        isToday: false,
      });

      const result = await executeResetDayController(permission, {
        warning,
        confirm,
        resetDay,
      });

      expect(result).toEqual({
        ok: true,
        value: { outcome: 'denied' },
      });
      expect(warning).toHaveBeenCalledWith(
        'Acceso Denegado',
        expect.stringContaining('Solo el administrador')
      );
      expect(confirm).not.toHaveBeenCalled();
      expect(resetDay).not.toHaveBeenCalled();
    });

    it('runtime does not reset when user cancels confirmation', async () => {
      const warning = vi.fn();
      const confirm = vi.fn().mockResolvedValue(false);
      const resetDay = vi.fn();
      const permission = resolveResetDayPermission({
        role: 'admin',
        isToday: true,
      });

      const result = await executeResetDayController(permission, {
        warning,
        confirm,
        resetDay,
      });

      expect(result).toEqual({
        ok: true,
        value: { outcome: 'cancelled' },
      });
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(resetDay).not.toHaveBeenCalled();
      expect(warning).not.toHaveBeenCalled();
    });

    it('runtime resets record when confirmation is accepted', async () => {
      const warning = vi.fn();
      const confirm = vi.fn().mockResolvedValue(true);
      const resetDay = vi.fn();
      const permission = resolveResetDayPermission({
        role: 'admin',
        isToday: true,
      });

      const result = await executeResetDayController(permission, {
        warning,
        confirm,
        resetDay,
      });

      expect(result).toEqual({
        ok: true,
        value: { outcome: 'reset' },
      });
      expect(confirm).toHaveBeenCalledWith(RESET_DAY_CONFIRM_DIALOG);
      expect(resetDay).toHaveBeenCalledTimes(1);
      expect(warning).not.toHaveBeenCalled();
    });

    it('runtime surfaces explicit error when confirmation flow fails', async () => {
      const permission = resolveResetDayPermission({
        role: 'admin',
        isToday: true,
      });

      const result = await executeResetDayController(permission, {
        warning: vi.fn(),
        confirm: vi.fn().mockRejectedValue(new Error('dialog failed')),
        resetDay: vi.fn(),
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('CONFIRMATION_FAILED');
        expect(result.error.message).toContain('No se pudo confirmar');
      }
    });
  });
});

describe('censusRowActionController', () => {
  const unlockedRules: StabilityRules = {
    isDateLocked: false,
    isDayShiftLocked: false,
    isNightShiftLocked: false,
    canEditField: () => true,
    canPerformActions: true,
  };

  describe('censusRowActionController', () => {
    it('returns lock error when actions are blocked by stability rules', () => {
      const patient = DataFactory.createMockPatient('R1', { patientName: 'Paciente 1' });

      const result = resolveRowActionCommand({
        action: 'transfer',
        bedId: 'R1',
        patient,
        stabilityRules: {
          ...unlockedRules,
          canPerformActions: false,
          lockReason: 'Registro cerrado',
        },
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('ACTIONS_LOCKED');
        expect(result.error.message).toBe('Registro cerrado');
      }
    });

    it('resolves clear action as a confirmation command', () => {
      const patient = DataFactory.createMockPatient('R1', { patientName: 'Paciente 1' });

      const result = resolveRowActionCommand({
        action: 'clear',
        bedId: 'R1',
        patient,
        stabilityRules: unlockedRules,
      });

      expect(result).toEqual({
        ok: true,
        value: {
          kind: 'confirmClear',
          bedId: 'R1',
          confirm: {
            title: 'Limpiar cama',
            message: '¿Está seguro de limpiar los datos de esta cama?',
            confirmText: 'Sí, limpiar',
            variant: 'warning',
          },
        },
      });
    });

    it('resolves move action with next movement state', () => {
      const patient = DataFactory.createMockPatient('R1', { patientName: 'Paciente 1' });

      const result = resolveRowActionCommand({
        action: 'move',
        bedId: 'R1',
        patient,
        stabilityRules: unlockedRules,
      });

      expect(result).toEqual({
        ok: true,
        value: {
          kind: 'setMovement',
          nextActionState: {
            type: 'move',
            sourceBedId: 'R1',
            targetBedId: null,
          },
        },
      });
    });

    it('resolves discharge action as modal-open command', () => {
      const patient = DataFactory.createMockPatient('R1', { patientName: 'Paciente 1' });

      const result = resolveRowActionCommand({
        action: 'discharge',
        bedId: 'R1',
        patient,
        stabilityRules: unlockedRules,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.kind).toBe('openDischarge');
        if (result.value.kind === 'openDischarge') {
          expect(result.value.dischargePatch.bedId).toBe('R1');
          expect(result.value.dischargePatch.isOpen).toBe(true);
        }
      }
    });

    it('returns explicit error for CMA when patient name is missing', () => {
      const patient = DataFactory.createMockPatient('R1', { patientName: '' });

      const result = resolveRowActionCommand({
        action: 'cma',
        bedId: 'R1',
        patient,
        stabilityRules: unlockedRules,
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('PATIENT_NAME_REQUIRED');
      }
    });
  });
});

describe('censusStaffHeaderController', () => {
  describe('censusStaffHeaderController', () => {
    it('normalizes nullable staff arrays to safe arrays', () => {
      expect(resolveStaffSelectorsState(null)).toEqual({
        nursesDayShift: [],
        nursesNightShift: [],
        tensDayShift: [],
        tensNightShift: [],
      });

      expect(
        resolveStaffSelectorsState({
          nursesDayShift: ['A'],
          nursesNightShift: undefined,
          tensDayShift: ['T1', 'T2'],
          tensNightShift: null,
        })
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

      expect(
        resolveStaffSelectorsState({
          ...input,
          staffingDetailsV1: detail,
        })
      ).toEqual({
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

    it('resolves admissions count using clinical day rules', () => {
      const beds = {
        R1: DataFactory.createMockPatient('R1', {
          patientName: 'P1',
          admissionDate: '2026-03-05',
          admissionTime: '12:00',
        }),
        R2: DataFactory.createMockPatient('R2', {
          patientName: 'P2',
          admissionDate: '2026-03-06',
          admissionTime: '07:30',
        }),
        R3: DataFactory.createMockPatient('R3', {
          patientName: 'P3',
          admissionDate: '2026-03-06',
          admissionTime: '08:30',
        }),
      };

      expect(
        resolveAdmissionsCountForRecord({
          beds,
          recordDate: '2026-03-05',
        })
      ).toBe(2);
    });

    it('counts admissions consistently for main beds and clinical crib patients', () => {
      const beds = {
        R1: DataFactory.createMockPatient('R1', {
          patientName: 'Main',
          admissionDate: '2026-03-05',
          admissionTime: '10:00',
          clinicalCrib: DataFactory.createMockPatient('R1-crib', {
            patientName: 'Baby',
            admissionDate: '2026-03-06',
            admissionTime: '07:45',
          }),
        }),
        R2: DataFactory.createMockPatient('R2', {
          patientName: 'Late entry',
          admissionDate: '2026-03-06',
          admissionTime: '08:15',
        }),
      };

      expect(
        resolveAdmissionsCountForRecord({
          beds,
          recordDate: '2026-03-05',
        })
      ).toBe(2);
    });

    it('matches the same clinical-day admission semantics used by the row indicator', () => {
      const beds = {
        R1: DataFactory.createMockPatient('R1', {
          patientName: 'Ingreso madrugada',
          admissionDate: '2026-03-06',
          admissionTime: '07:59',
        }),
        R2: DataFactory.createMockPatient('R2', {
          patientName: 'Fuera de ventana',
          admissionDate: '2026-03-06',
          admissionTime: '08:15',
        }),
      };

      const admissionsCount = resolveAdmissionsCountForRecord({
        beds,
        recordDate: '2026-03-05',
      });
      const indicatorCount = Object.values(beds).filter(patient =>
        isNewAdmissionForClinicalDay('2026-03-05', patient.admissionDate, patient.admissionTime)
      ).length;

      expect(admissionsCount).toBe(indicatorCount);
      expect(admissionsCount).toBe(1);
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

    it('returns read-only class name only when readOnly is true', () => {
      expect(resolveStaffSelectorsClassName(true)).toBe('pointer-events-none opacity-80');
      expect(resolveStaffSelectorsClassName(false)).toBe('');
    });
  });
});
