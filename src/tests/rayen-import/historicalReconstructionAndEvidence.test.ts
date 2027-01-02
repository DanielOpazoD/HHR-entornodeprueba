import '~/eloisa-extension/censo/census-sync-horizon-runtime.js';
import '~/eloisa-extension/clinico/clinical-day-runtime.js';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { EMPTY_PATIENT } from '@/constants/patient';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { resolveOccupiedBedTraceabilityChain } from '@/features/rayen-import/bedTraceabilityResolver';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { EgresoLookupTarget } from '@/features/rayen-import/contracts/egresoLookup';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import { createClinicalHistoryReadPolicy } from '@/features/rayen-import/domain/clinicalHistoryReadPolicy';
import { resolveCensusSyncTarget } from '@/features/rayen-import/domain/historicalCensusSync';
import { readHistoricalPatientFlow } from '@/features/rayen-import/domain/historicalFlowAuthorizationRecovery';
import { previousCensusEgresoCandidates } from '@/features/rayen-import/domain/previousCensusEgresoCandidates';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { planRayenCensusImport } from '@/features/rayen-import/importRayenCensusUseCase';
import { enrichReportOnlyDischarges } from '@/features/rayen-import/workflow/enrichReportOnlyDischarges';
import { verifyLocalOccupantsByExactEgreso } from '@/features/rayen-import/workflow/historicalLocalEgresoEvidence';
import { reconstructHistoricalSnapshotAtClose } from '@/features/rayen-import/workflow/historicalSnapshotReconstruction';
import {
  computePreviousDayEdits,
  fileCrossDayCorrections,
} from '@/features/rayen-import/workflow/previousDayCorrections';
import { resolveSyncReportRequest } from '@/features/rayen-import/workflow/reportDateHelpers';
import { asStoredDailyRecordShape, DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { resolveClinicalDayBounds } from '@/utils/clinicalDayScheduleUtils';
import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('historicalDepartureAtomicRepair', () => {
  const { evaluateDailyRecordClinicalAuthority } = createRequire(import.meta.url)(
    '../../../functions/lib/generated/sharedDailyRecordContracts.cjs'
  );
  const updatePartial = vi.fn<DailyRecordRepositoryPort['updatePartial']>();
  const save = vi.fn<DailyRecordRepositoryPort['save']>();
  const setup = (recoverChild: boolean) => {
    const mother = DataFactory.createMockPatient('R4', {
      patientName: 'Madre Sintética',
      rut: '1.000.119-6',
      clinicalEpisodeId: '1001',
      admissionDate: '2026-10-14',
      admissionTime: '10:00',
      clinicalCrib: DataFactory.createMockPatient('R4', {
        patientName: 'RN de Madre Sintética',
        rut: '',
        clinicalEpisodeId: '1002',
        bedMode: 'Cuna',
        admissionDate: '2026-10-15',
        admissionTime: '04:34',
        handoffNoteNightShift: 'Nota neonatal conservada',
      }),
    });
    const historical = DataFactory.createMockDailyRecord('2026-10-16', {
      beds: { R4: mother },
      lastUpdated: '2026-10-17T10:00:00Z',
      handoffNovedadesNightShift: 'Novedades conservadas',
      discharges: [
        DataFactory.createMockDischarge({
          bedId: 'R4',
          bedName: 'R4',
          patientName: mother.patientName,
          rut: mother.rut,
          clinicalEpisodeId: '1001',
          admissionDate: mother.admissionDate,
          movementDate: '2026-10-17',
          time: '00:19',
          originalData: { ...mother, clinicalCrib: undefined },
        }),
      ],
    });
    const repository = {
      updatePartial,
      save,
      getAuthoritativeForDate: vi.fn().mockResolvedValue(historical),
      getLocalForDateWithMeta: vi
        .fn()
        .mockResolvedValue({ record: null, writeState: 'none', hasPendingWrites: false }),
    } as unknown as DailyRecordRepositoryPort;
    const diff: CensusImportDiff = {
      admissions: [],
      updates: [],
      moves: [],
      discharges: [],
      conflicts: [],
      pendingAdministrativeDischarges: [],
      unchangedCount: 0,
      summary: {
        admissions: 0,
        updates: 0,
        moves: 0,
        discharges: 0,
        conflicts: 0,
        pendingAdministrativeDischarges: 0,
        unchanged: 0,
      },
      reportEgresos: [
        {
          run: recoverChild ? '' : mother.rut,
          encounterId: recoverChild ? '1002' : '1001',
          patientName: recoverChild ? mother.clinicalCrib!.patientName : mother.patientName,
          bedLabel: 'R4',
          destino: 'Domicilio',
          fechaEgreso: '17-10-2026 00:19',
          correctedDay: '2026-10-16',
          correctedTime: '00:19',
          kind: 'alta',
          status: 'Vivo',
          ...(recoverChild ? { fromClinicalCrib: true } : {}),
        },
      ],
    };
    return { repository, diff, historical };
  };

  describe('historical departure repair before the previous-night CUDYR batch', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      vi.mocked(save).mockImplementation(async record => ({
        date: record.date,
        savedHere: true,
        state: 'confirmed',
        localCopy: 'current',
        confirmedRecord: record,
      }));
    });

    it.each([true, false])(
      'commits a consistent historical census atomically; own RN departure known: %s',
      async recoverChild => {
        const { repository, diff, historical } = setup(recoverChild);
        const before = structuredClone(historical);
        const plan = await computePreviousDayEdits(repository, diff, '2026-10-17', true);
        expect(plan.edits).toHaveLength(1);
        expect(plan.reportEgresos).toHaveLength(1);
        const result = await fileCrossDayCorrections(
          repository,
          DataFactory.createMockDailyRecord('2026-10-17'),
          { ...diff, reportEgresos: plan.reportEgresos, previousDayEdits: plan.edits },
          '2026-10-17',
          true,
          () => 'unused',
          { actor: 'Operador sintético', syncRunId: 'run-1' }
        );
        expect(updatePartial).not.toHaveBeenCalled();
        expect(save).toHaveBeenCalledTimes(1);
        const [saved, version, options] = vi.mocked(save).mock.calls[0];
        expect(version).toBe(historical.lastUpdated);
        expect(options).toMatchObject({
          rayenStructuralWriteGuard: true,
          requireConfirmedRecord: true,
        });
        expect(evaluateDailyRecordClinicalAuthority(saved).status).toBe('ok');
        expect(saved.beds.R4.patientName).toBe('');
        expect(saved.handoffNovedadesNightShift).toBe(historical.handoffNovedadesNightShift);
        expect(saved.discharges[0]).toEqual(historical.discharges[0]);
        if (recoverChild) {
          expect(saved.beds.R4.clinicalCrib).toBeUndefined();
          expect(saved.discharges[1]).toMatchObject({
            clinicalEpisodeId: '1002',
            isNested: true,
            originalData: { handoffNoteNightShift: 'Nota neonatal conservada' },
          });
        } else {
          expect(saved.discharges).toHaveLength(1);
          expect(saved.beds.R4.clinicalCrib).toEqual(historical.beds.R4.clinicalCrib);
        }
        expect(historical).toEqual(before);
        expect(result.confirmed).toBe(1);
      }
    );
  });
});

