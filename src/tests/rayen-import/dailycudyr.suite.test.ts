import {
  currentDay,
  historicalDay,
  now,
  parsedSource,
  patient,
} from './dailyCudyrRecovery.fixtures';
import { runClinicalFill } from './support/batchClinicalFill';
import type { ClinicalFillDeps } from './support/batchClinicalFill';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { EMPTY_PATIENT } from '@/constants/patient';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type {
  CensusImportDiff,
  DischargeEntry,
} from '@/features/rayen-import/contracts/censusImportDiff';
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
import { resolveClinicalStageResult } from '@/features/rayen-import/domain/clinicalStageResolution';
import { reportPredatesAdmission } from '@/features/rayen-import/domain/egresoReportPolicy';
import { createDailyCudyrRecoveryReader } from '@/features/rayen-import/workflow/dailyCudyrRecoveryReader';
import { replanRayenStructure } from '@/features/rayen-import/workflow/replanRayenStructure';
import { migrateLegacyDataWithReport } from '@/services/repositories/dataMigration';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import {
  calendarDateForMovement,
  recoverImportedMovementCalendarDate,
} from '@/utils/movementCalendarDate';
import { describe, expect, it, vi } from 'vitest';

describe('dailyCudyrRecoveryRetry', () => {
  describe('retry of an inconclusive documentary CUDYR read', () => {
    it('keeps the discharged episode pending and retries only CUDYR before proposing a recovered value', async () => {
      const previous = historicalDay();
      const current = currentDay();
      current.beds = {};
      const missing = parsedSource();
      missing.report.patients = [];
      const capture = vi.fn().mockResolvedValueOnce(missing).mockResolvedValueOnce(parsedSource());
      const recoverMissingCudyr = createDailyCudyrRecoveryReader({
        signal: new AbortController().signal,
        now,
        loadDay: async date => (date === previous.date ? previous : null),
        capture,
      });
      const episode = patient().clinicalEpisodeId;
      const applyHistoricalCudyrBatch = vi
        .fn<NonNullable<ClinicalFillDeps['applyHistoricalCudyrBatch']>>()
        .mockImplementation(async (_date, items) =>
          items.map(item => ({
            clinicalEpisodeId: item.clinicalEpisodeId,
            persisted: true,
            changed: true,
          }))
        );
      const deps: ClinicalFillDeps = {
        recoverMissingCudyr,
        fetchCudyrCategories: vi.fn().mockResolvedValue({
          source: 'gestion_camas',
          historyAvailable: true,
          observedEpisodeIds: [],
          metadataStatus: 'complete',
          items: [],
        }),
        fetchDeviceReport: vi.fn(),
        extractDeviceItems: vi.fn(),
        fetchHistoryScales: vi.fn(),
        fetchScalesForms: vi.fn(),
        applyPatch: vi.fn(),
        historicalCudyrEpisodeIds: [episode],
        pendingReads: { [episode]: ['cudyr'] },
        applyHistoricalCudyrBatch,
        now,
        createId: () => 'synthetic-recovery-retry',
      };
      const failed = await runClinicalFill(current, current.date, deps);
      expect(failed.errors).toEqual([
        expect.objectContaining({
          clinicalEpisodeId: episode,
          source: 'cudyr',
          reason: 'source_unavailable',
        }),
      ]);
      expect(applyHistoricalCudyrBatch).not.toHaveBeenCalled();
      expect(deps.applyPatch).not.toHaveBeenCalled();
      const stage = resolveClinicalStageResult(
        current,
        current,
        undefined,
        failed,
        false,
        [],
        [episode]
      );
      expect(stage.status).toBe('partial');
      if (stage.status === 'complete' || !stage.retry) throw new Error('Missing CUDYR retry');
      expect(stage.retry.pendingClinicalEpisodeIds).toEqual([]);
      expect(stage.retry.pendingHistoricalCudyrEpisodeIds).toEqual([episode]);
      const recovered = await runClinicalFill(current, current.date, {
        ...deps,
        allowedClinicalEpisodeIds: stage.retry.pendingClinicalEpisodeIds,
        historicalCudyrEpisodeIds: stage.retry.pendingHistoricalCudyrEpisodeIds,
        pendingReads: stage.retry.pendingReads,
      });
      expect(recovered.errors).toEqual([]);
      expect(applyHistoricalCudyrBatch).toHaveBeenCalledExactlyOnceWith(previous.date, [
        {
          clinicalEpisodeId: episode,
          cudyr: expect.objectContaining({ category: 'C2', recordedDate: previous.date }),
        },
      ]);
      expect(capture).toHaveBeenCalledTimes(2);
      expect(deps.fetchCudyrCategories).toHaveBeenCalledTimes(2);
      expect(deps.fetchDeviceReport).not.toHaveBeenCalled();
      expect(deps.fetchHistoryScales).not.toHaveBeenCalled();
      expect(deps.fetchScalesForms).not.toHaveBeenCalled();
      expect(deps.applyPatch).not.toHaveBeenCalled();
      expect(current.discharges).toEqual(currentDay().discharges);
      expect(
        resolveClinicalStageResult(current, current, undefined, recovered, false, [], [episode])
          .status
      ).toBe('complete');
    });
  });
});

