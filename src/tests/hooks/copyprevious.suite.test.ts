import {
  resolveDailyRecordSyncStatus,
  type DailyRecordMutationFlags,
} from '@/hooks/useDailyRecordSyncQuery';
import { buildStabilityRules } from '@/hooks/stabilityRulesController';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import { resolveCurrentClinicalDay } from '@/utils/clinicalDayAdmissionUtils';
import { clinicalWallClockToDate } from '@/utils/clinicalWallClock';
import { deepClone } from '@/utils/deepClone';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('copyPreviousDay', () => {
  // Simulate the copy logic from DailyRecordRepository
  const copyPatientsFromPrevious = (
    prevRecord: DailyRecord,
    newDate: string
  ): Partial<DailyRecord> => {
    const newBeds: Record<string, PatientData> = {};

    Object.keys(prevRecord.beds).forEach(bedId => {
      const prevPatient = prevRecord.beds[bedId];

      if (prevPatient.patientName || prevPatient.isBlocked) {
        // Deep copy patient
        const copiedPatient = deepClone(prevPatient);
        newBeds[bedId] = {
          ...copiedPatient,
          // Reset CUDYR for new day
          cudyr: undefined,
        };
      } else {
        // Empty bed
        newBeds[bedId] = {
          bedId,
          patientName: '',
          rut: '',
          age: '',
          admissionDate: '',
          pathology: '',
          specialty: Specialty.EMPTY,
          status: PatientStatus.EMPTY,
          hasWristband: false,
          devices: [],
          surgicalComplication: false,
          isUPC: false,
          bedMode: prevPatient.bedMode || 'Cama',
          hasCompanionCrib: prevPatient.hasCompanionCrib || false,
          isBlocked: false,
        };
      }
    });

    return {
      date: newDate,
      beds: newBeds,
      discharges: [], // New day starts with no discharges
      transfers: [], // New day starts with no transfers
      cma: [], // New day starts with no CMA
      activeExtraBeds: [...(prevRecord.activeExtraBeds || [])],
    };
  };

  describe('Copy Previous Day', () => {
    const createPatient = (name: string, bedId: string): PatientData => ({
      bedId,
      patientName: name,
      rut: '12345678-9',
      pathology: 'Test Pathology',
      age: '40',
      insurance: 'Fonasa',
      origin: 'Residente',
      isRapanui: true,
      bedMode: 'Cama',
      hasCompanionCrib: false,
      isBlocked: false,
      admissionDate: '2024-01-01',
      specialty: Specialty.MEDICINA,
      status: PatientStatus.ESTABLE,
      hasWristband: true,
      devices: [],
      surgicalComplication: false,
      isUPC: false,
      cudyr: {
        changeClothes: 1,
        mobilization: 1,
        feeding: 1,
        elimination: 1,
        psychosocial: 1,
        surveillance: 1,
        vitalSigns: 1,
        fluidBalance: 1,
        oxygenTherapy: 1,
        airway: 1,
        proInterventions: 1,
        skinCare: 1,
        pharmacology: 1,
        invasiveElements: 1,
      },
    });

    const createEmptyBed = (bedId: string): PatientData => ({
      bedId,
      patientName: '',
      rut: '',
      age: '',
      admissionDate: '',
      pathology: '',
      specialty: Specialty.EMPTY,
      status: PatientStatus.EMPTY,
      hasWristband: false,
      devices: [],
      surgicalComplication: false,
      isUPC: false,
      bedMode: 'Cama',
      hasCompanionCrib: false,
      isBlocked: false,
    });

    describe('Patient Copying', () => {
      it('should copy occupied beds to new day', () => {
        const prevRecord: DailyRecord = {
          date: '2024-12-22',
          beds: {
            'bed-1': createPatient('Juan', 'bed-1'),
            'bed-2': createPatient('María', 'bed-2'),
            'bed-3': createEmptyBed('bed-3'),
          },
          discharges: [],
          transfers: [],
          cma: [],
          lastUpdated: '',
          nurses: [],
          activeExtraBeds: [],
        };

        const newDay = copyPatientsFromPrevious(prevRecord, '2024-12-23');

        expect(newDay.beds?.['bed-1'].patientName).toBe('Juan');
        expect(newDay.beds?.['bed-2'].patientName).toBe('María');
        expect(newDay.beds?.['bed-3'].patientName).toBe('');
      });

      it('should reset CUDYR scores for new day', () => {
        const prevRecord: DailyRecord = {
          date: '2024-12-22',
          beds: {
            'bed-1': createPatient('Juan', 'bed-1'),
          },
          discharges: [],
          transfers: [],
          cma: [],
          lastUpdated: '',
          nurses: [],
          activeExtraBeds: [],
        };

        const newDay = copyPatientsFromPrevious(prevRecord, '2024-12-23');

        expect(newDay.beds?.['bed-1'].cudyr).toBeUndefined();
      });

      it('should copy blocked beds status', () => {
        const prevRecord: DailyRecord = {
          date: '2024-12-22',
          beds: {
            'bed-1': { ...createEmptyBed('bed-1'), isBlocked: true },
          },
          discharges: [],
          transfers: [],
          cma: [],
          lastUpdated: '',
          nurses: [],
          activeExtraBeds: [],
        };

        const newDay = copyPatientsFromPrevious(prevRecord, '2024-12-23');

        // Blocked beds should be copied
        expect(newDay.beds?.['bed-1'].isBlocked).toBe(true);
      });

      it('should preserve bed mode (Cama/Cuna)', () => {
        const prevRecord: DailyRecord = {
          date: '2024-12-22',
          beds: {
            'bed-1': { ...createPatient('Bebé', 'bed-1'), bedMode: 'Cuna' },
          },
          discharges: [],
          transfers: [],
          cma: [],
          lastUpdated: '',
          nurses: [],
          activeExtraBeds: [],
        };

        const newDay = copyPatientsFromPrevious(prevRecord, '2024-12-23');

        expect(newDay.beds?.['bed-1'].bedMode).toBe('Cuna');
      });
    });

    describe('Movement Lists', () => {
      it('should start new day with empty discharges', () => {
        const prevRecord: DailyRecord = DataFactory.createMockDailyRecord('2024-12-22', {
          beds: {},
          discharges: [DataFactory.createMockDischarge({ id: 'old', patientName: 'Old' })],
          transfers: [],
          cma: [],
          lastUpdated: '',
          nurses: [],
          activeExtraBeds: [],
        });

        const newDay = copyPatientsFromPrevious(prevRecord, '2024-12-23');

        expect(newDay.discharges?.length).toBe(0);
      });

      it('should start new day with empty transfers', () => {
        const prevRecord: DailyRecord = DataFactory.createMockDailyRecord('2024-12-22', {
          beds: {},
          discharges: [],
          transfers: [DataFactory.createMockTransfer({ id: 'old', patientName: 'Old' })],
          cma: [],
          lastUpdated: '',
          nurses: [],
          activeExtraBeds: [],
        });

        const newDay = copyPatientsFromPrevious(prevRecord, '2024-12-23');

        expect(newDay.transfers?.length).toBe(0);
      });

      it('should start new day with empty CMA', () => {
        const prevRecord: DailyRecord = DataFactory.createMockDailyRecord('2024-12-22', {
          beds: {},
          discharges: [],
          transfers: [],
          cma: [DataFactory.createMockCMA({ id: 'old', patientName: 'Old' })],
          lastUpdated: '',
          nurses: [],
          activeExtraBeds: [],
        });

        const newDay = copyPatientsFromPrevious(prevRecord, '2024-12-23');

        expect(newDay.cma?.length).toBe(0);
      });
    });

    describe('Extra Beds', () => {
      it('should copy active extra beds', () => {
        const prevRecord: DailyRecord = {
          date: '2024-12-22',
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
          lastUpdated: '',
          nurses: [],
          activeExtraBeds: ['extra-1', 'extra-2'],
        };

        const newDay = copyPatientsFromPrevious(prevRecord, '2024-12-23');

        expect(newDay.activeExtraBeds).toContain('extra-1');
        expect(newDay.activeExtraBeds).toContain('extra-2');
      });
    });
  });
});

