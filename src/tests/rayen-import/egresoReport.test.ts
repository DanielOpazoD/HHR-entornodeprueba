import { recordedOutcomes } from '@/features/rayen-import/domain/censusDischargeHistory';
import { describe, expect, it } from 'vitest';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import { mapDestinoDeAlta } from '@/features/rayen-import/domain/egresoReportStamps';
import { requiresReview } from '@/features/rayen-import/domain/reconcileCensus';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';

const patient = (rut: string, patientName = 'Paciente'): PatientData => ({
  ...EMPTY_PATIENT,
  patientName,
  rut,
  bedId: 'R2',
});

const makeRecord = (
  beds: DailyRecord['beds'] = {},
  movements: Partial<Pick<DailyRecord, 'discharges' | 'transfers' | 'cma'>> = {}
): DailyRecord => ({
  date: '2026-07-14',
  beds,
  discharges: movements.discharges ?? [],
  transfers: movements.transfers ?? [],
  cma: movements.cma ?? [],
  lastUpdated: '',
  activeExtraBeds: [],
});

const makeDiff = (over: Partial<CensusImportDiff> = {}): CensusImportDiff => ({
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
  ...over,
});

const row = (over: Partial<EgresoReportRow>): EgresoReportRow => ({
  run: '',
  patientName: '',
  bedLabel: '',
  servicio: '',
  edad: '',
  destino: '',
  motivo: '',
  fechaEgreso: '14-07-2026  12:00',
  ...over,
});