describe('dischargeAdmissionCalendarOrder', () => {
  describe('official discharge chronology compares calendar dates, not census labels', () => {
    it.each([
      [
        'daytime admission before following midnight',
        '2026-08-15',
        '00:19',
        '2026-08-15',
        '10:00',
        false,
      ],
      [
        'midnight admission before later midnight discharge',
        '2026-08-15',
        '00:19',
        '2026-08-16',
        '00:10',
        false,
      ],
      [
        'genuinely earlier discharge on same calendar night',
        '2026-08-15',
        '00:19',
        '2026-08-16',
        '00:30',
        true,
      ],
      ['readmission the following day', '2026-08-15', '18:30', '2026-08-16', '10:00', true],
      [
        'daytime discharge before same-day admission',
        '2026-08-15',
        '10:00',
        '2026-08-15',
        '11:00',
        true,
      ],
      ['month rollover', '2026-08-31', '01:00', '2026-09-01', '00:30', false],
      ['year rollover', '2026-12-31', '01:00', '2027-01-01', '01:30', true],
      ['before old handoff boundary', '2026-10-09', '08:59', '2026-10-10', '08:30', false],
      ['at old handoff boundary', '2026-10-09', '09:00', '2026-10-10', '08:30', true],
      ['before new handoff boundary', '2026-10-12', '07:59', '2026-10-13', '07:30', false],
      ['at new handoff boundary', '2026-10-12', '08:00', '2026-10-13', '07:30', true],
    ])('%s', (_label, iso, hhmm, admissionDate, admissionTime, expected) => {
      expect(reportPredatesAdmission({ iso, hhmm }, { admissionDate, admissionTime })).toBe(
        expected
      );
    });
  });
});