describe('historicalFlowAuthorizationRecovery', () => {
  const encounter = {
    encounterId: '1001',
    run: '1.000.119-6',
    firstGivenName: 'Paciente',
    firstFamilyName: 'Sintético',
  };
  const denied = {
    base64: '',
    error: 'La trazabilidad no fue autorizada por el snapshot de esta pestaña.',
  };
  const verified = { run: encounter.run, encounterId: '1001', egreso: { id: 1001 } };

  describe('exact historical flow authorization recovery', () => {
    it('renews an older extension grant through exact source identity and reads at most twice', async () => {
      const fetchReport = vi
        .fn()
        .mockResolvedValueOnce(denied)
        .mockResolvedValueOnce({ base64: 'cGRm' });
      const lookupEgresos = vi.fn().mockResolvedValue([verified]);
      expect(await readHistoricalPatientFlow(encounter, { fetchReport, lookupEgresos })).toEqual({
        base64: 'cGRm',
      });
      expect(fetchReport).toHaveBeenCalledTimes(2);
      expect(lookupEgresos).toHaveBeenCalledWith([{ run: encounter.run, encounterId: '1001' }]);
    });

    it.each(
      [
        [],
        [verified, verified],
        [{ ...verified, run: '11.111.111-1' }],
        [{ ...verified, encounterId: '1002' }],
        [{ ...verified, egreso: { id: 1002 } }],
        [{ ...verified, egreso: { id: 1001, encounterId: 1002 } }],
        [{ ...verified, egreso: {} }],
      ].map(results => ({ results }))
    )('retains denial on missing or contradictory source identity: %j', async ({ results }) => {
      const fetchReport = vi.fn().mockResolvedValue(denied);
      expect(
        await readHistoricalPatientFlow(encounter, {
          fetchReport,
          lookupEgresos: vi.fn().mockResolvedValue(results),
        })
      ).toEqual(denied);
      expect(fetchReport).toHaveBeenCalledOnce();
    });

    it.each(['permission_denied', 'unexpected', 'source_timeout'] as const)(
      'does not reinterpret explicit %s as an expired episode grant',
      async errorCode => {
        const first = { ...denied, errorCode };
        const fetchReport = vi.fn().mockResolvedValue(first);
        const lookupEgresos = vi.fn();
        expect(await readHistoricalPatientFlow(encounter, { fetchReport, lookupEgresos })).toEqual(
          first
        );
        expect(lookupEgresos).not.toHaveBeenCalled();
      }
    );
  });
});