describe('mapDestinoDeAlta', () => {
  it('maps the three statistical destinations and deceased status', () => {
    expect(mapDestinoDeAlta('Domicilio', 'Alta hospitalaria')).toEqual({
      kind: 'alta',
      status: 'Vivo',
    });
    expect(mapDestinoDeAlta('Trasladó a otro establecimiento').kind).toBe('traslado');
    expect(mapDestinoDeAlta('Cirugía Mayor Ambulatoria').kind).toBe('cma');
    expect(mapDestinoDeAlta('Fallecido').status).toBe('Fallecido');
  });
});
describe('applyEgresoReport', () => {
  it('preserves the exact episode death flag for an occupied bed instead of defaulting to alive', () => {
    const current = makeRecord({ R2: { ...patient('11111111-1'), clinicalEpisodeId: 'case-1' } });
    const result = applyEgresoReport(
      makeDiff(),
      [
        row({
          run: '11111111-1',
          encounterId: 'case-1',
          destino: 'Domicilio',
          dischargeStatus: 'Fallecido',
        }),
      ],
      current
    );
    expect(result.discharges).toMatchObject([{ status: 'Fallecido', encounterId: 'case-1' }]);
  });

  it('creates the definitive movement for an occupied patient and removes provisional Ficha plans', () => {
    const current = makeRecord({ R2: patient('10.000.112-8', 'Isidora Soto') });
    const diff = makeDiff({
      updates: [
        {
          bedId: 'R2',
          rut: '10.000.112-8',
          patientName: 'Isidora Soto',
          changes: [],
          patient: current.beds.R2,
          source: {} as never,
        },
      ],
      pendingAdministrativeDischarges: [
        {
          bedId: 'R2',
          rut: '10.000.112-8',
          patientName: 'Isidora Soto',
          signal: 'clinical-closure',
          encounterId: '141704',
          verification: {
            medicalEpicrisis: 'not-detected',
            nursingEpicrisis: 'unknown',
            hospitalDischarge: 'unknown',
          },
        },
      ],
    });
    const enriched = applyEgresoReport(
      diff,
      [row({ run: '10000112-8', destino: 'Traslado a otro hospital' })],
      current
    );

    expect(enriched.discharges[0]).toMatchObject({
      bedId: 'R2',
      kind: 'traslado',
      reason: 'administrative-discharge',
      verification: {
        hospitalDischarge: 'confirmed',
        medicalEpicrisis: 'confirmed',
        nursingEpicrisis: 'confirmed',
      },
    });
    expect(enriched.updates).toHaveLength(0);
    expect(enriched.pendingAdministrativeDischarges).toHaveLength(0);
    expect(requiresReview(enriched)).toBe(false);
  });

  it('removes an administratively discharged patient from the unchanged aggregate', () => {
    const current = makeRecord({ R2: patient('10.000.112-8', 'Isidora Soto') });
    const enriched = applyEgresoReport(
      makeDiff({
        unchangedCount: 1,
        summary: {
          admissions: 0,
          updates: 0,
          moves: 0,
          discharges: 0,
          pendingAdministrativeDischarges: 0,
          conflicts: 0,
          unchanged: 1,
        },
      }),
      [row({ run: '10000112-8', destino: 'Domicilio' })],
      current
    );

    expect(enriched.unchangedCount).toBe(0);
    expect(enriched.summary.unchanged).toBe(0);
    expect(enriched.summary.discharges).toBe(1);
  });

  it.each(['CMA R1', 'CMA R2', 'CMA R3', 'CMA R4', 'CMA NEO1', 'CMA NEO2'])(
    'classifies a same-day administrative discharge from report bed %s as CMA',
    bedLabel => {
      const current = makeRecord({
        R2: {
          ...patient('10.000.112-8', 'Isidora Soto'),
          admissionDate: '2026-07-14',
        },
      });
      const enriched = applyEgresoReport(
        makeDiff(),
        [
          row({
            run: '10000112-8',
            bedLabel,
            destino: 'Domicilio',
            fechaEgreso: '14-07-2026  12:00',
          }),
        ],
        current
      );

      expect(enriched.discharges[0]).toMatchObject({
        bedId: 'R2',
        kind: 'cma',
        reason: 'administrative-discharge',
      });
    }
  );

  it('classifies CMA from the Eloísa source location even when the report prints physical bed R1', () => {
    const current = makeRecord({
      R1: {
        ...patient('10.000.112-8', 'Isidora Soto'),
        bedId: 'R1',
        admissionDate: '2026-07-14',
        location: 'Área quirúrgica indiferenciada / CMA R1 / CMA R1',
      },
    });
    const enriched = applyEgresoReport(
      makeDiff(),
      [row({ run: '10000112-8', bedLabel: 'R1', destino: 'Domicilio' })],
      current
    );

    expect(enriched.discharges[0]?.kind).toBe('cma');
  });

  it('does not confuse ordinary R1 with CMA R1', () => {
    const current = makeRecord({
      R1: {
        ...patient('10.000.112-8', 'Isidora Soto'),
        bedId: 'R1',
        admissionDate: '2026-07-14',
        location: 'Área Médico Quirúrgica Indiferenciada / Recuperación 1 / R1',
      },
    });
    const enriched = applyEgresoReport(
      makeDiff(),
      [row({ run: '10000112-8', bedLabel: 'R1', destino: 'Domicilio' })],
      current
    );

    expect(enriched.discharges[0]?.kind).toBe('alta');
  });

  it('keeps a CMA-bed discharge as a regular alta when the admission was on a previous day', () => {
    const current = makeRecord({
      R2: {
        ...patient('10.000.112-8'),
        admissionDate: '2026-07-13',
      },
    });
    const enriched = applyEgresoReport(
      makeDiff(),
      [row({ run: '10000112-8', bedLabel: 'CMA R2', destino: 'Domicilio' })],
      current
    );

    expect(enriched.discharges[0]?.kind).toBe('alta');
  });

  it('preserves an explicit transfer from a CMA bed instead of hiding it as CMA', () => {
    const current = makeRecord({
      R2: {
        ...patient('10.000.112-8'),
        admissionDate: '2026-07-14',
      },
    });
    const enriched = applyEgresoReport(
      makeDiff(),
      [row({ run: '10000112-8', bedLabel: 'CMA R2', destino: 'Traslado a otro hospital' })],
      current
    );

    expect(enriched.discharges[0]?.kind).toBe('traslado');
  });

  it('preserves a death from a CMA bed instead of classifying it as ambulatory CMA', () => {
    const current = makeRecord({
      R2: {
        ...patient('10.000.112-8'),
        admissionDate: '2026-07-14',
      },
    });
    const enriched = applyEgresoReport(
      makeDiff(),
      [
        row({
          run: '10000112-8',
          bedLabel: 'CMA R2',
          destino: 'Domicilio',
          motivo: 'Fallecido',
        }),
      ],
      current
    );

    expect(enriched.discharges[0]).toMatchObject({ kind: 'alta', status: 'Fallecido' });
  });

  it('surfaces an administrative egreso not represented in HHR for review', () => {
    const enriched = applyEgresoReport(
      makeDiff(),
      [
        row({
          run: '10.000.128-4',
          patientName: 'LESUVU  LEMEF APEGIVUC',
          bedLabel: 'Neo2',
          destino: 'Domicilio',
        }),
      ],
      makeRecord()
    );
    expect(enriched.reportEgresos?.[0]).toMatchObject({
      patientName: 'Lesuvu Lemef Apegivuc',
      bedLabel: 'NEO2',
      kind: 'alta',
    });
    expect(requiresReview(enriched)).toBe(true);
  });

  it('normalizes an Urgencias box in the administrative egreso report', () => {
    const enriched = applyEgresoReport(
      makeDiff(),
      [row({ run: '10.000.128-4', patientName: 'Paciente Box', bedLabel: 'B1UEA' })],
      makeRecord()
    );

    expect(enriched.reportEgresos?.[0]?.bedLabel).toBe('BOX1');
  });

  it('does not duplicate a RUN already represented by a movement', () => {
    const current = makeRecord({}, { discharges: [{ rut: '10.000.128-4' } as never] });
    const enriched = applyEgresoReport(
      makeDiff(),
      [row({ run: '10.000.128-4', destino: 'Domicilio' })],
      current
    );
    expect(enriched.discharges).toHaveLength(0);
    expect(enriched.reportEgresos ?? []).toHaveLength(0);
  });

  it('does not let a legacy movement suppress a later exact episode', () => {
    const current = makeRecord({}, { discharges: [{ rut: '10.000.128-4' } as never] });
    const enriched = applyEgresoReport(
      makeDiff(),
      [row({ run: '10.000.128-4', encounterId: 'NEW-EPISODE', destino: 'Domicilio' })],
      current
    );

    expect(enriched.reportEgresos).toEqual([
      expect.objectContaining({ encounterId: 'NEW-EPISODE' }),
    ]);
  });

  it('discharges a RUN-less occupied principal by exact episode', () => {
    const exactPatient = { ...patient('', 'Paciente NN'), clinicalEpisodeId: 'EXACT-EPISODE' };
    const enriched = applyEgresoReport(
      makeDiff(),
      [row({ run: '', encounterId: 'EXACT-EPISODE', destino: 'Domicilio' })],
      makeRecord({ R2: exactPatient })
    );

    expect(enriched.discharges).toEqual([
      expect.objectContaining({ bedId: 'R2', encounterId: 'EXACT-EPISODE' }),
    ]);
    expect(enriched.reportEgresos ?? []).toHaveLength(0);
  });

  it('does not subtract unrelated unchanged patients for a planned RUN-less episode', () => {
    const exactPatient = { ...patient('', 'Paciente NN'), clinicalEpisodeId: 'EXACT-EPISODE' };
    const diff = makeDiff({
      unchangedCount: 1,
      summary: { ...makeDiff().summary, updates: 1, unchanged: 1 },
      updates: [
        {
          bedId: 'R2',
          rut: '',
          patientName: 'Paciente NN',
          changes: [],
          patient: exactPatient,
          source: { encounterId: 'EXACT-EPISODE' } as never,
        },
      ],
    });
    const enriched = applyEgresoReport(
      diff,
      [row({ run: '', encounterId: 'EXACT-EPISODE', destino: 'Domicilio' })],
      makeRecord({ R2: exactPatient })
    );

    expect(enriched.summary.unchanged).toBe(1);
  });

  it('deduplicates an exact episode even when the stored RUN differs', () => {
    const current = makeRecord(
      {},
      {
        discharges: [{ rut: '1-9', clinicalEpisodeId: 'EXACT-EPISODE' } as never],
      }
    );
    const enriched = applyEgresoReport(
      makeDiff(),
      [row({ run: '22-5', encounterId: 'EXACT-EPISODE', destino: 'Domicilio' })],
      current
    );

    expect(enriched.reportEgresos ?? []).toHaveLength(0);
  });

  it('removes a planned operation by exact episode even when report RUN differs', () => {
    const exactPatient = {
      ...patient('10.000.128-4', 'Paciente Exacto'),
      clinicalEpisodeId: 'EXACT-EPISODE',
    };
    const enriched = applyEgresoReport(
      makeDiff({
        moves: [
          {
            fromBedId: 'R2',
            toBedId: 'R3',
            rut: exactPatient.rut,
            patientName: exactPatient.patientName,
            source: { encounterId: 'EXACT-EPISODE' } as never,
          },
        ],
      }),
      [row({ run: '22-5', encounterId: 'EXACT-EPISODE', destino: 'Domicilio' })],
      makeRecord({ R2: exactPatient })
    );

    expect(enriched.moves).toHaveLength(0);
    expect(enriched.discharges).toEqual([
      expect.objectContaining({ bedId: 'R2', encounterId: 'EXACT-EPISODE' }),
    ]);
  });

  it('deduplicates report rows for one exact episode even when their RUN differs', () => {
    const enriched = applyEgresoReport(
      makeDiff(),
      [
        row({ run: '10.000.128-4', encounterId: 'EXACT-EPISODE', destino: 'Domicilio' }),
        row({ run: '22-5', encounterId: 'EXACT-EPISODE', destino: 'Domicilio' }),
      ],
      makeRecord()
    );

    expect(enriched.reportEgresos).toHaveLength(1);
    expect(enriched.reportEgresos?.[0]).toMatchObject({ encounterId: 'EXACT-EPISODE' });
  });

  it('prefers one exact row over an episode-less row for the same occupied RUN', () => {
    const exactPatient = {
      ...patient('10.000.128-4', 'Paciente Exacto'),
      clinicalEpisodeId: 'EXACT-EPISODE',
    };
    const enriched = applyEgresoReport(
      makeDiff(),
      [
        row({ run: exactPatient.rut, destino: 'Domicilio' }),
        row({ run: exactPatient.rut, encounterId: 'EXACT-EPISODE', destino: 'Domicilio' }),
      ],
      makeRecord({ R2: exactPatient })
    );

    expect(enriched.discharges).toHaveLength(1);
    expect(enriched.discharges[0]).toMatchObject({ encounterId: 'EXACT-EPISODE' });
    expect(enriched.reportEgresos ?? []).toHaveLength(0);
  });

  it('keeps an episode-less active discharge beside an older exact episode', () => {
    const active = {
      ...patient('10.000.128-4', 'Paciente Readmitido'),
      clinicalEpisodeId: 'ACTIVE-EPISODE',
    };
    const enriched = applyEgresoReport(
      makeDiff(),
      [
        row({ run: active.rut, encounterId: 'OLDER-EPISODE', destino: 'Domicilio' }),
        row({ run: active.rut, destino: 'Domicilio', fechaEgreso: '14-07-2026 13:00' }),
      ],
      makeRecord({ R2: active })
    );

    expect(enriched.discharges).toEqual([
      expect.objectContaining({ bedId: 'R2', encounterId: 'ACTIVE-EPISODE' }),
    ]);
    expect(enriched.reportEgresos).toEqual([
      expect.objectContaining({ encounterId: 'OLDER-EPISODE' }),
    ]);
  });

  it('keeps carried occupants and surfaces a conflict when a confirmed discharge is older than 30 days', () => {
    const carried = {
      ...patient('10.000.128-4', 'Paciente Antiguo'),
      bedId: 'R2',
      clinicalEpisodeId: 'OLD-DISCHARGE-EP',
    };
    const record = makeRecord({ R2: carried }); // date: 2026-07-14
    const enriched = applyEgresoReport(
      makeDiff(),
      [
        row({
          run: carried.rut,
          encounterId: 'OLD-DISCHARGE-EP',
          destino: 'Domicilio',
          fechaEgreso: '01-06-2026 11:00',
          correctedDay: '2026-06-01',
          correctedTime: '11:00',
        }),
      ],
      record
    );

    expect(enriched.discharges).toEqual([]);
    expect(enriched.conflicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          bedId: 'R2',
          reason: expect.stringContaining('30 días'),
        }),
      ])
    );

    // Defense-in-depth: even if a >30d discharge reaches applyCensusImportDiff directly,
    // the bed stays intact (no unexplained erasure) while unrelated admissions still apply.
    const unrelated = {
      ...patient('22.222.222-2', 'Paciente Nuevo'),
      bedId: 'R3',
      clinicalEpisodeId: 'NEW-EP',
    };
    const applied = applyCensusImportDiff(
      record,
      makeDiff({
        discharges: [
          {
            bedId: 'R2',
            rut: carried.rut,
            patientName: carried.patientName,
            kind: 'alta',
            status: 'Vivo',
            reason: 'administrative-discharge',
            encounterId: 'OLD-DISCHARGE-EP',
            correctedDay: '2026-06-01',
            correctedTime: '11:00',
          },
        ],
        admissions: [{ bedId: 'R3', patient: unrelated, isCma: false }],
      }),
      { idFactory: () => 'id-1', syncRunId: 'run-old-discharge' }
    );

    expect(applied.record.beds.R2?.clinicalEpisodeId).toBe('OLD-DISCHARGE-EP');
    expect(applied.record.beds.R3?.clinicalEpisodeId).toBe('NEW-EP');
    expect(applied.skipped).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'discharge', bedId: 'R2' })])
    );
  });
});

describe('recordedOutcomes', () => {
  it('collects active and tombstoned historical movements but not occupied beds', () => {
    const record = makeRecord(
      { R2: patient('1-9') },
      {
        discharges: [{ rut: '2-7' } as never],
        cma: [{ rut: '4-3' } as never],
        transfers: [{ rut: '3-5', deletedAt: '2026-07-14T12:00:00Z' } as never],
      }
    );
    expect(recordedOutcomes(record).map(entry => entry.rut)).toEqual(['2-7', '4-3', '3-5']);
  });
});
// @vitest-environment node
