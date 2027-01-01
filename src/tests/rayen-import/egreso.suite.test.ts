import { repairRecord } from './clinicalCribDischargeRepairs.fixtures';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import {
  applyCensusImportDiff,
  buildDischarge,
  buildTransfer,
} from '@/features/rayen-import/domain/applyCensusImportDiff';
import {
  applyEgresoLookupFallback,
  reportRowFromLookup,
} from '@/features/rayen-import/domain/applyEgresoLookupFallback';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import { planClinicalCribDischargeRepairs } from '@/features/rayen-import/domain/clinicalCribDischargeRepairs';
import {
  correctedStamp,
  reportEgresoFromRow,
  reportPredatesAdmission,
} from '@/features/rayen-import/domain/egresoReportPolicy';
import { enrichReportOnlyDischarges } from '@/features/rayen-import/workflow/enrichReportOnlyDischarges';
import {
  latestReportRowsByEpisode,
  reportClinicalStamp,
} from '@/features/rayen-import/domain/historicalAdministrativeEvidence';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import { reportEgresoEntry } from '@/features/rayen-import/mapping/reportEgresoMapping';
import { migrateLegacyDataWithReport } from '@/services/repositories/dataMigration';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DischargeData } from '@/types/domain/movements';
import { describe, expect, it, vi } from 'vitest';

const confirmedDischarges = {
  hospitalDischarge: 'confirmed',
  medicalEpicrisis: 'confirmed',
  nursingEpicrisis: 'confirmed',
};