describe('historicalFollowingDayEvidence', () => {
  it('uses following-day mother/RN discharges only to establish their presence at the previous close', async () => {
    const day = '2026-08-12';
    const mother = DataFactory.createMockPatient('H4C2', {
      patientName: 'Madre Sintética',
      rut: '1.000.119-6',
      clinicalEpisodeId: '1001',
      admissionDate: day,
      admissionTime: '14:04',
      clinicalCrib: DataFactory.createMockPatient('H4C2', {
        patientName: 'RN de Madre Sintética',
        rut: '',
        neonatalMaternalRut: '1.000.119-6',
        clinicalEpisodeId: '1002',
        admissionDate: day,
        admissionTime: '15:00',
        bedMode: 'Cuna',
        handoffNoteNightShift: 'Texto neonatal conservado',
      }),
    });
    const record = DataFactory.createMockDailyRecord(day, { beds: { H4C2: mother } });
    const before = structuredClone(record);
    const rows = [mother.patientName, mother.clinicalCrib!.patientName].map(patientName => ({
      run: mother.rut,
      patientName,
      bedLabel: 'H4C2',
      servicio: 'Área Médico Quirúrgica',
      edad: '',
      motivo: 'Alta hospitalaria',
      destino: 'Domicilio',
      fechaEgreso: '13-08-2026 16:28',
    }));
    expect(previousCensusEgresoCandidates(record, rows, day)).toEqual([]);
    const candidates = previousCensusEgresoCandidates(record, rows, day, true);
    expect(candidates.map(candidate => candidate.encounterId).sort()).toEqual(['1001', '1002']);

    const reports: Record<string, string> = {
      '1001': `Informe Estadístico de Egreso Hospitalario
1.RUN:
1 0 0 0 1 1 9 - 6
24 INGRESO 1 4 - 0 4 1 2 - 0 8 - 2 6 Área Médico Quirúrgico Cuidados Medios 4 0 4
29 EGRESO 1 4 - 2 8 1 3 - 0 8 - 2 6 Domicilio 4 0 4`,
      '1002': `Informe Estadístico de Egreso Hospitalario
5 2 6 SEXO M
2. RUN Materno/progenitor(a)
1.RUN:
-
No de Pasaporte u otro documento
1. Masculino
1 0 0 0 1 1 9 6 54 IDENTIDAD DE GÉNERO 01
24 INGRESO 1 5 - 0 0 1 2 - 0 8 - 2 6 Área Médico Quirúrgico Cuidados Medios 4 0 4
29 EGRESO 1 4 - 2 8 1 3 - 0 8 - 2 6 Domicilio 4 0 4`,
    };
    const lookupEgresos = vi.fn(async (targets: EgresoLookupTarget[]) =>
      targets.map(target => ({
        run: target.run,
        encounterId: target.encounterId,
        egreso: reports[target.encounterId] ? { id: target.encounterId } : undefined,
      }))
    );
    const enriched = await enrichReportOnlyDischarges(rows, day, {
      allReportDays: true,
      previousCensusCandidates: candidates,
      lookupEgresos,
      fetchStatisticalDischarge: async episode => ({
        base64: Buffer.from(episode).toString('base64'),
      }),
      extractText: async bytes => reports[new TextDecoder().decode(bytes)],
    });
    expect(enriched).toHaveLength(2);
    expect(enriched.every(row => row.exactEpisodeVerification === 'verified')).toBe(true);
    expect(enriched.every(row => row.correctedDay === '2026-08-13')).toBe(true);
    const reconstruction = await reconstructHistoricalSnapshotAtClose(
      day,
      { capturedAt: '2026-08-14T12:00:00Z', facilityId: 1342, isComplete: true, encounters: [] },
      record,
      enriched,
      {
        fetchReport: async () => ({ base64: 'QQ==' }),
        extractText: async () =>
          'Flujo del Paciente RUN: 10001196\n12/08/2026 14:04:00 Servicio Estación Habitación 4 Básica C2',
      }
    );
    expect(reconstruction.conflicts).toEqual([]);
    expect(
      reconstruction.snapshot.encounters.map(encounter => encounter.encounterId).sort()
    ).toEqual(['1001', '1002']);
    const plan = planRayenCensusImport({
      current: record,
      snapshot: reconstruction.snapshot,
      reference: new Date('2026-08-14T12:00:00Z'),
    });
    expect(plan.diff.conflicts).toEqual([]);
    expect(plan.diff.discharges).toEqual([]);
    expect(plan.diff.admissions).toEqual([]);
    const withSourceDischarges = applyEgresoReport(plan.diff, enriched, record);
    expect(withSourceDischarges.discharges).toEqual([]);
    expect(withSourceDischarges.reportEgresos ?? []).toEqual([]);
    expect(record).toEqual(before);
  });
});

describe('historicalGapReconstruction', () => {
  describe('multi-day historical reconstruction after a synchronization gap', () => {
    it('reconstructs four missed census days from exact flow evidence without copying the final bed backwards', async () => {
      const delayedSnapshot: RayenCensusSnapshot = {
        capturedAt: '2026-09-22T13:00:00-06:00',
        facilityId: 1342,
        isComplete: true,
        encounters: [],
      };
      const delayedDischarge: EgresoReportRow = {
        run: '11.111.111-1',
        encounterId: '142040',
        patientName: 'Caso sintético',
        bedLabel: 'H2C2',
        servicio: 'AMQI',
        edad: '40 años',
        destino: 'Domicilio',
        motivo: 'Alta',
        fechaEgreso: '21-09-2026 16:00',
      };
      const delayedFlow = `
Flujo del Paciente RUN: 111111111
16/09/2026 10:00:00 Servicio Estación Habitación 1 Básica C1
19/09/2026 10:00:00 Servicio Estación Habitación 2 Básica C2
`;
      const fetchReport = vi.fn(async () => ({ base64: 'QQ==' }));
      expect(resolveClinicalDayBounds('2026-09-18')).toMatchObject({
        nextDay: '2026-09-19',
        nightEnd: '09:00',
      });
      expect(resolveClinicalDayBounds('2026-09-19')).toMatchObject({
        nextDay: '2026-09-20',
        nightEnd: '09:00',
      });
      const expectedBeds = [
        ['2026-09-17', 'H1C1'],
        ['2026-09-18', 'H1C1'],
        ['2026-09-19', 'H2C2'],
        ['2026-09-20', 'H2C2'],
      ] as const;

      for (const [day, bedId] of expectedBeds) {
        const result = await reconstructHistoricalSnapshotAtClose(
          day,
          delayedSnapshot,
          { date: day, beds: {} } as DailyRecord,
          [delayedDischarge],
          { fetchReport, extractText: async () => delayedFlow }
        );
        expect(result.conflicts).toEqual([]);
        expect(result.snapshot.encounters).toEqual([
          expect.objectContaining({
            encounterId: '142040',
            verifiedBedPlacement: expect.objectContaining({ bedId }),
          }),
        ]);
      }
      const dischargeDay = await reconstructHistoricalSnapshotAtClose(
        '2026-09-21',
        delayedSnapshot,
        { date: '2026-09-21', beds: {} } as DailyRecord,
        [delayedDischarge],
        { fetchReport, extractText: async () => delayedFlow }
      );
      expect(dischargeDay.conflicts).toEqual([]);
      expect(dischargeDay.snapshot.encounters).toEqual([]);
      expect(fetchReport).toHaveBeenCalledTimes(expectedBeds.length);
    });
  });
});