describe('dischargeCalendarDate', () => {
  const censusDate = '2026-10-09';
  const entry: DischargeEntry = {
    bedId: 'H4C2',
    rut: '11.111.111-1',
    patientName: 'Paciente Sintético',
    kind: 'alta',
    status: 'Vivo',
    reason: 'administrative-discharge',
    correctedDay: censusDate,
    correctedTime: '01:42',
  };
  const context = {
    idFactory: () => 'synthetic-discharge',
    now: new Date('2026-10-10T13:38:00Z'),
    syncRunId: 'synthetic-run',
  };

  describe('discharge calendar date versus nursing census', () => {
    it.each([
      ['2026-10-09', '08:59', '2026-10-10'],
      ['2026-10-09', '09:00', '2026-10-09'],
      ['2026-10-12', '07:59', '2026-10-13'],
      ['2026-10-12', '08:00', '2026-10-12'],
      ['2026-08-31', '01:42', '2026-09-01'],
      ['2026-12-31', '01:42', '2027-01-01'],
      ['2026-10-09', '99:99', '2026-10-09'],
    ])('uses the shift boundary for %s at %s', (day, time, expected) => {
      expect(calendarDateForMovement(day, time)).toBe(expected);
    });

    it('preserves explicit manual calendar dates and already-correct imported dates', () => {
      const manual = DataFactory.createMockDischarge({
        movementDate: censusDate,
        time: '01:42',
        movementProvenance: {
          source: 'manual',
          lineageId: 'manual',
          classifiedAt: context.now.toISOString(),
        },
      });
      expect(recoverImportedMovementCalendarDate(manual, censusDate)).toBe(manual);
      const corrected = {
        ...manual,
        movementDate: '2026-10-10',
        movementProvenance: {
          source: 'gestion_camas' as const,
          lineageId: 'imported',
          classifiedAt: context.now.toISOString(),
          syncRunId: context.syncRunId,
        },
      };
      expect(recoverImportedMovementCalendarDate(corrected, censusDate)).toBe(corrected);
    });
    it.each(['alta', 'traslado'] as const)(
      'files %s in D with the actual D+1 calendar date',
      kind => {
        const record = DataFactory.createMockDailyRecord(censusDate);
        const patient = DataFactory.createMockPatient();
        const result =
          kind === 'alta'
            ? buildDischarge(patient, entry, record, context)
            : buildTransfer(patient, { ...entry, kind }, record, context);
        expect(record.date).toBe(censusDate);
        expect(result.movementDate).toBe('2026-10-10');
        expect(result.time).toBe('01:42');
        expect(result.movementProvenance?.classifiedAt).toBe(context.now.toISOString());
      }
    );

    it('repairs imported legacy dates on read without changing the stored source or census day', () => {
      const discharge = DataFactory.createMockDischarge({
        movementDate: censusDate,
        time: '01:42',
        movementProvenance: {
          source: 'gestion_camas',
          lineageId: 'synthetic-discharge',
          classifiedAt: context.now.toISOString(),
          syncRunId: context.syncRunId,
        },
      });
      const record = DataFactory.createMockDailyRecord(censusDate, { discharges: [discharge] });
      const result = migrateLegacyDataWithReport(record, censusDate);
      expect(result.record.discharges[0].movementDate).toBe('2026-10-10');
      expect(result.record.discharges[0].time).toBe('01:42');
      expect(result.record.date).toBe(censusDate);
      expect(record.discharges[0].movementDate).toBe(censusDate);
      expect(migrateLegacyDataWithReport(result.record, censusDate).record.discharges[0]).toEqual(
        result.record.discharges[0]
      );
    });
  });
});

describe('dischargeIdentityGuard', () => {
  const legacyPatient = (admissionTime: string): PatientData => ({
    ...EMPTY_PATIENT,
    bedId: 'NEO1',
    patientName: 'Paciente Legado',
    rut: '11.111.111-1',
    clinicalEpisodeId: undefined,
    admissionDate: '2026-07-23',
    admissionTime,
  });

  const recordWith = (patient: PatientData): DailyRecord => ({
    date: '2026-07-24',
    beds: { NEO1: patient },
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });

  const discharge = (): DischargeEntry => ({
    bedId: 'NEO1',
    rut: '11.111.111-1',
    patientName: 'Paciente Legado',
    kind: 'alta',
    status: 'Vivo',
    reason: 'administrative-discharge',
    encounterId: 'rayen-episode',
    expectedOccupant: {
      rut: '11.111.111-1',
      admissionDate: '2026-07-23',
      admissionTime: '13:20',
    },
  });

  const diffWith = (entry: DischargeEntry): CensusImportDiff => ({
    admissions: [],
    updates: [],
    moves: [],
    discharges: [entry],
    pendingAdministrativeDischarges: [],
    conflicts: [],
    unchangedCount: 0,
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 1,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 0,
    },
  });

  const apply = (patient: PatientData, entry: DischargeEntry = discharge()) =>
    applyCensusImportDiff(recordWith(patient), diffWith(entry), {
      idFactory: () => 'movement-id',
      now: new Date(2026, 6, 24),
      syncRunId: 'sync-run',
    });

  describe('discharge occupant identity guard', () => {
    it('accepts a legacy occupant whose previewed RUN and admission stamp still match', () => {
      const result = apply(legacyPatient('13:20'));

      expect(result.skipped).toHaveLength(0);
      expect(result.applied.discharges).toBe(1);
      expect(result.record.beds.NEO1).toEqual(createEmptyPatient('NEO1'));
    });

    it('rejects a same-RUN legacy readmission with a different admission stamp', () => {
      const changed = legacyPatient('18:45');
      const result = apply(changed);

      expect(result.record.beds.NEO1).toEqual(changed);
      expect(result.applied.discharges).toBe(0);
      expect(result.skipped).toEqual([
        {
          kind: 'discharge',
          bedId: 'NEO1',
          reason: 'La cama ahora corresponde a otro paciente.',
        },
      ]);
    });

    it('explains when a same-RUN discharge lacks the preview admission stamp', () => {
      const entry = {
        ...discharge(),
        expectedOccupant: {
          rut: '11.111.111-1',
          admissionDate: '2026-07-23',
        },
      };
      const result = apply(legacyPatient('13:20'), entry);

      expect(result.record.beds.NEO1).toBeDefined();
      expect(result.applied.discharges).toBe(0);
      expect(result.skipped).toEqual([
        {
          kind: 'discharge',
          bedId: 'NEO1',
          reason: 'No se pudo confirmar la identidad del ocupante (falta el sello de ingreso).',
        },
      ]);
    });

    it('rejects an unidentified occupant even when the admission stamp matches', () => {
      const unidentified = { ...legacyPatient('13:20'), rut: '' };
      const entry = {
        ...discharge(),
        rut: '',
        expectedOccupant: {
          rut: '',
          admissionDate: '2026-07-23',
          admissionTime: '13:20',
        },
      };
      const result = apply(unidentified, entry);

      expect(result.record.beds.NEO1).toEqual(unidentified);
      expect(result.applied.discharges).toBe(0);
      expect(result.skipped).toEqual([
        {
          kind: 'discharge',
          bedId: 'NEO1',
          reason: 'La cama ahora corresponde a otro paciente.',
        },
      ]);
    });
  });
});

