import {
  currentDay,
  documentary,
  historicalDay,
  now,
  parsedSource,
  patient,
} from './dailyCudyrRecovery.fixtures';
import { EMPTY_PATIENT } from '@/constants/patient';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { createClinicalCudyrCoordinator } from '@/features/rayen-import/services/clinicalCudyrCoordinator';
import {
  dedupeDischargesByBed,
  finalizeDischargePlan,
} from '@/features/rayen-import/domain/dischargePlanInvariants';
import { assertDocumentaryCudyrTarget } from '@/features/rayen-import/domain/documentaryCudyr';
import {
  indexReportOccupancy,
  resolveReportedOccupant,
} from '@/features/rayen-import/domain/egresoReportPolicy';
import { resolveHistoricalCudyrBatchOperation } from '@/features/rayen-import/domain/historicalCudyrPatch';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { collectDailyCudyrRecoveryEpisodes } from '@/features/rayen-import/workflow/dailyCudyrRecoveryReader';
import { resolveReportDischarge } from '@/features/rayen-import/domain/egresoReportStamps';
import {
  planDailyCudyrGaps,
  recoverDailyCudyrGap,
} from '@/features/rayen-import/services/dailyCudyrRecoveryPlan';
import { DailyRecordSchema } from '@/schemas/zodSchemas';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { describe, expect, it, vi } from 'vitest';

describe('resolveReportDischarge', () => {
  it.each([
    ['R1', 'Domicilio', 'Vivo', 'alta'],
    ['CMA R1', 'Domicilio', 'Vivo', 'cma'],
    ['CMA R1', 'Traslado a otro hospital', 'Vivo', 'traslado'],
    ['R1', 'Domicilio', 'Fallecido', 'alta'],
    ['CMA R1', 'CMA', 'Fallecido', 'cma'],
  ] as const)(
    'preserves the official outcome for %s / %s / %s',
    (bedLabel, destino, status, kind) => {
      const row = {
        run: '100001314',
        patientName: 'Ejemplo',
        edad: '',
        servicio: '',
        motivo: '',
        fechaEgreso: '09-07-2026 19:42',
        bedLabel,
        destino,
        dischargeStatus: status,
      };
      expect(resolveReportDischarge(row, { admissionDate: '2026-07-09' })).toEqual({
        kind,
        status,
      });
    }
  );

  it('classifies an overnight CMA patient discharged at 05:00 the next morning as hospital alta (not CMA)', () => {
    const row = {
      run: '100001314',
      patientName: 'Ejemplo Pernocta',
      edad: '',
      servicio: '',
      motivo: 'Alta hospitalaria',
      fechaEgreso: '09-07-2026 07:00', // mainland 07:00 = Rapa Nui 05:00 on 2026-07-09 (clinical day 2026-07-08)
      correctedDay: '2026-07-08',
      correctedTime: '05:00',
      correctedCalendarDay: '2026-07-09',
      bedLabel: 'CMA R1',
      destino: 'Domicilio',
      dischargeStatus: 'Vivo' as const,
    };
    expect(
      resolveReportDischarge(row, { bedId: 'R1', location: 'CMA', admissionDate: '2026-07-08' })
    ).toEqual({
      kind: 'alta',
      status: 'Vivo',
    });
  });

  it('classifies a patient converted to a regular ward bed as hospital alta even with a stale CMA report label', () => {
    const row = {
      run: '100001314',
      patientName: 'Ejemplo Convertido',
      edad: '',
      servicio: '',
      motivo: 'Alta hospitalaria',
      fechaEgreso: '09-07-2026 19:00',
      bedLabel: 'CMA R1',
      destino: 'Domicilio',
      dischargeStatus: 'Vivo' as const,
    };
    expect(
      resolveReportDischarge(row, {
        bedId: 'R1',
        location: 'Medicina',
        admissionDate: '2026-07-09',
      })
    ).toEqual({
      kind: 'alta',
      status: 'Vivo',
    });
  });
});

