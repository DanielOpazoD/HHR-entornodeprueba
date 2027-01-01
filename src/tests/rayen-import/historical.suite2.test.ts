import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { EgresoLookupTarget } from '@/features/rayen-import/contracts/egresoLookup';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import type { RayenCensusSnapshot } from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import { enrichReportOnlyDischarges } from '@/features/rayen-import/workflow/enrichReportOnlyDischarges';
import { readHistoricalPatientFlow } from '@/features/rayen-import/domain/historicalFlowAuthorizationRecovery';
import { verifyLocalOccupantsByExactEgreso } from '@/features/rayen-import/workflow/historicalLocalEgresoEvidence';
import { reconstructHistoricalSnapshotAtClose } from '@/features/rayen-import/workflow/historicalSnapshotReconstruction';
import { previousCensusEgresoCandidates } from '@/features/rayen-import/domain/previousCensusEgresoCandidates';
import {
  computePreviousDayEdits,
  fileCrossDayCorrections,
} from '@/features/rayen-import/workflow/previousDayCorrections';
import { planRayenCensusImport } from '@/features/rayen-import/importRayenCensusUseCase';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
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
        const fetchReport = vi.fn().mockResolvedValue(first),
          lookupEgresos = vi.fn();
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
      // Each selected census closes the following morning. The 19/09 10:00 move is after the
      // 18/09 census closes on Saturday at 09:00, but before the 19/09 census closes on Sunday.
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

  describe('historical local egreso evidence', () => {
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
});
