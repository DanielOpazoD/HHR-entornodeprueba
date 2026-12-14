import { buildCensusStaffHeaderReadModel } from '@/features/census/controllers/censusStaffHeaderReadModel';
import { resolveCensusOperationalState } from '@/features/census/controllers/censusOperationalStateController';
import {
  executeResetDayController,
  resolveResetDayPermission,
} from '@/features/census/controllers/censusResetDayController';
import {
  resolveAdmissionsCountForRecord,
  resolveMovementSummaryState,
  resolveHeaderStaff,
} from '@/features/census/controllers/censusStaffHeaderController';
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
  describe('censusStaffHeaderController', () => {
    it('normalizes nullable staff arrays to safe arrays', () => {
      expect(resolveHeaderStaff(null).staffSelectorsState).toEqual({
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

    it.each([true, false])('reflects read-only access (%s) in the staff controls', readOnly => {
      const header = buildCensusStaffHeaderReadModel({
        readOnly,
        stats: null,
        accessProfile: 'default',
      });
      expect(header.selectorsClassName).toBe(readOnly ? 'pointer-events-none opacity-80' : '');
      expect(header.staffDetailsState).toBeNull();
      expect(header.staffIndicatorsState.nurseIndicators.day).toEqual({
        extraCount: 0,
        hasSpecialSchedule: false,
      });
    });
  });
});
