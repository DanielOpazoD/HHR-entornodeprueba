import { describe, expect, it } from 'vitest';
import { applyCrossDayDiff } from '@/features/rayen-import/domain/applyCrossDayDiff';
import {
  isWithinCrossDayLookback,
  MAX_CROSS_DAY_CORRECTION_LOOKBACK_DAYS,
  planPreviousDayEdits,
} from '@/features/rayen-import/domain/planPreviousDayEdits';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import type {
  CensusImportDiff,
  DischargeEntry,
} from '@/features/rayen-import/contracts/censusImportDiff';
import { DataFactory, asStoredDailyRecordShape } from '@/tests/factories/DataFactory';

const NOW = new Date(2026, 6, 12, 15, 30, 0);
const ctx = { idFactory: () => 'random-id', now: NOW, syncRunId: 'cross-day-run-1' };

const makeRecord = (date: string, over: Partial<DailyRecord> = {}): DailyRecord => ({
  date,
  beds: {},
  discharges: [],
  transfers: [],
  cma: [],
  lastUpdated: '',
  activeExtraBeds: [],
  ...over,
});

const hamifu = (over: Partial<PatientData> = {}): PatientData =>
  ({
    ...EMPTY_PATIENT,
    patientName: 'Hamifu Etuduvupo Ralu',
    rut: '10.000.120-9',
    pathology: 'Dx',
    ...over,
  }) as PatientData;

const entry = (over: Partial<DischargeEntry> = {}): DischargeEntry => ({
  bedId: 'NEO1',
  rut: '10.000.120-9',
  patientName: 'Hamifu Etuduvupo Ralu',
  kind: 'alta',
  status: 'Vivo',
  reason: 'administrative-discharge',
  correctedDay: '2026-07-11',
  correctedTime: '20:54',
  ...over,
});