describe('dischargeIdentityInvariantMatrix', () => {
  const BED_ID = 'H4C1';
  const OCCUPANT_RUN = '11.111.111-1';
  const OCCUPANT_EPISODE = '1001';
  const INCOMING_EPISODE = '3001';

  const incoming: RayenEncounter = {
    encounterId: INCOMING_EPISODE,
    run: '33.333.333-3',
    firstGivenName: 'Nuevo',
    firstFamilyName: 'Ingreso',
    birthDate: '1980-01-01',
    administrativeSex: 'Hombre',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'H4',
    bed: 'C1',
    admissionDatetime: '2026-09-02T09:00:00-04:00',
    diagnosis: 'Neumonía',
  };

  const snapshot: RayenCensusSnapshot = {
    capturedAt: '2026-09-02T12:00:00-06:00',
    facilityId: 1342,
    encounters: [incoming],
    isComplete: true,
  };

  const makeRecord = (withEpisode: boolean): DailyRecord =>
    ({
      date: '2026-09-02',
      beds: {
        [BED_ID]: {
          ...EMPTY_PATIENT,
          bedId: BED_ID,
          patientName: 'Paciente Saliente',
          rut: OCCUPANT_RUN,
          clinicalEpisodeId: withEpisode ? OCCUPANT_EPISODE : undefined,
          admissionDate: '2026-08-30',
          admissionTime: '09:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated: '2026-09-02T10:00:00.000Z',
    }) as DailyRecord;

  const makeReportRow = (run: string, encounterId: string): EgresoReportRow => ({
    encounterId,
    run,
    patientName: 'Paciente Saliente',
    bedLabel: BED_ID,
    servicio: 'Medicina',
    edad: '60',
    destino: 'Domicilio',
    motivo: 'Alta hospitalaria',
    fechaEgreso: '02-09-2026 10:00',
  });

  const repository = {
    getForDate: vi.fn().mockResolvedValue(null),
    getAuthoritativeForDate: vi.fn().mockResolvedValue(null),
  } as unknown as DailyRecordRepositoryPort;

  interface IdentityScenario {
    name: string;
    withEpisode: boolean;
    reportRun: string;
    reportEpisode: string;
    shouldReplace: boolean;
  }

  const scenarios: IdentityScenario[] = [
    {
      name: 'ocupante normal con RUN y episodio coincidentes',
      withEpisode: true,
      reportRun: OCCUPANT_RUN,
      reportEpisode: OCCUPANT_EPISODE,
      shouldReplace: true,
    },
    {
      name: 'ocupante normal con RUN desactualizado pero episodio exacto',
      withEpisode: true,
      reportRun: '22.222.222-2',
      reportEpisode: OCCUPANT_EPISODE,
      shouldReplace: true,
    },
    {
      name: 'mismo RUN pero episodio de otra hospitalización',
      withEpisode: true,
      reportRun: OCCUPANT_RUN,
      reportEpisode: 'otro-episodio',
      shouldReplace: false,
    },
    {
      name: 'reporte sin RUN pero con episodio exacto',
      withEpisode: true,
      reportRun: '',
      reportEpisode: OCCUPANT_EPISODE,
      shouldReplace: true,
    },
    {
      name: 'ocupante manual con RUN y sello de ingreso verificables',
      withEpisode: false,
      reportRun: OCCUPANT_RUN,
      reportEpisode: '',
      shouldReplace: true,
    },
    {
      name: 'ocupante manual con RUN diferente en el reporte',
      withEpisode: false,
      reportRun: '22.222.222-2',
      reportEpisode: '',
      shouldReplace: false,
    },
    {
      name: 'ocupante manual con reporte sin RUN',
      withEpisode: false,
      reportRun: '',
      reportEpisode: '',
      shouldReplace: false,
    },
  ];

  describe('invariantes de identidad entre vista previa y aplicación de egresos Rayen', () => {
    it.each(scenarios)('$name', async scenario => {
      const current = makeRecord(scenario.withEpisode);
      const diff = await replanRayenStructure(
        current,
        {
          sourceSnapshot: snapshot,
          egresoRows: [makeReportRow(scenario.reportRun, scenario.reportEpisode)],
          reportDate: '2026-09-02',
          isHistoricalDay: false,
          invalidEpisodeIds: new Set<string>(),
        },
        {
          dailyRecord: repository,
          isAdmin: false,
          fetchPatientFlowReport: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
          fetchStatisticalDischarge: vi
            .fn()
            .mockResolvedValue({ base64: '', error: 'unavailable' }),
          lookupEgresos: vi.fn().mockResolvedValue([]),
        }
      );

      const previewReplacesOccupant = diff.admissions.some(
        admission =>
          admission.bedId === BED_ID && admission.patient.clinicalEpisodeId === INCOMING_EPISODE
      );
      const applied = applyCensusImportDiff(current, diff, {
        idFactory: (() => {
          let sequence = 0;
          return () => `identity-matrix-${++sequence}`;
        })(),
        now: new Date('2026-09-02T15:00:00'),
        syncRunId: 'identity-invariant-matrix',
      });
      const applyReplacesOccupant =
        applied.record.beds[BED_ID]?.clinicalEpisodeId === INCOMING_EPISODE;
      const previewedDischargeMovements =
        diff.discharges.length + (diff.reportEgresos?.length ?? 0);

      expect(previewReplacesOccupant).toBe(scenario.shouldReplace);
      expect(applyReplacesOccupant).toBe(previewReplacesOccupant);
      expect(applied.applied.admissions).toBe(diff.admissions.length);
      expect(applied.applied.discharges).toBe(previewedDischargeMovements);

      if (scenario.shouldReplace) {
        expect(diff.discharges).toEqual([
          expect.objectContaining({
            bedId: BED_ID,
            rut: OCCUPANT_RUN,
            encounterId: scenario.withEpisode ? OCCUPANT_EPISODE : '',
            expectedOccupant: expect.objectContaining({
              clinicalEpisodeId: scenario.withEpisode ? OCCUPANT_EPISODE : undefined,
              rut: OCCUPANT_RUN,
              admissionDate: '2026-08-30',
              admissionTime: '09:00',
            }),
          }),
        ]);
        expect(applied.record.discharges).toEqual([
          expect.objectContaining({
            bedId: BED_ID,
            rut: OCCUPANT_RUN,
            clinicalEpisodeId: scenario.withEpisode ? OCCUPANT_EPISODE : undefined,
          }),
        ]);
      } else {
        expect(diff.conflicts).not.toHaveLength(0);
        expect(applied.record.beds[BED_ID]).toEqual(current.beds[BED_ID]);
      }
    });
  });
});
