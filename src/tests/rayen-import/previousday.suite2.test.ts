import { historicalRecord, motherAndNewbornDiff } from './previousDayAdmissionCorrections.fixtures';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import type { ApplyContext } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import { clinicalAdmissionDay } from '@/features/rayen-import/domain/censusDayPolicy';
import { createDischargedEncounterMatcher } from '@/features/rayen-import/domain/censusDischargeHistory';
import { filterRecordedOutcomeActions } from '@/features/rayen-import/domain/filterRecordedOutcomeActions';
import { historicalEncounterFromLocal } from '@/features/rayen-import/domain/historicalEncounterFromLocal';
import { verifyPreviousDayAdmissionPlacements } from '@/features/rayen-import/workflow/previousDayCorrections';
import {
  blockedPrincipalMoveConflict,
  feasiblePrincipalMoveSourceBedIds,
  finalizeAdmissionsAgainstAcceptedMoves,
} from '@/features/rayen-import/domain/principalBedMovePlan';
import { planRayenCensusImport } from '@/features/rayen-import/importRayenCensusUseCase';
import {
  extractTime,
  rayenToPatientData,
} from '@/features/rayen-import/mapping/rayenToPatientData';
import { DailyRecordSchema } from '@/schemas/zod/dailyRecord';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { resolveClinicalDayForDateTime } from '@/utils/clinicalDayAdmissionUtils';
import { describe, expect, it, vi } from 'vitest';

describe('previousDayLocalBedEvidence', () => {
  describe('previous-day local bed evidence', () => {
    it('maps local sex to Rayen labels without guessing indeterminate values', () => {
      const patient = motherAndNewbornDiff.admissions[0].patient;

      expect(historicalEncounterFromLocal({ ...patient, biologicalSex: 'Femenino' })).toMatchObject(
        {
          administrativeSex: 'Mujer',
          gender: 'Femenina',
        }
      );
      expect(
        historicalEncounterFromLocal({ ...patient, biologicalSex: 'Masculino' })
      ).toMatchObject({
        administrativeSex: 'Hombre',
        gender: 'Masculino',
      });
      expect(
        historicalEncounterFromLocal({ ...patient, biologicalSex: 'Indeterminado' })
      ).toMatchObject({ administrativeSex: undefined, gender: undefined });
    });

    it('uses the already-recorded mother before requesting a patient-flow PDF', async () => {
      const admission = motherAndNewbornDiff.admissions[0];
      const mother = {
        ...admission.patient,
        admissionDate: '2026-07-25',
        admissionTime: '18:00',
        clinicalCrib: undefined,
      };
      const updateDiff: CensusImportDiff = {
        ...motherAndNewbornDiff,
        admissions: [],
        updates: [
          {
            bedId: 'H4C1',
            rut: mother.rut,
            patientName: mother.patientName,
            patient: mother,
            changes: [
              { field: 'clinicalCrib', from: undefined, to: admission.patient.clinicalCrib },
            ],
            source: admission.source,
          },
        ],
        summary: { ...motherAndNewbornDiff.summary, admissions: 0, updates: 1 },
      };
      const previousDayRecord: DailyRecord = {
        ...historicalRecord,
        beds: { H4C1: mother },
      };
      const fetchReport = vi.fn();

      const verified = await verifyPreviousDayAdmissionPlacements(updateDiff, '2026-07-26', {
        fetchReport,
        loadHistoricalRecord: async day => (day === '2026-07-25' ? previousDayRecord : null),
      });

      expect(fetchReport).not.toHaveBeenCalled();
      expect(verified.conflicts).toEqual([]);
      expect(verified.previousDayAdmissionCandidates).toEqual([
        expect.objectContaining({
          bedId: 'H4C1',
          source: expect.objectContaining({
            encounterId: '143100',
            verifiedBedPlacement: expect.objectContaining({
              source: 'local-census-history',
              bedId: 'H4C1',
            }),
          }),
        }),
      ]);
    });

    it('defers placement when a matching episode comes from a different census date', async () => {
      const verified = await verifyPreviousDayAdmissionPlacements(
        motherAndNewbornDiff,
        '2026-07-26',
        {
          fetchReport: vi.fn(),
          loadHistoricalRecord: async () => ({
            ...historicalRecord,
            date: '2026-07-24',
            beds: { H4C1: motherAndNewbornDiff.admissions[0].patient },
          }),
        }
      );
      expect(verified.admissions[0].source?.verifiedBedPlacement).toBeUndefined();
      expect(verified.deferredHistoricalAdmissionBedIds).toContain('H4C1');
    });

    it('falls back to the official report when the historical census cannot be read', async () => {
      const admission = motherAndNewbornDiff.admissions[0];
      const fetchReport = vi.fn().mockResolvedValue({ base64: 'AQ==' });

      const verified = await verifyPreviousDayAdmissionPlacements(
        motherAndNewbornDiff,
        '2026-07-26',
        {
          fetchReport,
          extractText: async () =>
            [
              `Paciente: Miduc Tuki RUN: ${admission.source?.run}`,
              '26/07/2026 03:27:00 Servicio Habitación 4 Básica H4C1',
            ].join('\n'),
          loadHistoricalRecord: async () => {
            throw new Error('offline cache');
          },
        }
      );

      expect(fetchReport).toHaveBeenCalledWith(admission.source?.encounterId);
      expect(verified.conflicts).toEqual([]);
      expect(verified.admissions[0].source?.verifiedBedPlacement).toEqual(
        expect.objectContaining({ source: 'patient-flow-report', bedId: 'H4C1' })
      );
    });

    it('does not reuse a historical bed from another episode of the same patient', async () => {
      const admission = motherAndNewbornDiff.admissions[0];
      const previousEpisodeRecord: DailyRecord = {
        ...historicalRecord,
        beds: {
          H4C1: {
            ...admission.patient,
            clinicalCrib: undefined,
            clinicalEpisodeId: '142999',
          },
        },
      };
      const fetchReport = vi.fn().mockResolvedValue({ base64: 'AQ==' });

      const verified = await verifyPreviousDayAdmissionPlacements(
        motherAndNewbornDiff,
        '2026-07-26',
        {
          fetchReport,
          extractText: async () =>
            [
              `Paciente: Miduc Tuki RUN: ${admission.source?.run}`,
              '26/07/2026 03:27:00 Servicio Habitación 4 Básica H4C1',
            ].join('\n'),
          loadHistoricalRecord: async () => previousEpisodeRecord,
        }
      );

      expect(fetchReport).toHaveBeenCalledOnce();
      expect(verified.conflicts).toEqual([]);
      expect(verified.admissions[0].source?.verifiedBedPlacement?.source).toBe(
        'patient-flow-report'
      );
    });
  });
});