describe('egresoLookupFallback', () => {
  const makeDiff = (): CensusImportDiff => ({
    admissions: [],
    updates: [],
    moves: [],
    discharges: [],
    pendingAdministrativeDischarges: [
      {
        bedId: 'R2',
        rut: '10.000.134-9',
        patientName: 'Paciente Egresado',
        signal: 'missing-from-ficha',
        encounterId: '141704',
        verification: {
          medicalEpicrisis: 'unknown',
          nursingEpicrisis: 'unknown',
          hospitalDischarge: 'not-detected',
        },
      },
    ],
    conflicts: [],
    unchangedCount: 0,
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 1,
      conflicts: 0,
      unchanged: 0,
    },
  });

  const makeRecord = (): DailyRecord => ({
    date: '2026-07-19',
    beds: {
      R2: {
        ...EMPTY_PATIENT,
        bedId: 'R2',
        rut: '10.000.134-9',
        patientName: 'Paciente Egresado',
        clinicalEpisodeId: '141704',
        admissionDate: '2026-07-18',
      },
    },
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });

  describe('applyEgresoLookupFallback', () => {
    it.each([
      '2026-07-19T13:58:00',
      '19/07/2026 13:58',
      '2026-07-19T13:58:00-06:00',
      '2026-07-19T15:58:00-04:00',
      '2026-07-19T19:58:00Z',
    ])('keeps the exact episode clock in Rapa Nui for %s', dateDischarge => {
      const enriched = applyEgresoLookupFallback(
        makeDiff(),
        [
          {
            run: '100001349',
            encounterId: '141704',
            egreso: { dateDischarge, hasAdministrativeDischarge: true },
          },
        ],
        makeRecord()
      );

      expect(enriched.discharges[0]).toMatchObject({
        encounterId: '141704',
        correctedDay: '2026-07-19',
        correctedTime: '13:58',
        verification: confirmedDischarges,
      });
      expect(enriched.pendingAdministrativeDischarges).toHaveLength(0);
    });

    it('keeps both clinical discharges confirmed even if a hospital lookup contradicts them', () => {
      const enriched = applyEgresoLookupFallback(
        makeDiff(),
        [
          {
            run: '100001349',
            encounterId: '141704',
            egreso: {
              endPeriod: '2026-07-19T17:10:00-04:00',
              hasAdministrativeDischarge: true,
              hasMedicalDischarge: false,
              hasNurseDischarge: false,
              hasNursingDischarge: false,
            },
          },
        ],
        makeRecord()
      );

      expect(enriched.discharges[0].verification).toEqual(confirmedDischarges);
      expect(enriched.pendingAdministrativeDischarges).toHaveLength(0);
    });

    it('keeps the next-morning local date separate from its census day', () => {
      const enriched = applyEgresoLookupFallback(
        makeDiff(),
        [
          {
            run: '100001349',
            encounterId: '141704',
            egreso: {
              endPeriod: '2026-07-20T00:26:00',
              hasAdministrativeDischarge: true,
            },
          },
        ],
        makeRecord()
      );

      expect(enriched.discharges[0]).toMatchObject({
        correctedDay: '2026-07-19',
        correctedTime: '00:26',
      });
    });

    it('converts an offset API timestamp to the Rapa Nui census clock', () => {
      const enriched = applyEgresoLookupFallback(
        makeDiff(),
        [
          {
            run: '100001349',
            encounterId: '141704',
            egreso: {
              hasAdministrativeDischarge: true,
              dateDischarge: '2026-07-20T01:37:00.000Z',
              dischargeDestination: 'Domicilio',
            },
          },
        ],
        makeRecord()
      );

      expect(enriched.discharges[0]).toMatchObject({
        correctedDay: '2026-07-19',
        correctedTime: '19:37',
      });
    });

    it('recovers the official egreso missed by the bulk report for exact encounter 141704', () => {
      const enriched = applyEgresoLookupFallback(
        makeDiff(),
        [
          {
            run: '100001349',
            encounterId: '141704',
            egreso: {
              id: 141704,
              endPeriod: '2026-07-19T17:10:00-04:00',
              hasMedicalDischarge: true,
              hasNurseDischarge: true,
              hasAdministrativeDischarge: true,
              dischargeDestinationName: 'Domicilio',
            },
          },
        ],
        makeRecord()
      );

      expect(enriched.pendingAdministrativeDischarges).toHaveLength(0);
      expect(enriched.discharges[0]).toMatchObject({
        bedId: 'R2',
        encounterId: '141704',
        correctedDay: '2026-07-19',
        correctedTime: '15:10',
        verification: {
          medicalEpicrisis: 'confirmed',
          nursingEpicrisis: 'confirmed',
          hospitalDischarge: 'confirmed',
        },
      });
    });

    it('preserves report-only mother/newborn egresos while adding another exact fallback', () => {
      const diff = makeDiff();
      diff.reportEgresos = [
        {
          run: '11.111.111-1',
          encounterId: '910001',
          patientName: 'Paciente Madre Sintética',
          bedLabel: 'H4C2',
          destino: 'Domicilio',
          fechaEgreso: '13-09-2026 16:44',
          correctedDay: '2026-09-13',
          correctedTime: '14:44',
          kind: 'alta',
          status: 'Vivo',
        },
        {
          run: '11.111.111-1',
          encounterId: '910080',
          patientName: 'Rn De Paciente Madre Sintética',
          bedLabel: 'H4C2',
          destino: 'Domicilio',
          fechaEgreso: '13-09-2026 16:44',
          correctedDay: '2026-09-13',
          correctedTime: '14:44',
          kind: 'alta',
          status: 'Vivo',
          fromClinicalCrib: true,
        },
      ];

      const enriched = applyEgresoLookupFallback(
        diff,
        [
          {
            run: '100001349',
            encounterId: '141704',
            egreso: {
              id: 141704,
              endPeriod: '2026-07-19T17:10:00-04:00',
              hasAdministrativeDischarge: true,
            },
          },
        ],
        makeRecord()
      );

      expect(enriched.discharges).toHaveLength(1);
      expect(enriched.reportEgresos).toEqual(diff.reportEgresos);
    });

    it('rejects another hospitalization of the same RUN', () => {
      const diff = makeDiff();
      const enriched = applyEgresoLookupFallback(
        diff,
        [
          {
            run: '100001349',
            encounterId: '120001',
            egreso: { id: 120001, endPeriod: '2025-01-02T10:00:00-03:00' },
          },
        ],
        makeRecord()
      );

      expect(enriched).toBe(diff);
      expect(enriched.discharges).toHaveLength(0);
    });

    it('selects the exact episode when the same RUN has multiple pending hospitalizations', () => {
      const diff = makeDiff();
      diff.pendingAdministrativeDischarges.unshift({
        ...diff.pendingAdministrativeDischarges[0],
        bedId: 'R1',
        encounterId: '120001',
      });

      const enriched = applyEgresoLookupFallback(
        diff,
        [
          {
            run: '100001349',
            encounterId: '141704',
            egreso: {
              id: 141704,
              endPeriod: '2026-07-19T17:10:00-04:00',
              hasAdministrativeDischarge: true,
            },
          },
        ],
        makeRecord()
      );

      expect(enriched.discharges).toContainEqual(
        expect.objectContaining({ bedId: 'R2', encounterId: '141704' })
      );
    });

    it('respects an explicit administrative-discharge false even when an end date exists', () => {
      const diff = makeDiff();
      const enriched = applyEgresoLookupFallback(
        diff,
        [
          {
            run: '100001349',
            encounterId: '141704',
            egreso: {
              id: 141704,
              endPeriod: '2026-07-19T17:10:00-04:00',
              hasAdministrativeDischarge: false,
              hasMedicalDischarge: true,
              hasNurseDischarge: true,
            },
          },
        ],
        makeRecord()
      );

      expect(enriched).toBe(diff);
      expect(enriched.discharges).toHaveLength(0);
    });
  });
});