describe('historicalLocalEgresoEvidence', () => {
  const occupant = {
    bedId: 'NEO1',
    isClinicalCrib: false,
    encounter: {
      encounterId: '142083',
      run: '1.000.106-4',
      firstGivenName: 'Paciente',
      firstFamilyName: 'Ejemplo',
    },
  };

  const officialText = `1.RUN: 1000106 - 4
24 INGRESO 1 6 - 4 1 2 4 - 0 7 - 2 6 Cuidados Medios
29 EGRESO 1 4 - 2 8 2 5 - 0 7 - 2 6`;
  const sparseLookup = async () => [
    {
      run: '10001064',
      encounterId: '142083',
      egreso: { id: 142083, endPeriod: '2026-07-25T14:28:17-06:00' },
    },
  ];

  it('bounds concurrent proof reads and keeps each result with its original episode', async () => {
    const rows = ['101', '102', '103', '104', '105'].map(encounterId => ({
      ...occupant,
      encounter: { ...occupant.encounter, encounterId },
    }));
    const lookup = async () =>
      rows
        .map(({ encounter: { encounterId } }) => ({
          encounterId,
          run: occupant.encounter.run,
          egreso: { id: Number(encounterId), endPeriod: '2026-07-25T14:28:17-06:00' },
        }))
        .reverse();
    let active = 0;
    let peak = 0;
    const result = await verifyLocalOccupantsByExactEgreso(rows, lookup, {
      fetchDischargeReport: async id => {
        peak = Math.max(peak, ++active);
        await new Promise(resolve => setTimeout(resolve, id === '101' ? 15 : 0));
        active--;
        if (id === '102') throw new Error('sin informe');
        return { base64: 'QQ==' };
      },
      extractText: async () => officialText,
    });
    expect(peak).toBe(4);
    expect(result.verified.map(item => item.encounter.encounterId)).toEqual([
      '101',
      '103',
      '104',
      '105',
    ]);
    expect(result.unresolved).toEqual([rows[1]]);
  });

  it('verifies sparse metadata using the exact official discharge PDF', async () => {
    const fetchReport = vi.fn().mockResolvedValue({ base64: 'QQ==' });
    const result = await verifyLocalOccupantsByExactEgreso([occupant], sparseLookup, {
      fetchDischargeReport: fetchReport,
      extractText: async () => officialText,
    });
    expect(fetchReport).toHaveBeenCalledWith('142083');
    expect(result.unresolved).toEqual([]);
    expect(result.verified).toEqual([
      expect.objectContaining({
        exactEgresoVerified: true,
        dischargeAt: '2026-07-25T14:28:17',
      }),
    ]);
  });

  it.each([
    ['another RUN', officialText.replace('1000106 - 4', '11111111 - 1')],
    ['different discharge minute', officialText.replace('1 4 - 2 8', '1 4 - 2 9')],
    ['incomplete PDF', '1.RUN: 1000106 - 4'],
  ])('does not verify sparse metadata with %s', async (_label, text) => {
    const result = await verifyLocalOccupantsByExactEgreso([occupant], sparseLookup, {
      fetchDischargeReport: async () => ({ base64: 'QQ==' }),
      extractText: async () => text,
    });
    expect(result.verified).toEqual([]);
    expect(result.unresolved).toEqual([occupant]);
  });

  it('does not override an explicit negative administrative discharge', async () => {
    const fetchReport = vi.fn();
    const result = await verifyLocalOccupantsByExactEgreso(
      [occupant],
      async () => [
        {
          ...(await sparseLookup())[0],
          egreso: {
            ...(await sparseLookup())[0].egreso,
            hasAdministrativeDischarge: false,
          },
        },
      ],
      { fetchDischargeReport: fetchReport, extractText: async () => officialText }
    );
    expect(result.verified).toEqual([]);
    expect(fetchReport).not.toHaveBeenCalled();
  });

  it('requires an explicit administrative discharge before verifying the interval', async () => {
    const incomplete = await verifyLocalOccupantsByExactEgreso([occupant], async () => [
      {
        run: '10001064',
        encounterId: '142083',
        egreso: { id: 142083, dateDischarge: '2026-07-25T14:28:00' },
      },
    ]);

    expect(incomplete.verified).toEqual([]);
    expect(incomplete.unresolved).toEqual([occupant]);
  });

  it('accepts an exact episode and RUN with a confirmed administrative discharge', async () => {
    const result = await verifyLocalOccupantsByExactEgreso([occupant], async () => [
      {
        run: '10001064',
        encounterId: '142083',
        egreso: {
          id: 142083,
          dateDischarge: '2026-07-25T14:28:00',
          hasAdministrativeDischarge: true,
        },
      },
    ]);

    expect(result.unresolved).toEqual([]);
    expect(result.verified).toEqual([
      expect.objectContaining({
        bedId: 'NEO1',
        exactEgresoVerified: true,
        dischargeAt: '2026-07-25T14:28:00',
      }),
    ]);
  });
});