describe('principalBedMovePlan', () => {
  const REFERENCE = new Date('2026-07-24T12:00:00-06:00');
  const encounter = (overrides: Partial<RayenEncounter> = {}): RayenEncounter => ({
    encounterId: '142040',
    run: '111111111',
    firstGivenName: 'Paciente',
    firstFamilyName: 'Anterior',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'Neo 1',
    bed: 'Neo1',
    admissionDatetime: '2026-07-23T13:21:41-06:00',
    ...overrides,
  });
  const patientAt = (source: RayenEncounter, bedId: string): PatientData => ({
    ...rayenToPatientData(source, REFERENCE).patient,
    bedId,
  });
  const recordWith = (beds: Record<string, PatientData>): DailyRecord => ({
    date: '2026-07-24',
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });

  describe('principal bed move planning', () => {
    it('rejects an admission when the expected source-bed move was not accepted', () => {
      const source = encounter({ encounterId: '142099', run: '222222222' });
      const patient = patientAt(source, 'NEO1');
      const current = recordWith({ NEO1: patientAt(encounter(), 'NEO1') });
      const admission = { bedId: 'NEO1', patient, isCma: false, source };

      expect(finalizeAdmissionsAgainstAcceptedMoves(current, [admission], [])).toMatchObject({
        admissions: [],
        conflicts: [{ bedId: 'NEO1', code: 'occupied-local-bed' }],
      });
      expect(
        finalizeAdmissionsAgainstAcceptedMoves(
          current,
          [admission],
          [
            {
              fromBedId: 'NEO1',
              toBedId: 'H2C2',
              rut: '111111111',
              patientName: 'Paciente Anterior',
              source: encounter(),
            },
          ]
        ).admissions
      ).toEqual([admission]);
    });

    const occupied = { NEO1: patientAt(encounter(), 'NEO1'), H2C2: patientAt(encounter(), 'H2C2') };
    it('supports a chain ending in a free bed and a closed swap', () => {
      expect(
        feasiblePrincipalMoveSourceBedIds(
          [
            { sourceBedId: 'NEO1', targetBedId: 'H2C2' },
            { sourceBedId: 'H2C2', targetBedId: 'H2C1' },
          ],
          occupied
        )
      ).toEqual(new Set(['NEO1', 'H2C2']));
      expect(
        feasiblePrincipalMoveSourceBedIds(
          [
            { sourceBedId: 'NEO1', targetBedId: 'H2C2' },
            { sourceBedId: 'H2C2', targetBedId: 'NEO1' },
          ],
          occupied
        )
      ).toEqual(new Set(['NEO1', 'H2C2']));
    });

    it('rejects a blocked chain and duplicate destination claims', () => {
      expect(
        feasiblePrincipalMoveSourceBedIds(
          [
            { sourceBedId: 'NEO1', targetBedId: 'H2C2' },
            { sourceBedId: 'H2C2', targetBedId: 'H2C1' },
          ],
          { ...occupied, H2C1: patientAt(encounter(), 'H2C1') }
        )
      ).toEqual(new Set());
      expect(
        feasiblePrincipalMoveSourceBedIds(
          [
            { sourceBedId: 'NEO1', targetBedId: 'H2C2' },
            { sourceBedId: 'H2C1', targetBedId: 'H2C2' },
          ],
          { NEO1: occupied.NEO1, H2C1: patientAt(encounter(), 'H2C1') }
        )
      ).toEqual(new Set());
    });

    it('keeps a duplicate-target move visible even when the target bed is free', () => {
      const source = encounter();
      const movingPatient = patientAt(source, 'NEO1');

      expect(
        blockedPrincipalMoveConflict(
          recordWith({ NEO1: movingPatient }),
          'NEO1',
          'H2C2',
          movingPatient,
          source
        )
      ).toMatchObject({
        bedId: 'H2C2',
        code: 'principal-bed-collision',
        blockedMove: { fromBedId: 'NEO1', toBedId: 'H2C2' },
      });
    });
  });
});

