import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { EgresoLookupTarget } from '@/features/rayen-import/contracts/egresoLookup';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import type { RayenCensusSnapshot } from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { resolveCensusSyncTarget } from '@/features/rayen-import/domain/historicalCensusSync';
import { prepareRayenStructuralPlan } from '@/features/rayen-import/workflow/prepareRayenStructuralPlan';
import { replanRayenStructure } from '@/features/rayen-import/workflow/replanRayenStructure';
import {
  resolveSyncReportRequest,
  syncReportRange,
  toIsoReportDate,
} from '@/features/rayen-import/workflow/reportDateHelpers';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { describe, expect, it, vi } from 'vitest';

describe('replanRayenStructureMotherCrib', () => {
  // Regresión a nivel de pipeline del caso vivo del 02-09 (H5C1): Rayen registra al
  // RN bajo el RUN de la madre, el informe de Gestión de Camas trae dos filas con el
  // mismo RUN (vinculación ambigua → 'unverified') y el egreso real nace después, en
  // el lookup exacto por episodio. Un test unitario de la elegibilidad no puede ver
  // ese orden: aquí se ejecuta el pipeline completo con las dependencias simuladas.

  const RUN = '10.000.116-0';

  const motherWithCrib = (): DailyRecord['beds'][string] => ({
    ...EMPTY_PATIENT,
    bedId: 'H5C1',
    patientName: 'Torol Corivama Vovipevi Linava',
    rut: RUN,
    clinicalEpisodeId: '1001',
    admissionDate: '2026-08-31',
    admissionTime: '10:00',
    clinicalCrib: {
      ...EMPTY_PATIENT,
      bedId: 'H5C1',
      bedMode: 'Cuna',
      patientName: 'Rn De Torol Vovipevi Linava',
      rut: RUN,
      clinicalEpisodeId: '1002',
      admissionDate: '2026-08-31',
    },
  });

  const makeRecord = (beds: DailyRecord['beds']): DailyRecord =>
    ({
      date: '2026-09-02',
      beds,
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated: '2026-09-02T10:00:00.000Z',
    }) as DailyRecord;

  const baseRow: EgresoReportRow = {
    encounterId: '',
    run: RUN,
    patientName: '',
    bedLabel: 'H5C1',
    servicio: 'Ginecobstetricia',
    edad: '18',
    destino: 'Domicilio',
    motivo: 'Alta hospitalaria',
    fechaEgreso: '02-09-2026 10:00',
    exactEpisodeVerification: 'unverified',
  };
  const motherRow: EgresoReportRow = { ...baseRow, patientName: 'Torol Corivama Vovipevi Linava' };
  const cribRow: EgresoReportRow = {
    ...baseRow,
    patientName: 'Rn De Torol Vovipevi Linava',
    edad: '0',
  };

  const emptySnapshot = (): RayenCensusSnapshot => ({
    capturedAt: '2026-09-02T12:00:00-06:00',
    facilityId: 1342,
    encounters: [],
    isComplete: true,
  });

  const runPipeline = async (
    rows: EgresoReportRow[],
    lookupConfirms: string[],
    beds: DailyRecord['beds'] = { H5C1: motherWithCrib() }
  ) => {
    const repository = {
      getForDate: vi.fn().mockResolvedValue(null),
      getAuthoritativeForDate: vi.fn().mockResolvedValue(null),
    } as unknown as DailyRecordRepositoryPort;
    const lookupEgresos = vi
      .fn()
      .mockImplementation(async (targets: Array<{ run: string; encounterId: string }>) =>
        targets.map(target => ({
          run: target.run,
          encounterId: target.encounterId,
          egreso: lookupConfirms.includes(target.encounterId)
            ? {
                hasAdministrativeDischarge: true,
                hasMedicalDischarge: true,
                hasNurseDischarge: true,
                dateDischarge: '2026-09-02T10:00:00',
                dischargeDestinationName: 'Domicilio',
              }
            : undefined,
        }))
      );
    const dependencies = {
      dailyRecord: repository,
      isAdmin: false,
      fetchPatientFlowReport: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
      fetchStatisticalDischarge: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
      lookupEgresos,
    };
    return replanRayenStructure(
      makeRecord(beds),
      {
        sourceSnapshot: emptySnapshot(),
        egresoRows: rows,
        reportDate: '2026-09-02',
        isHistoricalDay: false,
        invalidEpisodeIds: new Set<string>(),
      },
      dependencies
    );
  };

  const unlinkedConflicts = (diff: Awaited<ReturnType<typeof runPipeline>>) =>
    diff.conflicts.filter(conflict => conflict.reason.includes('quedó sin vincular'));

  describe('replanRayenStructure — madre + RN bajo el mismo RUN (caso vivo 02-09)', () => {
    it.each(['R3', 'Ubicación desconocida', ''])(
      'does not explain an unverified row from another or unknown bed: %s',
      async bedLabel => {
        const diff = await runPipeline([{ ...cribRow, bedLabel }], ['1001'], {
          H5C1: motherWithCrib(),
          R3: { ...EMPTY_PATIENT, bedId: 'R3' },
        });
        expect(diff.discharges[0]?.associatedClinicalCrib?.clinicalEpisodeId).toBe('1002');
        expect(unlinkedConflicts(diff)).toHaveLength(1);
      }
    );
    it('does not retain an ambiguous bulk row after exact discharge of a crib in another bed', async () => {
      const mother = motherWithCrib();
      const beds = {
        H5C1: { ...mother, clinicalCrib: undefined },
        R3: { ...mother.clinicalCrib!, bedId: 'R3' },
      };
      const diff = await runPipeline(
        [motherRow, { ...cribRow, bedLabel: 'R3' }],
        ['1001', '1002'],
        beds
      );

      expect(diff.discharges.map(entry => entry.encounterId).sort()).toEqual(['1001', '1002']);
      expect(unlinkedConflicts(diff)).toEqual([]);
    });

    it.each(['unconfirmed-rn', 'additional-twin', 'unknown-bed'] as const)(
      'keeps the independent review for %s despite a confirmed maternal discharge',
      async scenario => {
        const mother = motherWithCrib();
        const beds = {
          H5C1: { ...mother, clinicalCrib: undefined },
          R3: { ...mother.clinicalCrib!, bedId: 'R3' },
        };
        const rows = [
          motherRow,
          { ...cribRow, bedLabel: scenario === 'unknown-bed' ? 'Sin ubicación verificable' : 'R3' },
          ...(scenario === 'additional-twin'
            ? [{ ...cribRow, patientName: 'RN gemelo sintético', bedLabel: 'R3' }]
            : []),
        ];
        const diff = await runPipeline(
          rows,
          scenario === 'unconfirmed-rn' ? ['1001'] : ['1001', '1002'],
          beds
        );
        expect(unlinkedConflicts(diff).length).toBeGreaterThan(0);
      }
    );

    it('el egreso confirmado por el lookup exacto no deja un conflicto «quedó sin vincular» redundante', async () => {
      const diff = await runPipeline([motherRow, cribRow], ['1001']);

      expect(diff.discharges).toHaveLength(1);
      expect(diff.discharges[0]).toMatchObject({ bedId: 'H5C1', kind: 'alta', status: 'Vivo' });
      expect(diff.discharges[0]?.associatedClinicalCrib?.clinicalEpisodeId).toBe('1002');
      expect(unlinkedConflicts(diff)).toEqual([]);
      expect(diff.summary.conflicts).toBe(diff.conflicts.length);
    });

    it('si el lookup no confirma el episodio, la fila ambigua sigue exigiendo revisión', async () => {
      const diff = await runPipeline([motherRow, cribRow], []);

      expect(diff.discharges).toEqual([]);
      expect(unlinkedConflicts(diff)).toHaveLength(1);
      expect(unlinkedConflicts(diff)[0]).toMatchObject({
        bedId: 'H5C1',
        code: 'unverified-report-row',
      });
    });

    it('gemelos: tres filas con el RUN de la madre superan lo que la cama explica y conservan la revisión', async () => {
      const twinRow: EgresoReportRow = { ...cribRow, patientName: 'Rn 2 De Torol Vovipevi Linava' };
      const diff = await runPipeline([motherRow, cribRow, twinRow], ['1001']);

      expect(diff.discharges).toHaveLength(1);
      expect(unlinkedConflicts(diff)).toHaveLength(1);
      expect(unlinkedConflicts(diff)[0]?.code).toBeUndefined();
    });
  });
});