describe('dischargePlanInvariants', () => {
  type Discharge = CensusImportDiff['discharges'][number];

  const RUN = '10.000.116-0';

  const record: DailyRecord = {
    date: '2026-09-02',
    beds: {
      H5C1: {
        ...EMPTY_PATIENT,
        bedId: 'H5C1',
        patientName: 'Torol Vovipevi',
        rut: RUN,
        clinicalEpisodeId: '1001',
        admissionDate: '2026-08-31',
        admissionTime: '10:00',
        clinicalCrib: {
          ...EMPTY_PATIENT,
          bedId: 'H5C1',
          bedMode: 'Cuna',
          patientName: 'Rn De Torol Vovipevi',
          rut: RUN,
          clinicalEpisodeId: '1002',
          admissionDate: '2026-08-31',
        },
      },
    },
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  };

  const { occupied, occupiedCribs } = indexReportOccupancy(record);

  const discharge = (overrides: Partial<Discharge>): Discharge => ({
    bedId: 'H5C1',
    rut: RUN,
    patientName: 'Torol Vovipevi',
    kind: 'alta',
    status: 'Vivo',
    reason: 'administrative-discharge',
    encounterId: '1001',
    ...overrides,
  });

  describe('resolveReportedOccupant', () => {
    it('el episodio exacto de la madre resuelve su cama', () => {
      expect(resolveReportedOccupant(occupied, occupiedCribs, RUN, '1001')?.bedId).toBe('H5C1');
    });

    it('el episodio exacto de la CUNA no cae al RUN de la madre (era el origen del alta duplicada)', () => {
      expect(resolveReportedOccupant(occupied, occupiedCribs, RUN, '1002')).toBeUndefined();
    });

    it('una cama principal con el episodio exacto gana sobre una cuna rancia con el mismo episodio', () => {
      const promoted: DailyRecord = {
        ...record,
        beds: {
          ...record.beds,
          H5C2: {
            ...EMPTY_PATIENT,
            bedId: 'H5C2',
            patientName: 'Rn De Torol Vovipevi',
            rut: RUN,
            clinicalEpisodeId: '1002',
            admissionDate: '2026-08-31',
            admissionTime: '13:00',
          },
        },
      };
      const index = indexReportOccupancy(promoted);
      expect(resolveReportedOccupant(index.occupied, index.occupiedCribs, RUN, '1002')?.bedId).toBe(
        'H5C2'
      );
    });

    it('sin episodio o con un episodio desconocido, conserva la resolución por RUN', () => {
      expect(resolveReportedOccupant(occupied, occupiedCribs, RUN, '')?.bedId).toBe('H5C1');
      expect(resolveReportedOccupant(occupied, occupiedCribs, RUN, undefined)?.bedId).toBe('H5C1');
      expect(resolveReportedOccupant(occupied, occupiedCribs, RUN, '9999')?.bedId).toBe('H5C1');
      expect(resolveReportedOccupant(occupied, occupiedCribs, '11.111.111-1', '')).toBeUndefined();
    });
  });

  describe('dedupeDischargesByBed', () => {
    it('conserva un solo egreso por cama y prefiere el del episodio del ocupante actual', () => {
      const first = discharge({});
      const duplicate = discharge({ encounterId: '1002' });
      const other = discharge({ bedId: 'H5C2', rut: '11.111.111-1', encounterId: '2001' });
      expect(dedupeDischargesByBed([first, duplicate, other], record)).toEqual([first, other]);
      // Si el primero no es el del ocupante y el segundo sí, gana el segundo.
      expect(dedupeDischargesByBed([duplicate, first, other], record)).toEqual([first, other]);
      // Sin episodio en la cama, gana el primero.
      const noEpisode: DailyRecord = {
        ...record,
        beds: { H5C1: { ...record.beds.H5C1!, clinicalEpisodeId: '' } },
      };
      expect(dedupeDischargesByBed([duplicate, first], noEpisode)).toEqual([duplicate]);
      expect(dedupeDischargesByBed([], record)).toEqual([]);
    });
  });

  // A fallback/report can arrive after the first preview already inferred the RN departure.
  describe('explicit newborn outcome precedence', () => {
    it.each([true, false])(
      'removes an earlier inferred association for the exact reported episode (complete=%s)',
      snapshotComplete => {
        const associated = { clinicalEpisodeId: '1002', patientName: 'RN sintético', rut: RUN };
        const entry = discharge({ associatedClinicalCrib: associated });
        const report = {
          encounterId: '1002',
          run: RUN,
          patientName: 'RN sintético',
          bedLabel: 'Cuna H5C1',
          destino: 'Domicilio',
          fechaEgreso: '02-09-2026 11:21',
          kind: 'alta' as const,
          status: 'Vivo' as const,
          fromClinicalCrib: true,
        };
        const diff: CensusImportDiff = {
          snapshotComplete,
          admissions: [],
          updates: [],
          moves: [],
          discharges: [],
          pendingAdministrativeDischarges: [],
          conflicts: [],
          unchangedCount: 0,
          summary: {
            admissions: 0,
            updates: 0,
            moves: 0,
            discharges: 0,
            pendingAdministrativeDischarges: 0,
            conflicts: 0,
            unchanged: 0,
          },
          reportEgresos: [report],
        };
        const final = finalizeDischargePlan(diff, [entry], record);
        expect(final).toHaveLength(1);
        expect(final[0].associatedClinicalCrib).toBeUndefined();
        expect(entry.associatedClinicalCrib).toBe(associated);
        const earlierDay = finalizeDischargePlan(
          { ...diff, reportEgresos: [{ ...report, correctedDay: '2026-09-01' }] },
          [entry],
          record
        );
        expect(earlierDay[0].associatedClinicalCrib).toBeUndefined();
        const historicalBoth = finalizeDischargePlan(
          {
            ...diff,
            activeClinicalEpisodeIds: ['1002'],
            reportEgresos: [{ ...report, correctedDay: '2026-09-01' }],
          },
          [{ ...entry, associatedClinicalCrib: undefined, correctedDay: '2026-09-01' }],
          record
        );
        expect(historicalBoth[0].associatedClinicalCrib).toBeUndefined();
        expect(historicalBoth[0].independentClinicalCribOutcome).toEqual({
          clinicalEpisodeId: '1002',
          correctedDay: '2026-09-01',
        });
        const futureDay = finalizeDischargePlan(
          { ...diff, reportEgresos: [{ ...report, correctedDay: '2026-09-03' }] },
          [entry],
          record
        );
        expect(futureDay[0].associatedClinicalCrib?.clinicalEpisodeId).toBe('1002');
        const unrelated = finalizeDischargePlan(
          {
            ...diff,
            reportEgresos: [{ ...report, encounterId: 'another-episode' }],
          },
          [entry],
          record
        );
        expect(unrelated[0].associatedClinicalCrib?.clinicalEpisodeId).toBe('1002');
      }
    );
  });
});