describe('dailyRecordSyncStatusController', () => {
  const date = '2026-11-11';
  const settled = (result: DailyRecordWriteResult): DailyRecordMutationFlags => ({
    isPending: false,
    isError: false,
    isSuccess: true,
    data: { result },
  });
  const confirmed = (savedHere: boolean) =>
    settled({ date, savedHere, state: 'confirmed', localCopy: 'current' });
  const stored = (savedHere: boolean) =>
    settled({ date, savedHere, state: 'local', cause: 'stored' });
  // What the producers return (W16-SR1): a whole day merged and stored here with its task, and
  // an edit whose session ended during its direct send, kept here for its author.
  const mergedHere = settled({ date, savedHere: true, state: 'local', cause: 'merged' });
  const keptForAuthor = settled({
    date,
    savedHere: true,
    state: 'held',
    reason: 'session_changed',
  });
  const idle = { isPending: false, isError: false, isSuccess: false };
  const failed = { ...idle, isError: true };
  const pending = { ...idle, isPending: true };

  describe('resolveDailyRecordSyncStatus', () => {
    it.each([
      ['pending precedes failure', [failed, pending], 'saving'],
      ['failure precedes confirmation', [failed, confirmed(true)], 'error'],
      ['confirmed', [idle, confirmed(true)], 'saved'],
      ['inactive', [idle, idle], 'idle'],
      ['returned failure', [stored(false)], 'error'],
      ['local only', [stored(true)], 'local'],
      ['remote only', [confirmed(false)], 'saved'],
      ['legacy without evidence', [{ ...idle, isSuccess: true }], 'idle'],
      ['local remains unconfirmed', [confirmed(true), stored(true)], 'local'],
      ['merged and stored here', [mergedHere], 'local'],
      ['session ended during the send: kept for its author', [keptForAuthor], 'local'],
    ] as const)('%s', (_name, mutations, expected) => {
      expect(resolveDailyRecordSyncStatus(mutations)).toBe(expected);
    });
  });
});

