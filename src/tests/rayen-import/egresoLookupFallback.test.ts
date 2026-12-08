import { describe, expect, it } from 'vitest';
import { applyEgresoLookupFallback } from '@/features/rayen-import/domain/applyEgresoLookupFallback';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { DailyRecord } from '@/types/domain/dailyRecord';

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
    });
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
          },
        },
      ],
      makeRecord()
    );

    expect(enriched).toBe(diff);
    expect(enriched.discharges).toHaveLength(0);
  });
});
// @vitest-environment node