describe('producedRecordValidity', () => {
  // Past dates so no future-date business rule can interfere with the structural check.
  const REFERENCE = new Date('2020-06-01T12:00:00-06:00');
  const NOW = new Date(2020, 5, 1, 15, 30, 0);

  const makeCtx = (): ApplyContext => {
    let n = 0;
    return { idFactory: () => `id-${++n}`, now: NOW, syncRunId: 'validity-run' };
  };

  const makeRecord = (beds: Record<string, PatientData>): DailyRecord => ({
    date: '2020-06-01',
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '2020-06-01T08:00:00.000Z',
    dateTimestamp: new Date(2020, 5, 1).getTime(),
    activeExtraBeds: [],
  });

  const enc = (overrides: Partial<RayenEncounter> = {}): RayenEncounter => ({
    encounterId: 'E1',
    run: '100001314',
    firstGivenName: 'Ana',
    firstFamilyName: 'Perez',
    birthDate: '1980-01-01',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'H1',
    bed: 'C2',
    admissionDatetime: '2020-05-01T10:00:00-06:00',
    diagnosis: 'Neumonía',
    ...overrides,
  });

  const seedBed = (encounter: RayenEncounter): [string, PatientData] => {
    const { patient, bedId } = rayenToPatientData(encounter, REFERENCE);
    return [bedId ?? '', patient];
  };

  describe('produced DailyRecord validity (fix #2)', () => {
    it('a record produced by apply passes the HHR Zod schema and keeps dateTimestamp', () => {
      // Current census: patient A (general) + patient B (CMA bed R1).
      const encA = enc();
      const encB = enc({
        encounterId: 'ECMA',
        run: '10001226',
        firstGivenName: 'Ines',
        firstFamilyName: 'Leiva',
        service: 'Área quirúrgica indiferenciada',
        room: 'CMA R1',
        bed: 'CMAR1',
      });
      const [bedA, patA] = seedBed(encA);
      const [bedB, patB] = seedBed(encB);
      const current = makeRecord({ [bedA]: patA, [bedB]: patB });

      // Snapshot (complete): new admission C; B has a medical discharge (kept in bed,
      // pending administrative confirmation); A is absent from Ficha Médico. Only the
      // Gestión de Camas report below is allowed to vacate A's bed.
      const snapshot: RayenCensusSnapshot = {
        capturedAt: '2020-06-01T20:00:00-06:00',
        facilityId: 1342,
        isComplete: true,
        encounters: [
          enc({
            encounterId: 'C',
            run: '56333576',
            firstGivenName: 'Carlos',
            firstFamilyName: 'Vasquez',
            room: 'H2',
            bed: 'C1',
          }),
          { ...encB, hasMedicalDischarge: true },
        ],
      };

      const planned = planRayenCensusImport({ current, snapshot, reference: REFERENCE }).diff;
      const diff = applyEgresoReport(
        planned,
        [
          {
            run: encA.run,
            patientName: 'ANA PEREZ',
            bedLabel: bedA,
            servicio: encA.service ?? '',
            edad: '40',
            destino: 'Domicilio',
            motivo: 'Alta hospitalaria',
            fechaEgreso: '01-06-2020  15:30',
          },
        ],
        current
      );
      const { record, applied } = applyCensusImportDiff(current, diff, makeCtx());

      // Sanity on the scenario: C admitted, A administratively discharged, B kept in bed.
      expect(applied.admissions).toBe(1);
      expect(applied.discharges).toBe(1);
      expect(diff.summary.pendingAdministrativeDischarges).toBe(1);
      expect(record.discharges).toHaveLength(1);
      expect(record.beds[bedB]?.patientName).toBe(patB.patientName);

      // The real gate: the produced record must satisfy the HHR's own Zod schema.
      const result = DailyRecordSchema.safeParse(record);
      expect(result.error?.issues ?? []).toEqual([]);
      expect(result.success).toBe(true);

      // Firestore rule precondition must survive the transformation.
      expect(record.dateTimestamp).toBe(current.dateTimestamp);
    });
  });
});