describe('stabilityRulesController', () => {
  const createRecord = (date: string): DailyRecord => ({
    date,
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: `${date}T08:00:00.000Z`,
    nurses: [],
    activeExtraBeds: [],
  });

  describe('stabilityRulesController', () => {
    it('returns locked rules when there is no record', () => {
      const rules = buildStabilityRules(null, { isAdmin: false, isEditor: true });

      expect(rules.isDateLocked).toBe(true);
      expect(rules.canPerformActions).toBe(false);
      expect(rules.canEditField('any')).toBe(false);
    });

    it('returns locked rules for non-editor users', () => {
      const record = createRecord('2025-01-10');
      const rules = buildStabilityRules(record, { isAdmin: false, isEditor: false });

      expect(rules.isDateLocked).toBe(true);
      expect(rules.canPerformActions).toBe(false);
    });

    it('allows admin edits on historical records', () => {
      const record = createRecord('2025-01-10');
      const rules = buildStabilityRules(record, {
        isAdmin: true,
        isEditor: true,
        todayISO: '2025-01-12',
        now: new Date('2025-01-12T12:00:00.000Z'),
      });

      expect(rules.isDateLocked).toBe(false);
      expect(rules.canPerformActions).toBe(true);
      expect(rules.canEditField('handoffNoteDayShift')).toBe(true);
    });

    it('locks frozen historical records (>60d / before 2026-11-15) even for admins with distinct reason', () => {
      const frozenRecord = createRecord('2026-11-14');
      const now = new Date('2027-01-02T17:00:00.000Z');
      const adminFrozen = buildStabilityRules(frozenRecord, {
        isAdmin: true,
        isEditor: true,
        todayISO: '2027-01-02',
        now,
      });

      expect(adminFrozen.isDateLocked).toBe(true);
      expect(adminFrozen.canPerformActions).toBe(false);
      expect(adminFrozen.canEditField('handoffNoteDayShift')).toBe(false);
      expect(adminFrozen.lockReason).toBe(
        'Este registro histórico está congelado (>60 días) en modo solo lectura.'
      );

      const cutoffRecord = createRecord('2026-11-15');
      const adminActive = buildStabilityRules(cutoffRecord, {
        isAdmin: true,
        isEditor: true,
        todayISO: '2027-01-02',
        now,
      });
      expect(adminActive.isDateLocked).toBe(false);
      expect(adminActive.canEditField('handoffNoteDayShift')).toBe(true);

      const nurseActive = buildStabilityRules(cutoffRecord, {
        isAdmin: false,
        isEditor: true,
        todayISO: '2027-01-02',
        now,
      });
      expect(nurseActive.isDateLocked).toBe(true);
      expect(nurseActive.lockReason).toBe(
        'Este es un registro histórico (>48h). Solo administradores pueden editar.'
      );
    });

    it('unlocks historical record within grace period', () => {
      const record = createRecord('2025-01-10');
      const rules = buildStabilityRules(record, {
        isAdmin: false,
        isEditor: true,
        todayISO: '2025-01-11',
        now: new Date('2025-01-11T14:00:00'),
      });

      expect(rules.isDateLocked).toBe(false);
      expect(rules.canPerformActions).toBe(true);
    });

    it('locks historical record outside grace period', () => {
      const record = createRecord('2025-01-10');
      const rules = buildStabilityRules(record, {
        isAdmin: false,
        isEditor: true,
        todayISO: '2025-01-11',
        now: new Date('2025-01-12T23:00:00'),
      });

      expect(rules.isDateLocked).toBe(true);
      expect(rules.canPerformActions).toBe(false);
      expect(rules.canEditField('handoffNoteNightShift')).toBe(false);
    });

    it('uses the clinical day instead of the calendar day during the overnight window', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 3, 22, 6, 59, 0));

      const record = createRecord('2026-04-21');
      const rules = buildStabilityRules(record, {
        isAdmin: false,
        isEditor: true,
        now: new Date(2026, 3, 22, 6, 59, 0),
      });

      expect(rules.isDateLocked).toBe(false);
      expect(rules.canPerformActions).toBe(true);

      vi.useRealTimers();
    });
  });

  const MINUTE_MS = 60_000;
  const HOUR_MS = 60 * MINUTE_MS;
  const originalTimezone = process.env.TZ;

  describe.each([
    'Pacific/Easter',
    'America/Santiago',
    'UTC',
    'Pacific/Auckland',
    'Pacific/Pago_Pago',
    'Pacific/Kiritimati',
  ])('nurse lock on a past census day, on a device in %s', timezone => {
    afterEach(() => {
      if (originalTimezone === undefined) delete process.env.TZ;
      else process.env.TZ = originalTimezone;
    });

    // An ordinary day and the days whose 48 h cross a Rapa Nui clock change (back on the night of
    // 2026-04-04, forward on the night of 2026-09-05).
    it.each(['2026-11-15', '2026-04-03', '2026-04-04', '2026-09-04', '2026-09-05'])(
      'locks %s exactly when the server closes it, 48 h after its hospital midnight',
      day => {
        process.env.TZ = timezone;
        const midnight = clinicalWallClockToDate(day, '00:00').getTime();
        const lockedAt = (elapsed: number): boolean => {
          const now = new Date(midnight + elapsed);
          return buildStabilityRules(createRecord(day), {
            isAdmin: false,
            isEditor: true,
            todayISO: resolveCurrentClinicalDay(now),
            now,
          }).isDateLocked;
        };

        expect(lockedAt(47 * HOUR_MS + 59 * MINUTE_MS)).toBe(false);
        expect(lockedAt(48 * HOUR_MS)).toBe(true);
        expect(lockedAt(48 * HOUR_MS + MINUTE_MS)).toBe(true);
      }
    );
  });
});