describe('egresoOfficialCalendarDay', () => {
  // Friday 2026-11-06 hands over at 08:00 and Saturday at 09:00, so Friday 08:30 and Saturday 08:30
  // both belong to Friday's census. Only the official calendar day tells them apart.
  const REFERENCE = new Date('2026-11-07T15:00:00Z');
  const ctx = { idFactory: () => 'movement-id', now: REFERENCE, syncRunId: 'sync-run' };
  const encounter = (overrides: Partial<RayenEncounter> = {}): RayenEncounter => ({
    encounterId: '91001',
    run: '123456785',
    firstGivenName: 'Paciente',
    firstFamilyName: 'Sintético',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'Sala 1',
    bed: 'R2',
    admissionDatetime: '2026-11-05T10:00:00-05:00',
    ...overrides,
  });

  const recordFor = (date: string): DailyRecord => ({
    date,
    beds: { R2: { ...rayenToPatientData(encounter(), REFERENCE).patient, bedId: 'R2' } },
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });

  const row = (fechaEgreso: string, destino = 'Domicilio'): EgresoReportRow => ({
    run: '12.345.678-5',
    encounterId: '91001',
    patientName: 'Paciente Sintético',
    bedLabel: 'R2',
    servicio: 'Área Médico Quirúrgica',
    edad: '',
    destino,
    motivo: 'Alta hospitalaria',
    fechaEgreso,
  });

  /** Source row → reviewed diff → applied movement → stored record read back. */
  const fileAndReread = (census: string, ...sources: EgresoReportRow[]) => {
    const current = recordFor(census);
    const snapshot: RayenCensusSnapshot = {
      capturedAt: '2026-11-07T15:00:00Z',
      facilityId: 1342,
      isComplete: true,
      encounters: [encounter({ hasMedicalDischarge: true })],
    };
    const diff = applyEgresoReport(
      reconcileCensus(current, snapshot, { reference: REFERENCE }),
      sources,
      current
    );
    const applied = applyCensusImportDiff(current, diff, ctx).record;
    const reread = migrateLegacyDataWithReport(applied, census).record;
    const movement = [...reread.discharges, ...reread.transfers][0];
    return { diff, applied, movement };
  };

  describe('official egreso calendar day from the source to the movement and back', () => {
    it.each([
      ['Friday 08:30, after the weekday 08:00 handoff', '06-11-2026 08:30', '2026-11-06'],
      ['Saturday 08:30, before the weekend 09:00 handoff', '07-11-2026 08:30', '2026-11-07'],
      ['Friday 23:50, before midnight', '06-11-2026 23:50', '2026-11-06'],
      ['Saturday 00:10, after midnight', '07-11-2026 00:10', '2026-11-07'],
    ])('files %s on the Friday census with its own date', (_label, fechaEgreso, calendarDay) => {
      const { diff, movement } = fileAndReread('2026-11-06', row(fechaEgreso));

      expect(diff.discharges).toEqual([
        expect.objectContaining({ correctedDay: '2026-11-06', correctedCalendarDay: calendarDay }),
      ]);
      expect(movement).toMatchObject({
        movementDate: calendarDay,
        movementDateSource: 'official',
        time: fechaEgreso.slice(11),
      });
    });

    it('keeps the weekday 08:00 handoff: 07:59 is the previous census, 08:00 its own', () => {
      expect(correctedStamp('10-11-2026 07:59')).toEqual({
        correctedDay: '2026-11-09',
        correctedTime: '07:59',
        correctedCalendarDay: '2026-11-10',
      });
      expect(correctedStamp('10-11-2026 08:00')).toEqual({
        correctedDay: '2026-11-10',
        correctedTime: '08:00',
        correctedCalendarDay: '2026-11-10',
      });
      const { movement } = fileAndReread('2026-11-09', row('10-11-2026 07:59', 'Traslado'));
      expect(movement).toMatchObject({ movementDate: '2026-11-10', time: '07:59' });
    });

    it.each([
      ['Z', '2026-11-06T13:30:00Z'],
      ['-03:00', '2026-11-06T10:30:00-03:00'],
      ['local Rapa Nui clock', '2026-11-06T08:30:00'],
    ])('reads an exact episode lookup with %s as Friday 08:30', (_label, dateDischarge) => {
      const lookupRow = reportRowFromLookup(
        {
          run: '12.345.678-5',
          encounterId: '91001',
          egreso: { dateDischarge, hasAdministrativeDischarge: true },
        },
        { patientName: 'Paciente Sintético', bedId: 'R2' }
      );
      expect(lookupRow).toMatchObject({
        correctedDay: '2026-11-06',
        correctedCalendarDay: '2026-11-06',
        correctedTime: '08:30',
      });
      const egreso = reportEgresoFromRow(lookupRow);
      expect(reportEgresoEntry(egreso).verification).toEqual(confirmedDischarges);
      const record = recordFor('2026-11-06');
      expect(buildTransfer(record.beds.R2, reportEgresoEntry(egreso), record, ctx)).toMatchObject({
        movementDate: '2026-11-06',
        movementDateSource: 'official',
      });
    });

    it('keeps the reconstructed date for entries and stored rows without an official calendar day', () => {
      const record = recordFor('2026-11-06');
      const legacyEntry = {
        ...reportEgresoEntry(reportEgresoFromRow(row('06-11-2026 08:30'))),
        correctedCalendarDay: undefined,
      };
      const built = buildDischarge(record.beds.R2, legacyEntry, record, ctx);
      expect(built.movementDate).toBe('2026-11-07');
      expect(built.movementDateSource).toBeUndefined();

      // A pre-fix import stored the census day; the read repair still applies to it.
      const stored = { ...built, movementDate: '2026-11-06' };
      const reread = migrateLegacyDataWithReport({ ...record, discharges: [stored] }, '2026-11-06');
      expect(reread.record.discharges[0].movementDate).toBe('2026-11-07');
    });

    it('still offers the newborn duplicate repair for a Friday 08:30 official departure', () => {
      const base = repairRecord();
      const friday = (movement: DischargeData): DischargeData => ({
        ...movement,
        movementDate: '2026-11-06',
        movementDateSource: 'official',
        time: '08:30',
      });
      const record = { ...base, date: '2026-11-06', discharges: base.discharges.map(friday) };
      expect(planClinicalCribDischargeRepairs(record)).toEqual([
        expect.objectContaining({ duplicate: expect.objectContaining({ id: 'sparse-rn' }) }),
      ]);
    });

    it('ignores an official calendar day that is impossible or outside its census shift', () => {
      const legacy = {
        ...row('06-11-2026 08:30'),
        correctedDay: '2026-11-06',
        correctedTime: '08:30',
      };
      // Sunday 8 is outside Friday's census at 08:30; 31 November does not exist. Both rows read
      // exactly like a row without a calendar day, as on main.
      for (const correctedCalendarDay of ['2026-11-08', '2026-11-31']) {
        expect(correctedStamp('', '2026-11-06', '08:30', correctedCalendarDay)).toEqual({
          correctedDay: '2026-11-06',
          correctedTime: '08:30',
        });
        expect(reportClinicalStamp({ ...legacy, correctedCalendarDay })).toEqual(
          reportClinicalStamp(legacy)
        );
      }
      expect(reportClinicalStamp(legacy)).toEqual({
        iso: '2026-11-06',
        calendarIso: '2026-11-06',
        hhmm: '08:30',
      });
    });

    it('orders two rows of one episode by calendar day and time, whichever comes first', () => {
      const friday = row('06-11-2026 08:30');
      const saturday = row('07-11-2026 08:30');
      for (const rows of [
        [friday, saturday],
        [saturday, friday],
      ]) {
        expect(latestReportRowsByEpisode(rows).get('91001')).toBe(saturday);
        expect(fileAndReread('2026-11-06', ...rows).movement).toMatchObject({
          movementDate: '2026-11-07',
          movementDateSource: 'official',
        });
      }
    });

    it('compares the admission on the official calendar day and keeps the history choice', () => {
      const friday = correctedStamp('06-11-2026 08:30');
      expect(
        reportPredatesAdmission(
          { iso: friday.correctedDay!, hhmm: friday.correctedTime!, calendarIso: '2026-11-06' },
          { admissionDate: '2026-11-06', admissionTime: '12:00' }
        )
      ).toBe(true);

      const late = row('04-11-2026 21:30');
      const early = {
        ...row('05-11-2026 00:30'),
        ...correctedStamp('05-11-2026 00:30'),
      };
      expect(reportClinicalStamp(early)).toEqual({
        iso: '2026-11-04',
        calendarIso: '2026-11-05',
        hhmm: '00:30',
      });
      // The history keeps main's choice between rows; the calendar day only breaks its ties.
      expect(latestReportRowsByEpisode([late, early]).get('91001')).toBe(late);
    });
  });
});