describe('historicalSnapshotReconstructionIdentity', () => {
  const emptyRecord = { date: '2026-07-24', beds: {} } as DailyRecord;
  const snapshot: RayenCensusSnapshot = {
    capturedAt: '2026-07-25T13:00:00-06:00',
    facilityId: 1342,
    isComplete: true,
    encounters: [
      {
        encounterId: '142040',
        run: '11.111.111-1',
        firstGivenName: 'Paciente',
        firstFamilyName: 'Trazable',
        admissionDatetime: '2026-07-24T11:00:00-06:00',
      },
    ],
  };

  describe('historical reconstruction identity and clinical-day guards', () => {
    it.each([
      ['17-10-2026 00:19', 0],
      ['18-10-2026 00:19', 1],
      ['invalid', 1],
    ])(
      'scopes an unlinked discharge %s to its census without hiding invalid dates',
      async (fechaEgreso, expected) => {
        const result = await reconstructHistoricalSnapshotAtClose(
          '2026-10-17',
          { ...snapshot, encounters: [] },
          { ...emptyRecord, date: '2026-10-17' },
          [{ run: '11.111.111-1', patientName: 'RN Prueba', fechaEgreso } as EgresoReportRow],
          { fetchReport: vi.fn(), extractText: vi.fn() }
        );
        expect(result.conflicts).toHaveLength(expected);
      }
    );

    it('accepts an exact numeric passport printed under Número de Identificación', async () => {
      const current = DataFactory.createMockDailyRecord('2026-01-01', {
        ...emptyRecord,
        beds: {
          R2: {
            ...createEmptyPatient('R2'),
            patientName: 'Paciente Trazable',
            rut: '9876543',
            documentType: 'Pasaporte',
            clinicalEpisodeId: '142040',
          },
        },
      });
      const result = await reconstructHistoricalSnapshotAtClose(
        current.date,
        { ...snapshot, encounters: [{ ...snapshot.encounters[0], run: '9876543' }] },
        current,
        [],
        {
          fetchReport: async () => ({ base64: 'QQ==' }),
          extractText: async () =>
            'Número de Identificación: 9876543\n24/07/2026 11:00:00 Servicio Estación Recuperación 2 Intermedia R2',
        }
      );
      expect(result.conflicts).toEqual([]);
      expect(result.snapshot.encounters[0]?.run).toBe('9876543');
    });

    it.each(['E9876543', 'F9876543'])(
      'compares the complete foreign identifier in historical flow reports: %s',
      async printedIdentifier => {
        const foreignSnapshot = {
          ...snapshot,
          encounters: [{ ...snapshot.encounters[0], run: 'E9876543' }],
        };
        const result = await reconstructHistoricalSnapshotAtClose(
          emptyRecord.date,
          foreignSnapshot,
          emptyRecord,
          [],
          {
            fetchReport: async () => ({ base64: 'QQ==' }),
            extractText: async () =>
              `Flujo del Paciente Número de Identificación: ${printedIdentifier}\n24/07/2026 11:00:00 Servicio Estación Recuperación 2 Intermedia R2`,
          }
        );
        if (printedIdentifier === 'E9876543') {
          expect(result.conflicts).toEqual([]);
          expect(result.snapshot.encounters[0]).toMatchObject({
            run: 'E9876543',
            verifiedBedPlacement: { bedId: 'R2' },
          });
        } else {
          expect(result.conflicts).toHaveLength(1);
          expect(result.snapshot.encounters).toEqual([]);
        }
      }
    );

    it('rejects a report-backed clinical crib when its maternal relationship would be lost', async () => {
      const cribRecord = asStoredDailyRecordShape({
        date: '2026-07-24',
        beds: {
          H2C1: {
            patientName: '',
            clinicalCrib: {
              patientName: 'RN de Madre',
              rut: '55.555.555-5',
              clinicalEpisodeId: '142901',
              admissionDate: '2026-07-24',
            },
          },
        },
      });
      const rows = [
        {
          run: '55.555.555-5',
          encounterId: '142901',
          patientName: 'RN de Madre',
          bedLabel: 'H2C1',
          servicio: 'Pediatría',
          edad: '1 día',
          destino: 'Domicilio',
          motivo: 'Alta',
          fechaEgreso: '25-07-2026 11:30',
        },
      ] satisfies EgresoReportRow[];
      const fetchReport = vi.fn();

      const result = await reconstructHistoricalSnapshotAtClose(
        '2026-07-24',
        { ...snapshot, encounters: [] },
        cribRecord,
        rows,
        { fetchReport }
      );

      expect(fetchReport).not.toHaveBeenCalled();
      expect(result.conflicts).toEqual([
        expect.objectContaining({ reason: expect.stringContaining('vínculo materno') }),
      ]);
    });

    it('rejects contradictory RUNs for the same live and administrative episode', async () => {
      const rows = [
        {
          run: '66.666.666-6',
          encounterId: '142040',
          patientName: 'Otra Identidad',
          bedLabel: 'H2C2',
          servicio: 'AMQI',
          edad: '40 años',
          destino: 'Domicilio',
          motivo: 'Alta',
          fechaEgreso: '25-07-2026 11:30',
        },
      ] satisfies EgresoReportRow[];
      const fetchReport = vi.fn();

      const result = await reconstructHistoricalSnapshotAtClose(
        '2026-07-24',
        snapshot,
        emptyRecord,
        rows,
        { fetchReport }
      );

      expect(fetchReport).not.toHaveBeenCalled();
      expect(result.conflicts).toEqual([
        expect.objectContaining({ reason: expect.stringContaining('contradice') }),
      ]);
    });

    it('rejects contradictory RUNs for the same local and administrative episode', async () => {
      const localRecord = DataFactory.createMockDailyRecord('2026-07-24', {
        beds: {
          NEO1: {
            ...createEmptyPatient('NEO1'),
            patientName: 'Paciente Local',
            rut: '11.111.111-1',
            clinicalEpisodeId: '142040',
            admissionDate: '2026-07-23',
          },
        },
      });
      const rows = [
        {
          run: '66.666.666-6',
          encounterId: '142040',
          patientName: 'Otra Identidad',
          bedLabel: 'NEO1',
          servicio: 'AMQI',
          edad: '40 años',
          destino: 'Domicilio',
          motivo: 'Alta',
          fechaEgreso: '25-07-2026 11:30',
        },
      ] satisfies EgresoReportRow[];
      const fetchReport = vi.fn();

      const result = await reconstructHistoricalSnapshotAtClose(
        '2026-07-24',
        { ...snapshot, encounters: [] },
        localRecord,
        rows,
        { fetchReport }
      );

      expect(fetchReport).not.toHaveBeenCalled();
      expect(result.snapshot.encounters).toEqual([]);
      expect(result.conflicts).toEqual([
        expect.objectContaining({ reason: expect.stringContaining('contradice') }),
      ]);
    });

    it('does not shift an already corrected early-morning discharge back a second clinical day', async () => {
      const rows = [
        {
          run: '11.111.111-1',
          encounterId: '142040',
          patientName: 'Paciente Trazable',
          bedLabel: 'NEO1',
          servicio: 'AMQI',
          edad: '40 años',
          destino: 'Domicilio',
          motivo: 'Alta',
          fechaEgreso: 'sin usar',
          correctedDay: '2026-07-24',
          correctedTime: '03:00',
        },
      ] satisfies EgresoReportRow[];
      const historicalSnapshot = {
        ...snapshot,
        encounters: [{ ...snapshot.encounters[0], admissionDatetime: '2026-07-23T13:00:00-06:00' }],
      };
      const historicalFlow = `
Flujo del Paciente RUN: 111111111
23/07/2026 13:00:00 Servicio Estación Neo 1 Básica Neo1
`;

      const result = await reconstructHistoricalSnapshotAtClose(
        '2026-07-23',
        historicalSnapshot,
        { ...emptyRecord, date: '2026-07-23' },
        rows,
        {
          fetchReport: async () => ({ base64: 'QQ==' }),
          extractText: async () => historicalFlow,
        }
      );

      expect(result.conflicts).toEqual([]);
      expect(result.snapshot.encounters).toEqual([
        expect.objectContaining({ encounterId: '142040' }),
      ]);
    });

    it('shows one review item when an incomplete report row and a local episode name the same RUN', async () => {
      const localRecord = DataFactory.createMockDailyRecord('2026-07-24', {
        beds: {
          NEO1: {
            ...createEmptyPatient('NEO1'),
            patientName: 'Paciente Duplicado',
            rut: '77.777.777-7',
            clinicalEpisodeId: '142889',
            admissionDate: '2026-07-23',
          },
        },
      });
      const rows = [
        {
          run: '77.777.777-7',
          encounterId: '',
          patientName: 'Paciente Duplicado',
          bedLabel: 'NEO1',
          servicio: 'AMQI',
          edad: '40 años',
          destino: 'Domicilio',
          motivo: 'Alta',
          fechaEgreso: '25-07-2026 11:30',
        },
      ] satisfies EgresoReportRow[];

      const result = await reconstructHistoricalSnapshotAtClose(
        '2026-07-24',
        { ...snapshot, encounters: [] },
        localRecord,
        rows,
        { fetchReport: vi.fn() }
      );

      expect(result.conflicts).toEqual([
        expect.objectContaining({
          code: 'historical-reconstruction',
          patientName: 'Paciente Duplicado',
          source: expect.objectContaining({ encounterId: '142889' }),
        }),
      ]);
    });
  });
});