describe('applyCrossDayDiff', () => {
  it('files the discharge on the previous day with the corrected island time + deterministic id', () => {
    const result = applyCrossDayDiff(
      makeRecord('2026-07-11'),
      [{ entry: entry(), patient: hamifu() }],
      ctx
    );
    expect(result.applied).toBe(1);
    expect(result.record.discharges).toHaveLength(1);
    expect(result.record.discharges[0]).toMatchObject({
      id: 'rayen-egreso:100001209:2026-07-11',
      movementDate: '2026-07-11',
      time: '20:54',
      patientName: 'Hamifu Etuduvupo Ralu',
      movementProvenance: {
        source: 'gestion_camas',
        lineageId: 'rayen-egreso:100001209:2026-07-11',
        classifiedAt: NOW.toISOString(),
        syncRunId: 'cross-day-run-1',
      },
    });
    // never touches beds on the historical day
    expect(result.record.beds).toEqual({});
  });

  it('skips a patient already recorded as discharged that day, even with a DIFFERENT id (dedup by RUT)', () => {
    // A discharge the nurse (or another path) already filed has a different id than our deterministic
    // one, so id-only dedup would append a SECOND egreso for the same patient.
    const alreadyDischarged = DataFactory.createMockDischarge({
      id: 'manual-abc',
      rut: '10.000.120-9',
      patientName: 'Hamifu Etuduvupo Ralu',
      movementDate: '2026-07-11',
      time: '18:00',
      dischargeType: 'Domicilio (Habitual)',
      status: 'Vivo',
      bedId: 'NEO1',
    });
    const result = applyCrossDayDiff(
      makeRecord('2026-07-11', { discharges: [alreadyDischarged] }),
      [{ entry: entry(), patient: hamifu() }],
      ctx
    );
    expect(result.applied).toBe(0);
    expect(result.record.discharges).toHaveLength(1); // not doubled
  });

  it('is idempotent — re-applying the same egreso does not duplicate (same deterministic id)', () => {
    const first = applyCrossDayDiff(
      makeRecord('2026-07-11'),
      [{ entry: entry(), patient: hamifu() }],
      ctx
    );
    const second = applyCrossDayDiff(first.record, [{ entry: entry(), patient: hamifu() }], ctx);
    expect(second.applied).toBe(0);
    expect(second.record.discharges).toHaveLength(1);
  });

  it('falls back to the bed for the id when the RUT is blank (no silent collapse)', () => {
    // PatientData.rut defaults to '': two blank-RUT discharges on the same day must NOT collapse
    // to one id and drop a movement — the bed disambiguates them.
    const result = applyCrossDayDiff(
      makeRecord('2026-07-11'),
      [
        { entry: entry({ rut: '', bedId: 'NEO1' }), patient: hamifu({ rut: '' }) },
        {
          entry: entry({ rut: '', bedId: 'NEO2' }),
          patient: hamifu({ rut: '', patientName: 'Otro' }),
        },
      ],
      ctx
    );
    expect(result.applied).toBe(2);
    expect(result.record.discharges.map(discharge => discharge.id)).toEqual([
      'rayen-egreso:bed-NEO1:2026-07-11',
      'rayen-egreso:bed-NEO2:2026-07-11',
    ]);
  });

  it('routes a traslado into transfers[] with the corrected time', () => {
    const result = applyCrossDayDiff(
      makeRecord('2026-07-11'),
      [{ entry: entry({ kind: 'traslado', correctedTime: '18:00' }), patient: hamifu() }],
      ctx
    );
    expect(result.record.transfers).toHaveLength(1);
    expect(result.record.transfers[0]).toMatchObject({ time: '18:00', movementDate: '2026-07-11' });
    expect(result.record.discharges).toHaveLength(0);
  });

  it('files an associated RUN-less newborn on the same historical day without adding an egreso count', () => {
    const patient = hamifu({
      clinicalCrib: {
        ...EMPTY_PATIENT,
        bedId: 'NEO1',
        patientName: 'RN de Hamifu',
        rut: '',
        clinicalEpisodeId: 'NEWBORN-EPISODE',
      },
    });
    const result = applyCrossDayDiff(
      makeRecord('2026-07-11'),
      [
        {
          entry: entry({
            associatedClinicalCrib: {
              patientName: 'RN de Hamifu',
              rut: '',
              clinicalEpisodeId: 'NEWBORN-EPISODE',
            },
          }),
          patient,
        },
      ],
      ctx
    );

    expect(result.applied).toBe(1);
    expect(result.record.discharges).toEqual([
      expect.objectContaining({ id: 'rayen-egreso:100001209:2026-07-11', isNested: false }),
      expect.objectContaining({
        id: 'rayen-egreso:episode-NEWBORN-EPISODE:2026-07-11',
        patientName: 'RN de Hamifu',
        isNested: true,
      }),
    ]);
    expect(result.record.discharges[0].originalData?.clinicalCrib).toBeUndefined();
  });

  it('keeps numeric RUT and encounter identifiers in separate id namespaces', () => {
    const result = applyCrossDayDiff(
      makeRecord('2026-07-11'),
      [
        {
          entry: entry({ rut: '123', bedId: 'NEO1' }),
          patient: hamifu({ rut: '123', patientName: 'Paciente con RUT' }),
        },
        {
          entry: entry({ rut: '', encounterId: '123', bedId: 'NEO2' }),
          patient: hamifu({ rut: '', patientName: 'Paciente sin RUT', clinicalEpisodeId: '123' }),
        },
      ],
      ctx
    );

    expect(result.applied).toBe(2);
    expect(result.record.discharges.map(discharge => discharge.id)).toEqual([
      'rayen-egreso:123:2026-07-11',
      'rayen-egreso:episode-123:2026-07-11',
    ]);
  });

  it('recognizes the legacy bed-based id for a RUN-less episode after upgrading', () => {
    const legacyMovement = asStoredDailyRecordShape<DailyRecord['discharges'][number]>({
      id: 'rayen-egreso:bed-NEO1:2026-07-11',
      clinicalEpisodeId: 'NEWBORN-EPISODE',
      rut: '',
      patientName: 'RN de Hamifu',
      bedId: 'NEO1',
      movementDate: '2026-07-11',
    });
    const result = applyCrossDayDiff(
      makeRecord('2026-07-11', { discharges: [legacyMovement] }),
      [
        {
          entry: entry({ rut: '', encounterId: 'NEWBORN-EPISODE' }),
          patient: hamifu({ rut: '', clinicalEpisodeId: 'NEWBORN-EPISODE' }),
        },
      ],
      ctx
    );

    expect(result.applied).toBe(0);
    expect(result.record.discharges).toEqual([legacyMovement]);
  });

  it('does not duplicate an associated newborn already recorded under a manual id', () => {
    const existingNewborn = asStoredDailyRecordShape<DailyRecord['discharges'][number]>({
      id: 'manual-newborn-discharge',
      clinicalEpisodeId: 'NEWBORN-EPISODE',
      rut: '',
      patientName: 'RN de Hamifu',
      bedId: 'NEO1',
      movementDate: '2026-07-11',
      isNested: true,
    });
    const patient = hamifu({
      clinicalCrib: {
        ...EMPTY_PATIENT,
        bedId: 'NEO1',
        patientName: 'RN de Hamifu',
        rut: '',
        clinicalEpisodeId: 'NEWBORN-EPISODE',
      },
    });
    const result = applyCrossDayDiff(
      makeRecord('2026-07-11', { discharges: [existingNewborn] }),
      [
        {
          entry: entry({
            associatedClinicalCrib: {
              patientName: 'RN de Hamifu',
              rut: '',
              clinicalEpisodeId: 'NEWBORN-EPISODE',
            },
          }),
          patient,
        },
      ],
      ctx
    );

    expect(result.applied).toBe(1);
    expect(result.record.discharges).toHaveLength(2);
    expect(result.record.discharges.filter(movement => movement.isNested)).toEqual([
      existingNewborn,
    ]);
  });

  it('backfills the associated newborn when the maternal discharge already exists', () => {
    const existingMother = asStoredDailyRecordShape<DailyRecord['discharges'][number]>({
      id: 'manual-maternal-discharge',
      clinicalEpisodeId: 'MOTHER-EPISODE',
      rut: '10.000.120-9',
      patientName: 'Hamifu Etuduvupo Ralu',
      bedId: 'NEO1',
      movementDate: '2026-07-11',
    });
    const patient = hamifu({
      clinicalEpisodeId: 'MOTHER-EPISODE',
      clinicalCrib: {
        ...EMPTY_PATIENT,
        bedId: 'NEO1',
        patientName: 'RN de Hamifu',
        rut: '',
        clinicalEpisodeId: 'NEWBORN-EPISODE',
      },
    });
    const result = applyCrossDayDiff(
      makeRecord('2026-07-11', { discharges: [existingMother] }),
      [
        {
          entry: entry({
            encounterId: 'MOTHER-EPISODE',
            associatedClinicalCrib: {
              patientName: 'RN de Hamifu',
              rut: '',
              clinicalEpisodeId: 'NEWBORN-EPISODE',
            },
          }),
          patient,
        },
      ],
      ctx
    );

    expect(result.applied).toBe(1);
    expect(result.record.discharges).toEqual([
      existingMother,
      expect.objectContaining({
        id: 'rayen-egreso:episode-NEWBORN-EPISODE:2026-07-11',
        isNested: true,
      }),
    ]);
  });
});