describe('documentaryCudyrPreservation', () => {
  const official = {
    category: 'D1',
    recordedDate: '2026-10-26',
    source: 'Eloísa · Gestión de Camas',
  };

  describe('accepted documentary CUDYR authority', () => {
    it('preserves the accepted result against a later ordinary live capture without counting an administrative override', async () => {
      const onAdministrativeOverridePreserved = vi.fn();
      const subject = { ...patient(), evaluationScores: { cudyr: documentary() } };
      const coordinator = createClinicalCudyrCoordinator({
        censusDate: '2026-10-26',
        clinicalEpisodeIds: [subject.clinicalEpisodeId],
        source: {
          historyAvailable: true,
          map: new Map([
            [
              subject.clinicalEpisodeId,
              {
                encId: subject.clinicalEpisodeId,
                source: 'gestion_camas',
                crdValue: 'D1',
                crdDateTime: '2026-10-27T03:00:00-05:00',
              },
            ],
          ]),
        },
        enqueueWrite: operation => operation(),
        onPersistenceEvidence: vi.fn(),
        onRetries: vi.fn(),
        onHistoricalPatch: vi.fn(),
        onAdministrativeOverridePreserved,
        onError: vi.fn(),
      });
      const result = await coordinator.apply(subject, subject.clinicalEpisodeId, 'R1');
      expect(result.patient.evaluationScores?.cudyr).toEqual(documentary());
      expect(onAdministrativeOverridePreserved).not.toHaveBeenCalled();
    });
    it('does not propose a historical replacement for a documentary result', () => {
      const record = historicalDay();
      record.beds.R1.evaluationScores = { cudyr: documentary() };
      expect(
        resolveHistoricalCudyrBatchOperation(record, patient().clinicalEpisodeId, official)
      ).toEqual({
        matched: true,
        operation: null,
      });
      expect(
        resolveHistoricalCudyrBatchOperation(record, patient().clinicalEpisodeId, official)
      ).toEqual({ matched: true, operation: null });
    });
    it('accepts equivalent document formatting and full-name token order without changing the proof', () => {
      const record = historicalDay();
      record.beds.R1.rut = '11111111-1';
      record.beds.R1.patientName = 'Sintetico Paciente';
      expect(() =>
        assertDocumentaryCudyrTarget(record, record.beds.R1, documentary())
      ).not.toThrow();
    });
    it.each(['documentType', 'neonatalMaternalRut'])(
      'retains the %s marker from a sparse movement after schema readback',
      marker => {
        const record = historicalDay();
        const movement = {
          ...currentDay().discharges[0],
          originalData: undefined,
          ...(marker === 'documentType'
            ? { documentType: 'Pasaporte' }
            : { neonatalMaternalRut: patient().rut }),
        };
        const reread = DailyRecordSchema.parse({ ...record, discharges: [movement] });
        const gap = {
          date: record.date,
          sourceDate: '2026-10-27',
          clinicalEpisodeId: patient().clinicalEpisodeId,
          patient: reread.beds.R1,
        };
        expect(recoverDailyCudyrGap(gap, [reread], parsedSource())).toEqual({
          kind: 'attribution_unreliable',
        });
        expect(() => assertDocumentaryCudyrTarget(reread, reread.beds.R1, documentary())).toThrow(
          /evidencia/
        );
      }
    );
    it('uses movement snapshots only as identity context, never as a score or occupancy source', () => {
      const record = historicalDay();
      record.discharges = [
        {
          ...currentDay().discharges[0],
          originalData: {
            ...patient(),
            evaluationScores: { cudyr: { ...documentary(), category: 'D1' } },
          },
        },
      ];
      const before = structuredClone(record);
      const gap = {
        date: record.date,
        sourceDate: '2026-10-27',
        clinicalEpisodeId: patient().clinicalEpisodeId,
        patient: record.beds.R1,
      };
      const source = parsedSource();
      expect(
        recoverDailyCudyrGap(gap, [record], {
          ...source,
          report: { ...source.report, patients: [] },
        })
      ).toEqual({ kind: 'documentary_inconclusive' });
      expect(recoverDailyCudyrGap(gap, [record], source)).toEqual({
        kind: 'recovered',
        cudyr: documentary(),
      });
      expect(
        planDailyCudyrGaps(
          [{ ...record, beds: {} }],
          [patient().clinicalEpisodeId],
          {
            map: new Map(),
            historyAvailable: true,
          },
          now()
        )
      ).toEqual([]);
      expect(record).toEqual(before);
    });
    it('isolates a conflict on a new occupant from the discharged episode and blocks a conflict on that episode', () => {
      const record = currentDay();
      record.beds = { R1: { ...patient(), clinicalEpisodeId: 'new-occupant' } };
      const input = {
        acceptedRecord: record,
        currentRecord: record,
        pendingEpisodeIds: [patient().clinicalEpisodeId],
      };
      expect(
        collectDailyCudyrRecoveryEpisodes({
          ...input,
          conflicts: [
            { bedId: 'R1', clinicalEpisodeId: 'new-occupant', reason: 'synthetic conflict' },
          ],
        })
      ).toEqual([patient().clinicalEpisodeId]);
      expect(
        collectDailyCudyrRecoveryEpisodes({
          ...input,
          conflicts: [
            {
              bedId: 'R1',
              clinicalEpisodeId: patient().clinicalEpisodeId,
              reason: 'synthetic conflict',
            },
          ],
        })
      ).toEqual([]);
    });
  });
});