describe('historicalSyncEvidencePolicy', () => {
  const extension = globalThis as typeof globalThis & {
    HhrCensusSyncHorizonRuntime: { isSupportedTargetDay: (day: string, at: Date) => boolean };
    HhrClinicalDayRuntime: { historyLookbackDays: (day: string, at: Date) => number };
  };

  describe('evidence-driven historical synchronization', () => {
    const now = new Date('2026-10-15T18:00:00Z');

    it.each(['2026-10-14', '2026-09-15', '2026-08-15', '2026-07-09', '2025-10-15'])(
      'keeps HHR and the extension aligned for past date %s without promising available evidence',
      day => {
        expect(resolveCensusSyncTarget(day, now).kind).toBe('historical');
        expect(extension.HhrCensusSyncHorizonRuntime.isSupportedTargetDay(day, now)).toBe(true);
        expect(resolveSyncReportRequest({ date: day } as DailyRecord, now).range).toEqual({
          dateStart: day,
          dateEnd: '2026-10-16',
        });
      }
    );

    it.each(['2026-10-16', '2026-02-31', '', '15-10-2026'])(
      'rejects future or invalid dates consistently: %s',
      day => {
        expect(resolveCensusSyncTarget(day, now).kind).toBe('unsupported');
        expect(extension.HhrCensusSyncHorizonRuntime.isSupportedTargetDay(day, now)).toBe(false);
      }
    );

    it('keeps a repeated historical read wide enough after its successful baseline', () => {
      const policy = createClinicalHistoryReadPolicy(
        '2026-07-09',
        now
      )({
        version: 2,
        fingerprintVersion: 1,
        sources: {
          scales: {
            facts: [],
            lastFullValidationAt: '2026-10-15T17:00:00Z',
            lastFullValidationLookbackDays: 100,
          },
        },
      });
      expect(
        policy.lookbackDays ??
          extension.HhrClinicalDayRuntime.historyLookbackDays('2026-07-09', now)
      ).toBeGreaterThanOrEqual(100);
      expect(policy.fullValidationAt).toBeUndefined();
    });

    it('requests the actual date instead of silently truncating history at 180 days', () => {
      expect(createClinicalHistoryReadPolicy('2025-10-15', now)()).toMatchObject({
        lookbackDays: 367,
        fullValidationAt: now.toISOString(),
      });
    });

    it('uses the Rapa Nui calendar rather than UTC for historical coverage', () => {
      const evening = new Date('2026-10-16T02:00:00Z');
      expect(createClinicalHistoryReadPolicy('2026-07-09', evening)().lookbackDays).toBe(100);
    });
  });
});