describe('planPreviousDayEdits', () => {
  const diff = (over: Partial<CensusImportDiff>): CensusImportDiff => ({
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
  const probes = {
    recordExists: () => true,
    withinEditingWindow: () => true,
    isSigned: () => false,
    alreadyDischarged: () => false,
  };

  it('collects only discharges whose corrected island day is earlier than the census day', () => {
    const edits = planPreviousDayEdits(
      diff({
        discharges: [
          entry({ correctedDay: '2026-07-11', patientName: 'Hamifu' }), // earlier → included
          entry({ rut: '2-7', correctedDay: '2026-07-12', patientName: 'Hoy' }), // same day → excluded
          entry({ rut: '3-5', correctedDay: undefined, patientName: 'SinFecha' }), // no day → excluded
        ],
      }),
      '2026-07-12',
      probes
    );
    expect(edits).toHaveLength(1);
    expect(edits[0]).toMatchObject({
      day: '2026-07-11',
      reason: 'discharge-day-correction',
      patientNames: ['Hamifu'],
      withinEditingWindow: true,
      isSigned: false,
    });
  });

  it('omits a patient whose egreso is ALREADY consigned that day (verified by RUT)', () => {
    const edits = planPreviousDayEdits(
      diff({
        discharges: [
          entry({ rut: '10.000.120-9', correctedDay: '2026-07-11', patientName: 'YaEgresado' }),
          entry({ rut: '5-2', correctedDay: '2026-07-11', patientName: 'Falta' }),
        ],
      }),
      '2026-07-12',
      { ...probes, alreadyDischarged: (_day, rut) => rut === '10.000.120-9' }
    );
    // Only the still-missing patient survives; the already-recorded one is dropped from the message.
    expect(edits).toHaveLength(1);
    expect(edits[0].patientNames).toEqual(['Falta']);
  });

  it('does not let a mother movement suppress her newborn episode under the same RUN', () => {
    const sharedRun = '11.111.111-1';
    const edits = planPreviousDayEdits(
      diff({
        reportEgresos: [
          {
            run: sharedRun,
            encounterId: '910001',
            patientName: 'Madre',
            bedLabel: 'H4C2',
            destino: 'Domicilio',
            fechaEgreso: '11-07-2026 16:44',
            kind: 'alta',
            status: 'Vivo',
            correctedDay: '2026-07-11',
          },
          {
            run: sharedRun,
            encounterId: '910080',
            patientName: 'RN',
            bedLabel: 'H4C2',
            destino: 'Domicilio',
            fechaEgreso: '11-07-2026 16:44',
            kind: 'alta',
            status: 'Vivo',
            correctedDay: '2026-07-11',
            fromClinicalCrib: true,
          },
        ],
      }),
      '2026-07-12',
      {
        ...probes,
        alreadyDischarged: (_day, _rut, encounterId) => encounterId === '910001',
      }
    );

    expect(edits).toHaveLength(1);
    expect(edits[0].patientNames).toEqual(['RN']);
  });

  it('reflects the probe flags per day (out-of-window / signed)', () => {
    const edits = planPreviousDayEdits(
      diff({ discharges: [entry({ correctedDay: '2026-07-09' })] }),
      '2026-07-12',
      {
        recordExists: () => true,
        withinEditingWindow: () => false,
        isSigned: () => true,
        alreadyDischarged: () => false,
      }
    );
    expect(edits[0]).toMatchObject({
      day: '2026-07-09',
      withinEditingWindow: false,
      isSigned: true,
    });
  });

  it('also includes a report egreso (unknown RUN) attributed to an earlier island day', () => {
    const edits = planPreviousDayEdits(
      diff({
        reportEgresos: [
          {
            run: '10.000.127-6',
            patientName: 'Koarahi Castillo',
            bedLabel: 'H1C1',
            destino: 'Domicilio',
            fechaEgreso: '11-07-2026 22:00',
            kind: 'alta',
            status: 'Vivo',
            correctedDay: '2026-07-11',
            correctedTime: '20:00',
          },
        ],
      }),
      '2026-07-12',
      probes
    );
    expect(edits.find(edit => edit.day === '2026-07-11')?.patientNames).toContain(
      'Koarahi Castillo'
    );
  });

  it('caps cross-day correction lookback at 30 calendar days (accepts D-1 and D-30, ignores D-31+)', () => {
    expect(MAX_CROSS_DAY_CORRECTION_LOOKBACK_DAYS).toBe(30);
    expect(isWithinCrossDayLookback('2026-07-11', '2026-07-12')).toBe(true);
    expect(isWithinCrossDayLookback('2026-06-12', '2026-07-12')).toBe(true);
    expect(isWithinCrossDayLookback('2026-06-11', '2026-07-12')).toBe(false);
    expect(isWithinCrossDayLookback('2026-05-28', '2026-07-12')).toBe(false);
    expect(isWithinCrossDayLookback('2026-07-12', '2026-07-12')).toBe(false);
    expect(isWithinCrossDayLookback('2026-07-13', '2026-07-12')).toBe(false);

    const edits = planPreviousDayEdits(
      diff({
        discharges: [
          entry({ correctedDay: '2026-07-11', patientName: 'Paciente D1', rut: '11.111.111-1' }),
          entry({ correctedDay: '2026-06-12', patientName: 'Paciente D30', rut: '22.222.222-2' }),
          entry({ correctedDay: '2026-06-11', patientName: 'Paciente D31', rut: '33.333.333-3' }),
        ],
        reportEgresos: [
          {
            run: '44.444.444-4',
            patientName: 'Paciente Reporte D45',
            bedLabel: 'H1C1',
            destino: 'Domicilio',
            fechaEgreso: '28-05-2026 14:00',
            kind: 'alta',
            status: 'Vivo',
            correctedDay: '2026-05-28',
            correctedTime: '14:00',
          },
        ],
      }),
      '2026-07-12',
      probes
    );

    expect(edits.map(edit => edit.day)).toEqual(['2026-06-12', '2026-07-11']);
    expect(edits.flatMap(edit => edit.patientNames)).toEqual(['Paciente D30', 'Paciente D1']);
  });
});