describe('replanRayenStructurePreviousMotherCrib', () => {
  const TODAY = '2026-09-13';
  const YESTERDAY = '2026-09-12';
  const RUN = '10.000.116-0';

  const mother: PatientData = {
    ...EMPTY_PATIENT,
    bedId: 'H5C1',
    patientName: 'Torol Corivama Vovipevi Linava',
    rut: RUN,
    clinicalEpisodeId: '1001',
    admissionDate: YESTERDAY,
    admissionTime: '08:00',
    clinicalCrib: {
      ...EMPTY_PATIENT,
      bedId: 'H5C1',
      bedMode: 'Cuna',
      patientName: 'Rn De Torol Vovipevi Linava',
      rut: RUN,
      clinicalEpisodeId: '1002',
      admissionDate: YESTERDAY,
      admissionTime: '08:05',
    },
  };

  const record = (date: string, beds: DailyRecord['beds'] = {}): DailyRecord =>
    ({
      date,
      beds,
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated: `${date}T20:00:00.000Z`,
    }) as DailyRecord;

  const row = (
    encounterId: string,
    patientName: string,
    fromClinicalCrib = false
  ): EgresoReportRow => ({
    encounterId,
    run: RUN,
    patientName,
    bedLabel: 'H5C1',
    servicio: 'Ginecobstetricia',
    edad: fromClinicalCrib ? '0 días' : '18 años',
    destino: 'Domicilio',
    motivo: 'Alta hospitalaria',
    fechaEgreso: '13-09-2026 12:00',
    correctedDay: TODAY,
    correctedTime: '10:00',
    admissionDay: YESTERDAY,
    admissionTime: fromClinicalCrib ? '08:05' : '08:00',
    exactEpisodeVerification: 'verified',
    ...(fromClinicalCrib ? { fromClinicalCrib: true } : {}),
  });

  describe('current-day mother/newborn discharge continuity from exact D-1 evidence', () => {
    it('files both exact episodes and leaves no previous-census-continuity conflict', async () => {
      const previous = record(YESTERDAY, { H5C1: mother });
      const current = record(TODAY);
      const repository = {
        getAuthoritativeForDate: vi.fn(async (day: string) =>
          day === YESTERDAY ? previous : null
        ),
        getForDate: vi.fn().mockResolvedValue(null),
        getLocalForDateWithMeta: vi.fn().mockResolvedValue({
          record: null,
          hasPendingWrites: false,
          hasPendingWritesForDate: false,
          writeState: 'none',
        }),
      } as unknown as DailyRecordRepositoryPort;

      const diff = await replanRayenStructure(
        current,
        {
          sourceSnapshot: {
            capturedAt: `${TODAY}T14:00:00-06:00`,
            facilityId: 1342,
            encounters: [],
            isComplete: true,
          },
          egresoRows: [
            row('1001', mother.patientName),
            row('1002', mother.clinicalCrib?.patientName ?? '', true),
          ],
          reportDate: TODAY,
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

      expect(diff.reportEgresos).toHaveLength(2);
      expect(diff.reportEgresos).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ encounterId: '1001' }),
          expect.objectContaining({ encounterId: '1002', fromClinicalCrib: true }),
        ])
      );
      expect(diff.reportEgresos?.find(egreso => egreso.encounterId === '1001')).not.toHaveProperty(
        'fromClinicalCrib'
      );
      expect(
        diff.conflicts.filter(conflict => conflict.code === 'previous-census-continuity')
      ).toEqual([]);

      const applied = applyCensusImportDiff(current, diff, {
        idFactory: (() => {
          let id = 0;
          return () => `movement-${++id}`;
        })(),
        now: new Date('2026-09-13T18:00:00.000Z'),
        syncRunId: 'mother-newborn-continuity',
      });
      expect(applied.record.discharges).toHaveLength(2);
      expect(
        applied.record.discharges.map(discharge => discharge.clinicalEpisodeId).sort()
      ).toEqual(['1001', '1002']);
      expect(applied.record.discharges.filter(discharge => discharge.isNested)).toHaveLength(1);
    });
  });

  const rawRow = (patientName: string): EgresoReportRow => ({
    run: RUN,
    patientName,
    bedLabel: 'H5C1',
    servicio: 'Ginecobstetricia',
    edad: patientName.startsWith('Rn ') ? '0 días' : '18 años',
    destino: 'Domicilio',
    motivo: 'Alta hospitalaria',
    fechaEgreso: '13-09-2026 16:44',
    correctedDay: TODAY,
    correctedTime: '16:44',
  });

  const prepare = async (baseRecord: DailyRecord, previous: DailyRecord) => {
    const repository = {
      getAuthoritativeForDate: vi.fn(async (day: string) => (day === YESTERDAY ? previous : null)),
      getForDate: vi.fn().mockResolvedValue(null),
      getLocalForDateWithMeta: vi.fn().mockResolvedValue({
        record: null,
        hasPendingWrites: false,
        hasPendingWritesForDate: false,
        writeState: 'none',
      }),
    } as unknown as DailyRecordRepositoryPort;
    const lookupEgresos = vi.fn(async (targets: Array<string | EgresoLookupTarget>) =>
      targets.map(value => {
        const target = typeof value === 'string' ? { run: value, encounterId: '' } : value;
        return {
          run: target.run,
          encounterId: target.encounterId,
          egreso: target.encounterId
            ? {
                id: target.encounterId,
                endPeriod: '2026-09-13T16:44:11.33-03:00',
              }
            : undefined,
        };
      })
    );
    const planningSnapshot = {
      capturedAt: `${TODAY}T18:00:00-06:00`,
      facilityId: 1342,
      encounters: [],
      isComplete: true,
    };
    const bundle = {
      id: 'mother-newborn-bundle',
      startedAt: `${TODAY}T18:00:00.000Z`,
      completedAt: `${TODAY}T18:00:02.000Z`,
      facilityId: 1342,
      dateStart: TODAY,
      dateEnd: TODAY,
      fichaMedicoCapturedAt: `${TODAY}T18:00:00.000Z`,
      gestionCamasCapturedAt: `${TODAY}T18:00:01.000Z`,
      sourceSkewMs: 1000,
      egresoRows: [rawRow(mother.patientName), rawRow(mother.clinicalCrib?.patientName ?? '')],
    };
    const plan = await prepareRayenStructuralPlan({
      baseRecord,
      planningSnapshot,
      bundle,
      isHistoricalDay: false,
      invalidEpisodeIds: new Set<string>(),
      reportDate: TODAY,
      dailyRecord: repository,
      isAdmin: false,
      counters: { requests: 0, cacheHits: 0, timeouts: 0 },
      measureEvidence: operation => operation(),
      evidenceClient: {
        lookupHospitalizations: vi.fn().mockResolvedValue({ ok: false }),
        lookupEgresos,
        fetchPatientFlowReport: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
        fetchStatisticalDischarge: vi.fn().mockResolvedValue({ base64: 'cGRm' }),
      },
      extractStatisticalText: vi.fn().mockResolvedValue('Formato neonatal alternativo'),
    });
    return { ...plan, lookupEgresos };
  };

  describe('full mother/newborn D-1 preparation chain', () => {
    it('recovers both exact episodes at Rapa Nui time, remains idempotent and repairs a partial run', async () => {
      const previous = record(YESTERDAY, { H5C1: mother });
      const first = await prepare(record(TODAY), previous);

      expect(first.diff.reportEgresos).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ encounterId: '1001', correctedTime: '14:44' }),
          expect.objectContaining({
            encounterId: '1002',
            correctedTime: '14:44',
            fromClinicalCrib: true,
          }),
        ])
      );
      expect(first.diff.conflicts).toEqual([]);
      const applied = applyCensusImportDiff(record(TODAY), first.diff, {
        idFactory: (() => {
          let id = 0;
          return () => `full-chain-${++id}`;
        })(),
        now: new Date('2026-09-13T20:00:00.000Z'),
        syncRunId: 'full-chain',
      }).record;
      expect(applied.discharges).toHaveLength(2);
      expect(applied.discharges.filter(discharge => discharge.isNested)).toHaveLength(1);

      const replay = await prepare(applied, previous);
      expect(replay.diff.reportEgresos).toEqual([]);
      expect(replay.diff.conflicts).toEqual([]);

      const motherOnly = {
        ...applied,
        discharges: applied.discharges.filter(discharge => discharge.clinicalEpisodeId === '1001'),
      };
      const repair = await prepare(motherOnly, previous);
      expect(repair.diff.reportEgresos).toEqual([
        expect.objectContaining({ encounterId: '1002', fromClinicalCrib: true }),
      ]);
      expect(repair.diff.conflicts).toEqual([]);
    });
  });

  describe('same-day transfer and readmission full preparation chain', () => {
    const PATIENT_RUN = '11.111.111-1';
    const PATIENT_NAME = 'Paciente Reingresado Traslado';
    const CENSUS_DAY = '2026-12-08';
    const PRIOR_DAY = '2026-12-07';

    const statisticalPdf = (dischargeHhMm: string) => `
Informe Estadístico de Egreso Hospitalario
1.RUN:
1 1 1 1 1 1 1 1 - 1
24 INGRESO 0 9 - 0 0 0 7 - 1 2 - 2 6 Área Médico Quirúrgico Cuidados Medios 4 0 4
29 EGRESO ${dischargeHhMm
      .replace(':', '-')
      .split('')
      .join(' ')} 0 8 - 1 2 - 2 6 Otro Establecimiento 4 0 4
30 DÍAS ESTADIA 0 0 0 1 31 1) VIVO 2) FALLECIDO 1
`;

    const buildReadmittedRecord = (): DailyRecord =>
      ({
        date: CENSUS_DAY,
        beds: {
          H5C1: {
            ...EMPTY_PATIENT,
            bedId: 'H5C1',
            patientName: PATIENT_NAME,
            rut: PATIENT_RUN,
            clinicalEpisodeId: '2002',
            admissionDate: CENSUS_DAY,
            admissionTime: '19:10',
          },
        },
        discharges: [],
        transfers: [
          {
            id: 'transfer-2001',
            movementDate: CENSUS_DAY,
            movementDateSource: 'official',
            admissionDate: PRIOR_DAY,
            clinicalEpisodeId: '2001',
            bedName: 'H5C1',
            bedId: 'H5C1',
            bedType: 'Básica',
            patientName: PATIENT_NAME,
            rut: PATIENT_RUN,
            diagnosis: 'Diagnóstico previo',
            time: '16:13',
            evacuationMethod: 'Avión comercial',
            receivingCenter: 'Hospital del Salvador',
            originalData: {
              ...EMPTY_PATIENT,
              bedId: 'H5C1',
              patientName: PATIENT_NAME,
              rut: PATIENT_RUN,
              clinicalEpisodeId: '2001',
              admissionDate: PRIOR_DAY,
              admissionTime: '09:00',
            },
          },
        ],
        cma: [],
        activeExtraBeds: [],
        lastUpdated: '2026-12-08T22:00:00.000Z',
      }) as DailyRecord;

    const priorDayRecord = (): DailyRecord =>
      ({
        date: PRIOR_DAY,
        beds: {
          H5C1: {
            ...EMPTY_PATIENT,
            bedId: 'H5C1',
            patientName: PATIENT_NAME,
            rut: PATIENT_RUN,
            clinicalEpisodeId: '2001',
            admissionDate: PRIOR_DAY,
            admissionTime: '09:00',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
        activeExtraBeds: [],
        lastUpdated: '2026-12-07T22:00:00.000Z',
      }) as DailyRecord;

    const liveSnapshot = (): RayenCensusSnapshot => ({
      capturedAt: '2026-12-09T01:39:00-05:00',
      facilityId: 1342,
      encounters: [
        {
          encounterId: '2002',
          run: PATIENT_RUN,
          firstGivenName: 'Paciente',
          firstFamilyName: 'Reingresado',
          secondFamilyName: 'Traslado',
          service: 'Área Médico Quirúrgica',
          room: 'H5',
          bed: 'C1',
          admissionDatetime: '2026-12-08T19:10:00-05:00',
        } as never,
      ],
      isComplete: true,
    });

    const transferReportRow: EgresoReportRow = {
      run: PATIENT_RUN,
      patientName: PATIENT_NAME,
      bedLabel: 'H5C1',
      servicio: 'Área Médico Quirúrgica',
      edad: '64 años',
      destino: 'Otro establecimiento',
      motivo: 'Traslado',
      fechaEgreso: '08-12-2026 16:13',
      diagnostico: 'Diagnóstico previo',
    };

    const runSync = async ({
      previous,
      lookupMode,
    }: {
      previous: DailyRecord | null;
      lookupMode: 'exact-verified' | 'unavailable';
    }) => {
      const dailyRecord = {
        getForDate: vi.fn().mockResolvedValue(previous),
        getAuthoritativeForDate: vi
          .fn()
          .mockImplementation(async (day: string) =>
            previous && day === previous.date ? previous : null
          ),
      } as unknown as DailyRecordRepositoryPort;
      const lookupEgresos = vi.fn().mockImplementation(async (targets: EgresoLookupTarget[]) => {
        if (lookupMode === 'unavailable') return [];
        return targets.map(target => ({
          run: target.run,
          encounterId: target.encounterId || '2001',
          egreso:
            target.encounterId === '2002'
              ? { id: '2002', hasAdministrativeDischarge: false }
              : {
                  id: '2001',
                  hasAdministrativeDischarge: true,
                  dateDischarge: '2026-12-08T16:13:00-05:00',
                },
        }));
      });
      return prepareRayenStructuralPlan({
        baseRecord: buildReadmittedRecord(),
        planningSnapshot: liveSnapshot(),
        bundle: {
          snapshot: liveSnapshot(),
          egresoRows: [transferReportRow],
          reportRange: { dateStart: CENSUS_DAY, dateEnd: '2026-12-09' },
        } as never,
        isHistoricalDay: false,
        reportDate: CENSUS_DAY,
        dailyRecord,
        isAdmin: false,
        counters: { requests: 0, cacheHits: 0, timeouts: 0 },
        measureEvidence: async operation => operation(),
        invalidEpisodeIds: new Set<string>(),
        evidenceClient: {
          lookupEgresos,
          lookupHospitalizations: vi.fn().mockResolvedValue([]),
          fetchPatientFlowReport: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
          fetchStatisticalDischarge: vi
            .fn()
            .mockResolvedValue(
              lookupMode === 'unavailable'
                ? { base64: '', error: 'unavailable' }
                : { base64: 'cGRm' }
            ),
        },
        extractStatisticalText: vi.fn().mockResolvedValue(statisticalPdf('16:13')),
      });
    };

    it.each([
      ['con episodio previo en censo D-1 y verificación Eloísa', true, 'exact-verified' as const],
      ['con episodio previo en censo D-1 y lookup degradado', true, 'unavailable' as const],
      [
        'con ingreso, traslado y reingreso en el mismo día y verificación Eloísa',
        false,
        'exact-verified' as const,
      ],
      [
        'con ingreso, traslado y reingreso en el mismo día y lookup degradado',
        false,
        'unavailable' as const,
      ],
    ])(
      'mantiene el reingreso activo sin conflicto unverified-report-row (%s)',
      async (_label, withPriorCensus, lookupMode) => {
        const plan = await runSync({
          previous: withPriorCensus ? priorDayRecord() : null,
          lookupMode,
        });

        expect(plan.diff.conflicts).toEqual([]);
        expect(plan.diff.discharges).toEqual([]);
        expect(plan.diff.reportEgresos ?? []).toEqual([]);
      }
    );

    it('aplica el segundo egreso del mismo día por lookup exacto sin dejar conflicto del traslado previo', async () => {
      const previous = priorDayRecord();
      const emptyLiveSnapshot: RayenCensusSnapshot = {
        capturedAt: '2026-12-09T01:39:00-05:00',
        facilityId: 1342,
        encounters: [],
        isComplete: true,
      };
      const secondDischargeRow: EgresoReportRow = {
        ...transferReportRow,
        destino: 'Domicilio',
        motivo: 'Alta hospitalaria',
        fechaEgreso: '08-12-2026 23:30',
      };
      const dailyRecord = {
        getForDate: vi.fn().mockResolvedValue(previous),
        getAuthoritativeForDate: vi
          .fn()
          .mockImplementation(async (day: string) => (day === PRIOR_DAY ? previous : null)),
      } as unknown as DailyRecordRepositoryPort;
      const lookupEgresos = vi.fn().mockImplementation(async (targets: EgresoLookupTarget[]) =>
        targets
          .filter(target => target.encounterId === '2002')
          .map(target => ({
            run: target.run,
            encounterId: '2002',
            egreso: {
              id: '2002',
              hasAdministrativeDischarge: true,
              hasMedicalDischarge: true,
              hasNurseDischarge: true,
              dateDischarge: '2026-12-08T21:30:00-05:00',
              dischargeDestinationName: 'Domicilio',
            },
          }))
      );

      const plan = await prepareRayenStructuralPlan({
        baseRecord: buildReadmittedRecord(),
        planningSnapshot: emptyLiveSnapshot,
        bundle: {
          snapshot: emptyLiveSnapshot,
          egresoRows: [transferReportRow, secondDischargeRow],
          reportRange: { dateStart: CENSUS_DAY, dateEnd: '2026-12-09' },
        } as never,
        isHistoricalDay: false,
        reportDate: CENSUS_DAY,
        dailyRecord,
        isAdmin: false,
        counters: { requests: 0, cacheHits: 0, timeouts: 0 },
        measureEvidence: async operation => operation(),
        invalidEpisodeIds: new Set<string>(),
        evidenceClient: {
          lookupEgresos,
          lookupHospitalizations: vi.fn().mockResolvedValue([]),
          fetchPatientFlowReport: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
          fetchStatisticalDischarge: vi
            .fn()
            .mockResolvedValue({ base64: '', error: 'unavailable' }),
        },
        extractStatisticalText: vi.fn(),
      });

      expect(plan.diff.conflicts).toEqual([]);
      expect(plan.diff.discharges).toEqual([
        expect.objectContaining({
          bedId: 'H5C1',
          encounterId: '2002',
          kind: 'alta',
          correctedDay: CENSUS_DAY,
          correctedTime: '21:30',
        }),
      ]);
    });
  });
});

