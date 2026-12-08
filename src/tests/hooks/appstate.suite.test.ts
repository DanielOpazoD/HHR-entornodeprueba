import { BEDS } from '@/constants/beds';
import {
  buildInitialBackupBrowserPath,
  filterBackupBrowserItems,
  resolveBackupModuleLabel,
  resolveCanRunMagicBackfill,
} from '@/features/backup/hooks/backupFileBrowserController';
import type { BackupBrowserItem } from '@/features/backup/hooks/backupFileBrowserController';
import {
  buildMonthIntegrityDates,
  resolveMonthRecordsForDelivery,
} from '@/features/census/email/controllers/censusEmailSendController';
import {
  buildCensusWorkbookPlan,
  buildCensusWorkbookSheetDescriptors,
} from '@/features/census/email/controllers/censusExcelSheetController';
import {
  resolveInitialModuleFromLocation,
  resolveModuleFromPathname,
  resolveSyncedModuleUrl,
  shouldShowPrintButtonForModule,
} from '@/hooks/controllers/appStateNavigationController';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { clinicalWallClockToDate } from '@/utils/clinicalWallClock';
import { describe, expect, it } from 'vitest';

describe('appStateNavigationController', () => {
  describe('appStateNavigationController', () => {
    describe('resolveModuleFromPathname', () => {
      it('resolves the root path to census', () => {
        expect(resolveModuleFromPathname('/')).toBe('CENSUS');
      });

      it('resolves known clean paths to their modules', () => {
        expect(resolveModuleFromPathname('/nursing-handoff')).toBe('NURSING_HANDOFF');
        expect(resolveModuleFromPathname('/transfer-management')).toBeNull();
      });

      it('no longer opens the retired medical handoff screen from an old bookmark', () => {
        expect(resolveModuleFromPathname('/medical-handoff')).toBeNull();
        expect(resolveInitialModuleFromLocation({ pathname: '/medical-handoff', search: '' })).toBe(
          'CENSUS'
        );
      });

      it('returns null for unknown paths', () => {
        expect(resolveModuleFromPathname('/censo')).toBeNull();
      });
    });

    describe('resolveInitialModuleFromLocation', () => {
      it('prefers a known clean path over the legacy query param', () => {
        expect(
          resolveInitialModuleFromLocation({
            pathname: '/statistics',
            search: '?module=NURSING_HANDOFF',
          })
        ).toBe('ANALYTICS');
      });

      it('falls back to the legacy module query when the path is not mapped', () => {
        expect(
          resolveInitialModuleFromLocation({
            pathname: '/admin',
            search: '?module=NURSING_HANDOFF',
          })
        ).toBe('NURSING_HANDOFF');
        expect(
          resolveInitialModuleFromLocation({
            pathname: '/admin',
            search: '?module=MEDICAL_HANDOFF',
          })
        ).toBe('CENSUS');
      });

      it('defaults to census when neither path nor query resolves a module', () => {
        expect(
          resolveInitialModuleFromLocation({
            pathname: '/admin',
            search: '?module=UNKNOWN_MODULE',
          })
        ).toBe('CENSUS');
      });
    });

    describe('resolveSyncedModuleUrl', () => {
      it('keeps the census date while normalizing the path', () => {
        const url = resolveSyncedModuleUrl({
          module: 'CENSUS',
          href: 'http://localhost:3001/?module=CENSUS&date=2026-04-22',
        });

        expect(url.pathname).toBe('/census');
        expect(url.search).toBe('?date=2026-04-22');
      });

      it('drops legacy date params for modules without a clinical day', () => {
        const url = resolveSyncedModuleUrl({
          module: 'AUDIT',
          href: 'http://localhost:3001/?module=AUDIT&date=2026-04-22',
        });

        expect(url.pathname).toBe('/audit');
        expect(url.search).toBe('');
      });
    });

    describe('shouldShowPrintButtonForModule', () => {
      it('returns true only for print-capable modules', () => {
        expect(shouldShowPrintButtonForModule('CUDYR')).toBe(true);
        expect(shouldShowPrintButtonForModule('NURSING_HANDOFF')).toBe(true);
        expect(shouldShowPrintButtonForModule('MEDICAL_HANDOFF')).toBe(false);
        expect(shouldShowPrintButtonForModule('CENSUS')).toBe(false);
      });
    });
  });
});