describe('rayenAdmissionWallClock', () => {
  const encounter = (admissionDatetime?: string): RayenEncounter => ({
    encounterId: 'episode-synthetic',
    run: 'TEST-0001',
    firstGivenName: 'Caso',
    firstFamilyName: 'Sintético',
    admissionDatetime,
  });

  describe('admission wall clock across mapper and nursing-day policy', () => {
    it.each([
      ['2026-07-08T02:30:00Z', '2026-07-07', '20:30', '2026-07-07'],
      ['2026-07-08T02:30:00-03:00', '2026-07-07', '23:30', '2026-07-07'],
      ['2026-07-08T14:19:46-06:00', '2026-07-08', '14:19', '2026-07-08'],
      ['2026-07-08T14:19:46', '2026-07-08', '14:19', '2026-07-08'],
      ['08/07/2026 14:19', '2026-07-08', '14:19', '2026-07-08'],
      ['2026-07-08T08:30:00Z', '2026-07-08', '02:30', '2026-07-07'],
      ['2026-01-08T02:30:00Z', '2026-01-07', '21:30', '2026-01-07'],
    ])('maps %s without confusing calendar and clinical days', (raw, date, time, clinicalDay) => {
      const source = encounter(raw);
      const { patient } = rayenToPatientData(source);
      expect(patient.admissionDate).toBe(date);
      expect(patient.admissionTime).toBe(time);
      expect(extractTime(raw)).toBe(time);
      expect(clinicalAdmissionDay(source)).toBe(clinicalDay);
      expect(resolveClinicalDayForDateTime(patient.admissionDate, patient.admissionTime)).toBe(
        clinicalDay
      );
    });

    it.each([undefined, '', 'not-a-date', '2026-02-31T10:00:00Z'])(
      'does not persist an invalid admission: %s',
      raw => {
        const { patient } = rayenToPatientData(encounter(raw));
        expect(patient.admissionDate).toBe('');
        expect(patient.admissionTime).toBe('');
      }
    );

    it('does not invent an admission time from a date-only value', () => {
      const { patient } = rayenToPatientData(encounter('2026-07-08'));
      expect(patient.admissionDate).toBe('2026-07-08');
      expect(patient.admissionTime).toBe('');
    });

    it.each(['2026-07-08', '2026-07-08T00:00:00Z', '2026-07-08T00:00:00-03:00'])(
      'keeps birthDate %s as a calendar date',
      birthDate => {
        const { patient } = rayenToPatientData({ ...encounter('2026-07-08T02:30:00Z'), birthDate });
        expect(patient.birthDate).toBe('2026-07-08');
        expect(patient.admissionDate).toBe('2026-07-07');
      }
    );
  });

  describe('legacy outcome timestamp identity', () => {
    const source = encounter('2026-07-08T02:30:00Z');
    const record = asStoredDailyRecordShape({
      date: '2026-07-07',
      beds: {},
      transfers: [],
      cma: [],
      discharges: [
        {
          rut: source.run,
          originalData: {
            ...EMPTY_PATIENT,
            rut: source.run,
            admissionDate: '2026-07-07',
            admissionTime: '20:30',
          },
        },
      ],
    });

    it('recognizes a recorded local admission timestamp from UTC evidence', () => {
      expect(createDischargedEncounterMatcher(record)(source)).toBe(true);
      expect(createDischargedEncounterMatcher(record)(encounter('2026-07-08T03:30:00Z'))).toBe(
        false
      );
    });

    it('does not propose an already recorded outcome a second time', () => {
      const diff = {
        admissions: [],
        updates: [],
        moves: [],
        discharges: [{ rut: source.run, source }],
      } as unknown as CensusImportDiff;
      expect(filterRecordedOutcomeActions(record, diff).discharges).toEqual([]);
    });
  });
});