describe('historicalUrgencyBedChain', () => {
  const NOW = new Date('2026-10-15T13:00:00-05:00');
  const encounter = (
    encounterId: string,
    run: string,
    bed: string,
    admissionDatetime: string
  ): RayenEncounter => ({
    encounterId,
    run,
    firstGivenName: 'Paciente',
    firstFamilyName: encounterId,
    service: 'Area Medico Quirurgica Indiferenciada',
    room: bed,
    bed,
    admissionDatetime,
  });
  const sources = [
    encounter('142040', '111111111', 'H6C1', '2026-10-05T17:05:00-05:00'),
    encounter('142041', '222222222', 'H6C1', '2026-10-12T11:42:00-05:00'),
    encounter('142042', '333333333', 'R3', '2026-10-15T00:01:00-05:00'),
    encounter('142043', '444444444', 'B1UEA', '2026-10-14T21:30:00-05:00'),
  ];
  const patient = (source: RayenEncounter, bedId: string): PatientData => ({
    ...EMPTY_PATIENT,
    bedId,
    patientName: `Paciente ${source.encounterId}`,
    clinicalEpisodeId: source.encounterId,
    rut: source.run,
    admissionDate: source.admissionDatetime!.slice(0, 10),
    admissionTime: source.admissionDatetime!.slice(11, 16),
    handoffNote: `nota-${source.encounterId}`,
  });
  const currentRecord = (): DailyRecord => ({
    date: '2026-10-14',
    beds: { H6C1: patient(sources[0], 'H6C1'), R3: patient(sources[1], 'R3') },
    discharges: [],
    transfers: [],
    cma: [],
    activeExtraBeds: [],
    lastUpdated: '',
  });
  const flowReports = (lastLocation = 'BOX 4 UEA'): Record<string, string> => ({
    '142040': `RUN: 111111111
05/10/2026 17:05:00 Servicio Hospitalizados H6C1
15/10/2026 01:00:00 Area Medico Quirurgica Hospitalizacion Urgencias BOX 4 UEA Media ${lastLocation}
15/10/2026 08:00:00 Servicio Hospitalizados H3C1`,
    '142041': `RUN: 222222222
12/10/2026 11:42:00 Servicio Hospitalizados R3
15/10/2026 01:10:00 Servicio Hospitalizados H6C1
15/10/2026 09:00:00 Servicio Hospitalizados H2C1`,
    '142042': `RUN: 333333333
15/10/2026 00:01:00 Servicio Hospitalizados R3`,
    '142043': `RUN: 444444444
14/10/2026 21:30:00 Area Medico Quirurgica Hospitalizacion Urgencias BOX 1 UEA Media BOX 1 UEA`,
  });
  const dependencies = (reports = flowReports()) => ({
    fetchReport: async (id: string) => ({ base64: btoa(id) }),
    extractText: async (buffer: ArrayBuffer) => reports[new TextDecoder().decode(buffer)] ?? '',
  });
  const plan = async (
    current: DailyRecord,
    snapshot: RayenCensusSnapshot,
    reports = flowReports()
  ) => {
    const reconstructed = await reconstructHistoricalSnapshotAtClose(
      current.date,
      snapshot,
      current,
      [],
      dependencies(reports)
    );
    return {
      reconstructed,
      diff: reconcileCensus(current, reconstructed.snapshot, { reference: NOW }),
    };
  };
  const apply = (current: DailyRecord, diff: ReturnType<typeof reconcileCensus>) =>
    applyCensusImportDiff(current, diff, {
      now: NOW,
      syncRunId: 'synthetic-historical-urgency',
      idFactory: () => 'synthetic-move',
    });
  const snapshot = (omitFirst: boolean): RayenCensusSnapshot => ({
    facilityId: 1342,
    capturedAt: NOW.toISOString(),
    isComplete: true,
    encounters: omitFirst ? sources.slice(1).reverse() : sources,
    activeBedAssignments: [{ encounterId: '142040', bedId: 'BOX4' }],
  });

  describe('historical hospital-to-urgency movement chain', () => {
    it("does not let today's pavilion location suppress yesterday's verified hospital episode", async () => {
      const current = { ...currentRecord(), beds: { H6C1: patient(sources[0], 'H6C1') } };
      const captured = {
        ...snapshot(false),
        encounters: [{ ...sources[0], room: 'P-R1', bed: 'P-R1' }],
        activeBedAssignments: [{ encounterId: '142040', bedId: 'P-R1' }],
      };
      const reports = {
        '142040': `RUN: 111111111
14/10/2026 20:00:00 Servicio Hospitalizados H6C1
15/10/2026 08:30:00 Servicio Recuperacion Pabellon P-R1`,
      };
      const { reconstructed, diff } = await plan(current, captured, reports);
      expect(reconstructed.conflicts).toEqual([]);
      expect(reconstructed.snapshot.activeBedAssignments).toEqual([]);
      expect(reconstructed.snapshot.encounters[0]).toMatchObject({ room: 'H6C1', bed: 'H6C1' });
      expect(diff.activeClinicalEpisodeIds).toContain('142040');
      expect(diff).toMatchObject({ conflicts: [], moves: [], discharges: [] });
    });

    it.each([
      ['2026-10-14', '2026-10-15', '02:00:00', '01:00:00', '03:00:00'],
      ['2026-10-14', '2026-10-15', '13:00:00', '07:59:59', '08:00:00'],
      ['2026-10-16', '2026-10-17', '11:00:00', '08:30:00', '09:00:00'],
    ])(
      'bounds live conflict evidence by capture and the nursing handoff (%s %s %s)',
      async (day, nextDay, captureTime, moveTime, futureTime) => {
        const current = { ...currentRecord(), date: day };
        const captured = {
          ...snapshot(false),
          encounters: sources.slice(0, 2),
          capturedAt: `${nextDay}T${captureTime}-05:00`,
        };
        const reportDate = nextDay.split('-').reverse().join('/');
        const reports = {
          '142040': `RUN: 111111111
${day.split('-').reverse().join('/')} 20:00:00 Servicio Hospitalizados H6C1
${reportDate} ${moveTime} Servicio Hospitalizados H1C1
${reportDate} ${futureTime} Servicio Hospitalizados H3C1`,
        };
        const replan = (source: RayenCensusSnapshot) =>
          reconcileCensus(current, source, { reference: NOW });
        const resolved = await resolveOccupiedBedTraceabilityChain(
          current,
          captured,
          replan(captured),
          dependencies(reports),
          replan
        );
        expect(resolved.diff.conflicts).toEqual([]);
        expect(resolved.diff.moves).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ fromBedId: 'H6C1', toBedId: 'H1C1' }),
            expect.objectContaining({ fromBedId: 'R3', toBedId: 'H6C1' }),
          ])
        );
        expect(resolved.snapshot.encounters[0].verifiedBedPlacement?.changedAt).toBe(
          `${nextDay}T${moveTime}`
        );
      }
    );

    it.each([false, true])(
      'resolves the night chain, preserves notes and converges (Ficha omission: %s)',
      async omitFirst => {
        const current = currentRecord();
        const before = structuredClone(current);
        const captured = snapshot(omitFirst);
        const { reconstructed, diff } = await plan(current, captured);
        expect(reconstructed.conflicts).toEqual([]);
        expect(diff.conflicts).toEqual([]);
        expect(diff.moves).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ fromBedId: 'H6C1', toBedId: 'BOX4' }),
            expect.objectContaining({ fromBedId: 'R3', toBedId: 'H6C1' }),
          ])
        );
        expect(diff.admissions.map(entry => entry.bedId)).toEqual(
          expect.arrayContaining(['R3', 'BOX1'])
        );
        const applied = apply(current, diff);
        expect(applied.skipped).toEqual([]);
        expect(applied.record.beds.BOX4).toMatchObject({
          clinicalEpisodeId: '142040',
          handoffNote: 'nota-142040',
        });
        expect(applied.record.beds.H6C1).toMatchObject({
          clinicalEpisodeId: '142041',
          handoffNote: 'nota-142041',
        });
        expect(applied.record.beds.R3).toMatchObject({
          clinicalEpisodeId: '142042',
          admissionDate: '2026-10-15',
          admissionTime: '00:01',
        });
        expect(applied.record.beds.BOX1.clinicalEpisodeId).toBe('142043');
        expect(applied.record.discharges).toEqual([]);
        expect(current).toEqual(before);
        const repeated = await plan(applied.record, captured);
        expect(repeated.reconstructed.conflicts).toEqual([]);
        expect(repeated.diff).toMatchObject({
          moves: [],
          admissions: [],
          discharges: [],
          conflicts: [],
        });
      }
    );

    it.each(['BOX 5 UEA', 'DESCONOCIDA'])(
      'keeps the occupied chain intact when the official destination is %s',
      async destination => {
        const current = currentRecord();
        const { reconstructed, diff } = await plan(
          current,
          snapshot(false),
          flowReports(destination)
        );
        expect(reconstructed.conflicts).toHaveLength(1);
        expect(diff.conflicts).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ bedId: 'H6C1' }),
            expect.objectContaining({ bedId: 'R3' }),
          ])
        );
        const applied = apply(current, diff);
        expect(applied.record.beds.H6C1.clinicalEpisodeId).toBe('142040');
        expect(applied.record.beds.R3.clinicalEpisodeId).toBe('142041');
        expect(applied.record.discharges).toEqual([]);
      }
    );
  });
});