describe('backupFileBrowserController', () => {
  describe('backupFileBrowserController', () => {
    it('builds the initial browser path from the current month', () => {
      expect(buildInitialBackupBrowserPath(new Date('2026-03-05T10:00:00.000Z'))).toEqual([
        '2026',
        'Marzo',
      ]);
    });

    it('filters folders and files using a trimmed query', () => {
      const items: BackupBrowserItem[] = [
        { type: 'folder' as const, data: { name: '2026', type: 'year' as const } },
        {
          type: 'file' as const,
          data: {
            name: '05-03-2026 - Censo Diario.xlsx',
            date: '2026-03-05',
          } as never,
        },
      ];

      expect(filterBackupBrowserItems(items, '  censo  ')).toHaveLength(1);
      expect(filterBackupBrowserItems(items, '')).toHaveLength(2);
    });

    it('resolves backup affordances consistently', () => {
      expect(resolveCanRunMagicBackfill('admin', ['2026', 'Marzo'], false)).toBe(true);
      expect(resolveCanRunMagicBackfill('nurse_hospital', ['2026', 'Marzo'], false)).toBe(false);
      expect(resolveCanRunMagicBackfill('viewer', ['2026', 'Marzo'], false)).toBe(false);
      expect(resolveCanRunMagicBackfill('admin', ['2026'], false)).toBe(false);
      expect(resolveBackupModuleLabel('handoff')).toBe('Entregas');
      expect(resolveBackupModuleLabel('census')).toBe('Censo');
      expect(resolveBackupModuleLabel('cudyr')).toBe('CUDYR');
    });
  });
});

describe('bedOperations', () => {
  // Test helper functions directly instead of hooks
  const createEmptyPatient = (bedId: string): PatientData =>
    ({
      bedId,
      patientName: '',
      bedMode: 'Cama',
      hasCompanionCrib: false,
      isBlocked: false,
    }) as unknown as PatientData;

  const createPatient = (name: string, bedId: string): PatientData =>
    ({
      bedId,
      patientName: name,
      rut: '12345678-9',
      pathology: 'Test',
      age: '30',
      insurance: 'Fonasa',
      origin: 'Residente',
      isRapanui: false,
      bedMode: 'Cama',
      hasCompanionCrib: false,
      isBlocked: false,
    }) as unknown as PatientData;

  describe('Bed Operations Logic', () => {
    describe('Blocked Beds Logic', () => {
      it('should correctly identify blocked bed', () => {
        const bed = createEmptyPatient('bed-1');
        bed.isBlocked = true;
        expect(bed.isBlocked).toBe(true);
      });

      it('should correctly identify unblocked bed', () => {
        const bed = createEmptyPatient('bed-1');
        expect(bed.isBlocked).toBe(false);
      });

      it('should toggle blocked status', () => {
        const bed = createEmptyPatient('bed-1');
        bed.isBlocked = !bed.isBlocked;
        expect(bed.isBlocked).toBe(true);
        bed.isBlocked = !bed.isBlocked;
        expect(bed.isBlocked).toBe(false);
      });
    });

    describe('Clinical Crib Logic', () => {
      it('should add clinical crib to patient', () => {
        const patient = createPatient('Madre', 'bed-1');
        patient.clinicalCrib = DataFactory.createMockPatient('bed-1-crib', {
          patientName: 'Recién Nacido',
          rut: '11111111-1',
        });

        expect(patient.clinicalCrib?.patientName).toBe('Recién Nacido');
      });

      it('should check if clinical crib exists', () => {
        const patient = createPatient('Madre', 'bed-1');
        expect(patient.clinicalCrib).toBeUndefined();

        patient.clinicalCrib = DataFactory.createMockPatient('bed-1-crib', { patientName: 'RN' });
        expect(patient.clinicalCrib).toBeDefined();
      });

      it('should clear clinical crib', () => {
        const patient = createPatient('Madre', 'bed-1');
        patient.clinicalCrib = DataFactory.createMockPatient('bed-1-crib', { patientName: 'RN' });
        patient.clinicalCrib = undefined;
        expect(patient.clinicalCrib).toBeUndefined();
      });
    });

    describe('Patient Clear Logic', () => {
      it('should clear patient name', () => {
        const patient = createPatient('Juan', 'bed-1');
        expect(patient.patientName).toBe('Juan');

        patient.patientName = '';
        expect(patient.patientName).toBe('');
      });

      it('should check if bed is empty', () => {
        const emptyBed = createEmptyPatient('bed-1');
        const occupiedBed = createPatient('Juan', 'bed-2');

        expect(emptyBed.patientName).toBe('');
        expect(Boolean(emptyBed.patientName)).toBe(false);
        expect(Boolean(occupiedBed.patientName)).toBe(true);
      });
    });

    describe('Bed Mode Logic', () => {
      it('should toggle bed mode', () => {
        const bed = createEmptyPatient('bed-1');
        expect(bed.bedMode).toBe('Cama');

        bed.bedMode = 'Cuna';
        expect(bed.bedMode).toBe('Cuna');
      });

      it('should check companion crib status', () => {
        const bed = createPatient('Maria', 'bed-1');
        expect(bed.hasCompanionCrib).toBe(false);

        bed.hasCompanionCrib = true;
        expect(bed.hasCompanionCrib).toBe(true);
      });
    });
  });
});