describe('reportDateHelpers', () => {
  describe('Rayen sync report range', () => {
    it.each(['2026-07-17T00:00:00Z', '2026-07-17T06:00:00Z'])(
      'keeps the persisted UTC census day for timestamp %s',
      timestamp => {
        const record = { date: '2026-07-17', dateTimestamp: Date.parse(timestamp) } as DailyRecord;
        expect(toIsoReportDate(record)).toBe('2026-07-17');
        expect(resolveSyncReportRequest(record, new Date('2026-07-24T18:00:00Z')).range).toEqual({
          dateStart: '2026-07-17',
          dateEnd: '2026-07-25',
        });
      }
    );

    it('covers every possible discharge from D-7 through the current clinical day', () => {
      const now = new Date('2026-07-24T18:00:00.000Z');
      const target = resolveCensusSyncTarget('2026-07-17', now);

      expect(syncReportRange('2026-07-17', target)).toEqual({
        dateStart: '2026-07-17',
        dateEnd: '2026-07-25',
      });
    });

    it('ends after the active clinical day before the morning handoff', () => {
      const beforeWeekendHandoff = new Date('2026-07-25T14:30:00.000Z');
      const target = resolveCensusSyncTarget('2026-07-23', beforeWeekendHandoff);

      expect(syncReportRange('2026-07-23', target)).toEqual({
        dateStart: '2026-07-23',
        dateEnd: '2026-07-26',
      });
    });

    it.each([
      ['31/12/2026', '2026-12-31', '2027-01-01'],
      ['28/02/2024', '2024-02-28', '2024-02-29'],
    ])('conserva fechas antiguas y calendario local para %s', (date, dateStart, dateEnd) => {
      const request = resolveSyncReportRequest(
        { date } as DailyRecord,
        new Date(dateStart + 'T21:00:00Z')
      );
      expect(request.range).toEqual({ dateStart, dateEnd });
    });

    it('rejects an unsupported target', () => {
      const target = resolveCensusSyncTarget('2026-07-25', new Date('2026-07-24T18:00:00.000Z'));
      expect(() => syncReportRange('2026-07-25', target)).toThrow('intervalo administrativo');
    });

    it('resolves the target and range as one guarded request', () => {
      const record = { date: '2026-07-17', beds: {} } as DailyRecord;
      const request = resolveSyncReportRequest(record, new Date('2026-07-24T18:00:00.000Z'));

      expect(request.target).toMatchObject({ kind: 'historical', lookbackDays: 7 });
      expect(request.range).toEqual({ dateStart: '2026-07-17', dateEnd: '2026-07-25' });
    });

    it('builds the report range for a manually copied calendar day before handoff', () => {
      const record = { date: '2026-09-15', beds: {} } as DailyRecord;
      const request = resolveSyncReportRequest(record, new Date('2026-09-15T12:30:00.000Z'));

      expect(request.target).toMatchObject({
        kind: 'current',
        calendarDay: '2026-09-15',
        clinicalDay: '2026-09-14',
        lookbackDays: 0,
      });
      expect(request.range).toEqual({ dateStart: '2026-09-15', dateEnd: '2026-09-16' });
    });

    it('keeps the active previous clinical day eligible alongside the copied calendar day', () => {
      const record = { date: '2026-09-14', beds: {} } as DailyRecord;
      const request = resolveSyncReportRequest(record, new Date('2026-09-15T12:30:00.000Z'));

      expect(request.target).toMatchObject({
        kind: 'current',
        calendarDay: '2026-09-15',
        clinicalDay: '2026-09-14',
        lookbackDays: 0,
      });
      expect(request.range).toEqual({ dateStart: '2026-09-14', dateEnd: '2026-09-16' });
    });
  });
});