describe('durableCollisionDischargePrecedence', () => {
  const fixture = () => {
    const cma: RayenEncounter = {
      encounterId: 'CMA-R3',
      run: '111111111',
      firstGivenName: 'Paciente CMA',
      firstFamilyName: 'Prueba',
      admissionDatetime: '2026-08-21T08:00:00-06:00',
      service: 'Área quirúrgica indiferenciada',
      room: 'CMA R3',
      bed: 'CMAR3',
    };
    const hospital: RayenEncounter = {
      ...cma,
      encounterId: 'MQ-R3',
      run: '222222222',
      firstGivenName: 'Paciente Hospitalizado',
      service: 'Área Médico Quirúrgica Indiferenciada',
      room: 'R3',
      bed: 'R3',
    };
    // Persisted state from the former forced-choice policy, rather than asking the new planner
    // to create an obsolete removal decision.
    const current: DailyRecord = {
      date: '2026-08-21',
      beds: {
        R3: {
          ...EMPTY_PATIENT,
          bedId: 'R3',
          patientName: 'Paciente CMA Prueba',
          rut: cma.run,
          clinicalEpisodeId: cma.encounterId,
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated: '',
      rayenBedCollisionResolutions: [
        {
          id: 'R3:CMA-R3:MQ-R3',
          selectedEpisodeId: 'CMA-R3',
          otherEpisodeId: 'MQ-R3',
          otherDisposition: { kind: 'remove' },
        },
      ],
    };
    const snapshot: RayenCensusSnapshot = {
      capturedAt: '2026-08-21T12:00:00-06:00',
      facilityId: 1342,
      encounters: [cma, hospital],
      isComplete: true,
    };
    return { current, snapshot };
  };
  const context = () => ({
    idFactory: () => 'movement-1',
    now: new Date('2026-08-21T12:30:00-06:00'),
    actor: 'Nurse Test',
    syncRunId: 'run-durable-collision-discharge',
  });
  const addDischarge = (diff: CensusImportDiff, bedId: string) =>
    diff.discharges.push({
      bedId,
      rut: '111111111',
      patientName: 'Paciente CMA Prueba',
      kind: 'alta',
      status: 'Vivo',
      reason: 'administrative-discharge',
      encounterId: 'CMA-R3',
      expectedOccupant: { clinicalEpisodeId: 'CMA-R3', rut: '111111111' },
    });

  describe('existing collision receipts during migration to separate CMA assignments', () => {
    it('keeps stale-discharge protection while retaining both active source episodes', () => {
      const { current, snapshot } = fixture();
      const diff = reconcileCensus(current, snapshot);
      addDischarge(diff, 'R3');
      const result = applyCensusImportDiff(current, diff, context());
      expect(diff.retainedBedCollisionResolutions).toContainEqual(
        expect.objectContaining({ id: 'R3:CMA-R3:MQ-R3', selectedEpisodeId: 'CMA-R3' })
      );
      expect(result.record.beds.CMA_R3.clinicalEpisodeId).toBe('CMA-R3');
      expect(result.record.beds.R3.clinicalEpisodeId).toBe('MQ-R3');
      expect(result.record.discharges).toEqual([]);
      expect(result.skipped).toEqual([]);
    });

    it('permits a verified discharge once the selected episode is no longer active', () => {
      const { current, snapshot } = fixture();
      const first = applyCensusImportDiff(current, reconcileCensus(current, snapshot), context());
      const later = reconcileCensus(first.record, {
        ...snapshot,
        capturedAt: '2026-08-21T18:00:00-06:00',
        encounters: [snapshot.encounters[1]],
      });
      addDischarge(later, 'CMA_R3');
      const result = applyCensusImportDiff(first.record, later, context());
      expect(later.retainedBedCollisionResolutions).toEqual([]);
      expect(result.record.beds.CMA_R3).toEqual(createEmptyPatient('CMA_R3'));
      expect(result.record.beds.R3.clinicalEpisodeId).toBe('MQ-R3');
      expect(result.record.discharges).toHaveLength(1);
    });
  });
});