describe('censusEmailSendController', () => {
  const createRecord = (date: string): DailyRecord =>
    ({
      date,
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '',
      nurses: [],
      activeExtraBeds: [],
    }) satisfies DailyRecord;

  describe('censusEmailSendController', () => {
    it('builds month integrity date sequence', () => {
      expect(
        buildMonthIntegrityDates({
          year: 2026,
          monthZeroBased: 1,
          day: 3,
        })
      ).toEqual(['2026-02-01', '2026-02-02', '2026-02-03']);
    });

    it('filters records up to selected day and injects current record if missing', () => {
      const records = resolveMonthRecordsForDelivery({
        monthRecords: [createRecord('2026-02-01'), createRecord('2026-02-02')],
        currentRecord: createRecord('2026-02-03'),
        currentDateString: '2026-02-03',
        selectedYear: 2026,
        selectedMonth: 1,
        selectedDay: 3,
      });

      expect(records.map(record => record.date)).toEqual([
        '2026-02-01',
        '2026-02-02',
        '2026-02-03',
      ]);
    });

    it('throws when no records are available for delivery', () => {
      expect(() =>
        resolveMonthRecordsForDelivery({
          monthRecords: [],
          currentRecord: null,
          currentDateString: '2026-02-03',
          selectedYear: 2026,
          selectedMonth: 1,
          selectedDay: 3,
        })
      ).toThrow('No hay registros del mes para generar el Excel maestro.');
    });
  });
});

describe('censusExcelSheetController', () => {
  const buildRecord = (date: string): DailyRecord =>
    ({
      date,
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '',
      nurses: [],
      activeExtraBeds: [],
    }) satisfies DailyRecord;

  describe('censusExcelSheetController', () => {
    it('builds one current-day snapshot using the current time in the sheet name', () => {
      const descriptors = buildCensusWorkbookSheetDescriptors({
        monthRecords: [buildRecord('2026-02-19'), buildRecord('2026-02-20')],
        currentDateString: '2026-02-20',
        // 14:25 in Rapa Nui is 16:25 on a mainland device: the sheet follows the hospital.
        now: clinicalWallClockToDate('2026-02-20', '14:25'),
      });

      const currentDayDescriptors = descriptors.filter(item => item.recordDate === '2026-02-20');
      expect(currentDayDescriptors).toHaveLength(1);
      expect(currentDayDescriptors[0]).toMatchObject({
        recordDate: '2026-02-20',
        sheetName: '20-02-2026 14-25',
        snapshotLabel: 'Hora actual 14:25',
      });
    });

    it('keeps previous days as regular daily sheets', () => {
      const descriptors = buildCensusWorkbookSheetDescriptors({
        monthRecords: [buildRecord('2026-02-19'), buildRecord('2026-02-20')],
        currentDateString: '2026-02-20',
        now: clinicalWallClockToDate('2026-02-20', '12:00'),
      });

      expect(descriptors.map(item => item.sheetName)).toEqual(['19-02-2026', '20-02-2026 12-00']);
    });

    it('creates only the current snapshot and excludes post-cutoff admissions', () => {
      const baseRecord = buildRecord('2026-01-23');
      baseRecord.beds[BEDS[0].id] = DataFactory.createMockPatient(BEDS[0].id, {
        patientName: 'Paciente 22:00',
        admissionDate: '2026-01-23',
        admissionTime: '22:00',
      });
      baseRecord.beds[BEDS[1].id] = DataFactory.createMockPatient(BEDS[1].id, {
        patientName: 'Paciente 01:00',
        admissionDate: '2026-01-24',
        admissionTime: '01:00',
      });

      const plan = buildCensusWorkbookPlan({
        monthRecords: [baseRecord],
        currentDateString: '2026-01-23',
        now: clinicalWallClockToDate('2026-01-23', '23:30'),
      });

      expect(plan.sheetDescriptors).toHaveLength(1);
      expect(plan.sheetDescriptors[0]?.snapshotLabel).toBe('Hora actual 23:30');
      expect(plan.sheetDescriptors[0]?.sheetName).not.toContain('23-59');

      const currentRecord = plan.records[plan.sheetDescriptors[0]?.recordLookupIndex ?? -1];
      expect(currentRecord.beds[BEDS[0].id]?.patientName).toBe('Paciente 22:00');
      expect(currentRecord.beds[BEDS[1].id]).toBeUndefined();
    });
  });
});