describe('egresoReportClockCompatibility', () => {
  const row: EgresoReportRow = {
    run: '11.111.111-1',
    patientName: 'Paciente Sintético',
    bedLabel: 'R2',
    servicio: 'Área Médico Quirúrgica',
    edad: '40 años',
    destino: 'Domicilio',
    motivo: 'Alta hospitalaria',
    fechaEgreso: '13-08-2026 08:30',
  };
  const morningReport = `
1.RUN:
1 1 1 1 1 1 1 1 - 1
24 INGRESO 1 2 - 0 0 1 2 - 0 8 - 2 6 Área Médico Quirúrgico Cuidados Medios 4 0 4
29 EGRESO 0 8 - 3 0 1 3 - 0 8 - 2 6 Domicilio 4 0 4
`;

  describe('unzoned administrative report clock', () => {
    it.each(['13-08-2026 08:30', '13-08-2026 10:30'])(
      'confirms the same official episode clock when the bulk cell says %s',
      async fechaEgreso => {
        const lookupEgresos = vi
          .fn()
          .mockResolvedValue([{ run: row.run, encounterId: '880001', egreso: { id: 880001 } }]);
        const result = await enrichReportOnlyDischarges([{ ...row, fechaEgreso }], '2026-08-13', {
          lookupEgresos,
          fetchStatisticalDischarge: vi.fn().mockResolvedValue({ base64: 'cGRm' }),
          extractText: vi.fn().mockResolvedValue(morningReport),
        });

        expect(lookupEgresos).toHaveBeenCalledWith([
          { run: row.run, encounterId: '', dischargeDay: '2026-08-13' },
        ]);
        expect(result[0]).toMatchObject({
          fechaEgreso,
          encounterId: '880001',
          exactEpisodeVerification: 'verified',
          correctedDay: '2026-08-13',
          correctedTime: '08:30',
        });
      }
    );

    it('does not confirm an ambiguous bulk clock without exact episode evidence', async () => {
      const result = await enrichReportOnlyDischarges([row], '2026-08-13', {
        lookupEgresos: vi.fn().mockResolvedValue([]),
        fetchStatisticalDischarge: vi.fn(),
      });

      expect(result).toEqual([{ ...row, exactEpisodeVerification: 'unverified' }]);
    });

    it('does not use the additional candidate day to select another discharge at a different time', async () => {
      const result = await enrichReportOnlyDischarges([row], '2026-08-13', {
        lookupEgresos: vi
          .fn()
          .mockResolvedValue([{ run: row.run, encounterId: '880002', egreso: { id: 880002 } }]),
        fetchStatisticalDischarge: vi.fn().mockResolvedValue({ base64: 'cGRm' }),
        extractText: vi
          .fn()
          .mockResolvedValue(morningReport.replace('29 EGRESO 0 8 - 3 0', '29 EGRESO 1 3 - 3 0')),
      });

      expect(result).toEqual([{ ...row, exactEpisodeVerification: 'unverified' }]);
    });
  });
});
