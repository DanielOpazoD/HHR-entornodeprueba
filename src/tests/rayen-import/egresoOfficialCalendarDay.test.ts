// Official egreso calendar-day verification (W20-EGR1, PR #1819): Rapa Nui instant ordering,
// cutoff boundaries, newborn & structural planning, D-1 recovery, A/B parity, and field fuzz.
// Synthetic data only.
import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { isRayenSyncBundle } from '@/features/rayen-import/bridge/rayenSnapshotBridge';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import {
  applyEgresoLookupFallback,
  reportRowFromLookup,
} from '@/features/rayen-import/domain/applyEgresoLookupFallback';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import {
  correctedStamp,
  selectReportRowsByEpisode,
} from '@/features/rayen-import/domain/egresoReportPolicy';
import {
  latestReportRowsByEpisode,
  reportClinicalStamp,
} from '@/features/rayen-import/domain/historicalAdministrativeEvidence';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import { enrichReportOnlyDischarges } from '@/features/rayen-import/workflow/enrichReportOnlyDischarges';
import { reconstructHistoricalSnapshotAtClose } from '@/features/rayen-import/workflow/historicalSnapshotReconstruction';
import { prepareRayenStructuralPlan } from '@/features/rayen-import/workflow/prepareRayenStructuralPlan';
import { recoverPreviousCensusDischarges } from '@/features/rayen-import/workflow/recoverPreviousCensusDischarges';
import { replanRayenStructure } from '@/features/rayen-import/workflow/replanRayenStructure';
import { migrateLegacyDataWithReport } from '@/services/repositories/dataMigration';
import {
  getRecordForDateStrict,
  saveRecordStrict,
} from '@/services/storage/indexeddb/indexedDbRecordService';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  dischargeRow,
  encounter,
  newborn,
  recordWith,
  REFERENCE,
  snapshotOf,
} from './clinicalCribDischargePromotion.fixtures';

const census = '2026-11-06';
const episode: RayenEncounter = {
  encounterId: '91001',
  run: '123456785',
  firstGivenName: 'Persona',
  firstFamilyName: 'Sintética',
  room: 'Sala 1',
  bed: 'R2',
  service: 'Área Médico Quirúrgica Indiferenciada',
  admissionDatetime: '2026-11-02T10:00:00-05:00',
};
const ctx = {
  idFactory: () => 'egreso-prueba',
  syncRunId: 'sonda',
  now: new Date('2026-12-10T22:00:00Z'),
};

function record(date = census): DailyRecord {
  return {
    date,
    beds: { R2: { ...rayenToPatientData(episode, ctx.now).patient, bedId: 'R2' } },
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  };
}

function row(fechaEgreso: string, overrides: Partial<EgresoReportRow> = {}): EgresoReportRow {
  return {
    run: '12.345.678-5',
    encounterId: episode.encounterId,
    patientName: 'Persona Sintética',
    bedLabel: 'R2',
    servicio: 'Área Médico Quirúrgica',
    edad: '',
    destino: 'Domicilio',
    motivo: 'Alta hospitalaria',
    fechaEgreso,
    ...overrides,
  };
}

function plan(
  current: DailyRecord,
  encounters: RayenEncounter[] = [{ ...episode, hasMedicalDischarge: true }],
  isComplete = true
) {
  const snapshot: RayenCensusSnapshot = {
    capturedAt: ctx.now.toISOString(),
    facilityId: 1342,
    isComplete,
    encounters,
  };
  return reconcileCensus(current, snapshot, { reference: ctx.now });
}

async function reread(applied: DailyRecord) {
  expect(await saveRecordStrict(applied)).toMatchObject({ ok: true, store: 'indexeddb' });
  const stored = await getRecordForDateStrict(applied.date);
  expect(stored).toBeTruthy();
  return migrateLegacyDataWithReport(stored!, applied.date).record;
}

const movements = (current: DailyRecord) => [...current.discharges, ...current.transfers];

async function flow(rows: EgresoReportRow[], current = record()) {
  const diff = applyEgresoReport(plan(current), rows, current);
  const saved = await reread(applyCensusImportDiff(current, diff, ctx).record);
  return { diff, saved, events: movements(saved) };
}

type StructuralPlanInput = Parameters<typeof prepareRayenStructuralPlan>[0];

function createDefaultDailyRecordPort(): DailyRecordRepositoryPort {
  return {
    getAuthoritativeForDate: async () => null,
    getLocalForDateWithMeta: async () => ({
      record: null,
      hasPendingWrites: false,
      writeState: 'none',
    }),
  } as unknown as DailyRecordRepositoryPort;
}

function planStructural(options: {
  baseRecord: DailyRecord;
  encounters?: RayenEncounter[];
  planningSnapshot?: RayenCensusSnapshot;
  egresoRows?: EgresoReportRow[];
  bundle?: StructuralPlanInput['bundle'];
  reportDate?: string;
  isAdmin?: boolean;
  dailyRecord?: DailyRecordRepositoryPort;
  evidenceClient?: Partial<StructuralPlanInput['evidenceClient']>;
  extractStatisticalText?: StructuralPlanInput['extractStatisticalText'];
}) {
  const reportDate = options.reportDate ?? options.baseRecord.date;
  const iso = options.planningSnapshot?.capturedAt ?? ctx.now.toISOString();
  const planningSnapshot: RayenCensusSnapshot = options.planningSnapshot ?? {
    facilityId: 1342,
    capturedAt: iso,
    isComplete: true,
    encounters: options.encounters ?? [{ ...episode, hasMedicalDischarge: true }],
  };
  const bundle: StructuralPlanInput['bundle'] = options.bundle ?? {
    id: 'sintetico',
    startedAt: iso,
    completedAt: iso,
    facilityId: 1342,
    dateStart: reportDate,
    dateEnd: reportDate,
    fichaMedicoCapturedAt: iso,
    gestionCamasCapturedAt: iso,
    sourceSkewMs: 0,
    egresoRows: options.egresoRows ?? [],
  };
  return prepareRayenStructuralPlan({
    baseRecord: options.baseRecord,
    planningSnapshot,
    bundle,
    isHistoricalDay: false,
    reportDate,
    isAdmin: options.isAdmin ?? false,
    invalidEpisodeIds: new Set(),
    counters: { requests: 0, cacheHits: 0, timeouts: 0 },
    measureEvidence: async op => op(),
    dailyRecord: options.dailyRecord ?? createDefaultDailyRecordPort(),
    evidenceClient: {
      lookupEgresos: async () => [],
      lookupHospitalizations: async () => ({ ok: false }),
      fetchPatientFlowReport: async () => ({ base64: '' }),
      fetchStatisticalDischarge: async () => ({ base64: '' }),
      ...options.evidenceClient,
    },
    ...(options.extractStatisticalText
      ? { extractStatisticalText: options.extractStatisticalText }
      : {}),
  });
}

describe('ordenación de medianoche, controles ordinarios y consulta exacta', () => {
  const evaluate = async (rows: EgresoReportRow[]) => {
    const { events, diff, saved } = await flow(rows);
    return {
      events: events.map(event => [event.movementDate, event.time]),
      historyTime: latestReportRowsByEpisode(rows).get(episode.encounterId)?.fechaEgreso,
      conflicts: diff.conflicts.length,
      bedOccupied: Boolean(saved.beds.R2?.patientName),
      verified: diff.discharges[0]?.verification?.hospitalDischarge,
    };
  };

  // Row selection is main's (census day + time; history: its calendar key), in both orders.
  it.each([false, true])('medianoche con fechas acreditadas, invertir=%s', async reverse => {
    const friday = row('06-11-2026 23:00');
    const saturday = row('07-11-2026 01:00');
    expect(Date.parse('2026-11-07T01:00:00-05:00') - Date.parse('2026-11-06T23:00:00-05:00')).toBe(
      7200000
    );
    const facts = await evaluate(reverse ? [saturday, friday] : [friday, saturday]);
    expect(facts).toMatchObject({
      events: [['2026-11-06', '23:00']],
      historyTime: saturday.fechaEgreso,
      conflicts: 0,
    });
  });

  it.each([false, true])(
    'fila antigua a las 07:00 y masiva a las 01:00, invertir=%s',
    async reverse => {
      const early = row('07-11-2026 01:00');
      const late = row('07-11-2026 07:00', { correctedDay: census, correctedTime: '07:00' });
      const soloLate = await evaluate([late]);
      const soloEarly = await evaluate([early]);
      const mixed = await evaluate(reverse ? [late, early] : [early, late]);
      expect(soloLate.events).toEqual([['2026-11-07', '07:00']]);
      expect(soloEarly.events).toEqual([['2026-11-07', '01:00']]);
      expect(mixed.events).toEqual(soloLate.events);
    }
  );

  it.each([false, true])('dos filas heredadas sin día civil, invertir=%s', async reverse => {
    const rows = ['01:00', '07:00'].map(time =>
      row('', { correctedDay: census, correctedTime: time })
    );
    const facts = await evaluate(reverse ? rows.reverse() : rows);
    expect(facts.events).toEqual([['2026-11-07', '07:00']]);
  });

  it('fila heredada con mes imposible no interrumpe la reconstrucción histórica', async () => {
    // Like main: the malformed census day is kept as is and the row reaches review.
    const source = row('06-11-2026 23:00', { correctedDay: '2026-13-06', correctedTime: '07:00' });
    const result = await reconstructHistoricalSnapshotAtClose(
      census,
      { capturedAt: ctx.now.toISOString(), facilityId: 1342, isComplete: true, encounters: [] },
      record(),
      [source],
      { fetchReport: async () => ({ base64: '', error: 'sin trazabilidad adicional' }) }
    );
    expect(result.snapshot).toBeDefined();
    expect(result.conflicts.length).toBeGreaterThan(0);
  });

  it.each([
    ['09-11-2026 12:00', '2026-11-09', '2026-11-09', '12:00'],
    ['10-11-2026 07:59', '2026-11-09', '2026-11-10', '07:59'],
    ['10-11-2026 08:00', '2026-11-10', '2026-11-10', '08:00'],
    ['08-12-2026 08:59', '2026-12-07', '2026-12-08', '08:59'],
    ['08-12-2026 09:00', '2026-12-08', '2026-12-08', '09:00'],
    ['07-11-2026 01:00', census, '2026-11-07', '01:00'],
  ])('control ordinario %s', async (raw, day, calendarDay, hhmm) => {
    const { events, diff } = await flow([row(raw)], record(day));
    const observed = {
      raw,
      events: events.map(m => [m.movementDate, m.time]),
      conflicts: diff.conflicts.length,
    };
    expect(observed).toMatchObject({ events: [[calendarDay, hhmm]], conflicts: 0 });
  });

  it.each([
    ['2026-12-08T08:59:00', '2026-12-07', '2026-12-08', '08:59'],
    ['2026-12-08T13:59:00Z', '2026-12-07', '2026-12-08', '08:59'],
    ['2026-12-08T10:59:00-03:00', '2026-12-07', '2026-12-08', '08:59'],
    ['2026-12-08T09:00:00', '2026-12-08', '2026-12-08', '09:00'],
    ['2026-12-08T14:00:00Z', '2026-12-08', '2026-12-08', '09:00'],
    ['2026-12-08T11:00:00-03:00', '2026-12-08', '2026-12-08', '09:00'],
    ['2026-11-10T08:00:00', '2026-11-10', '2026-11-10', '08:00'],
    ['2026-11-10T13:00:00Z', '2026-11-10', '2026-11-10', '08:00'],
    ['2026-11-10T10:00:00-03:00', '2026-11-10', '2026-11-10', '08:00'],
  ])('consulta exacta en la entrega %s', async (dateDischarge, day, calendarDay, hhmm) => {
    const current = record(day);
    const reviewed = applyEgresoLookupFallback(
      plan(current),
      [
        {
          run: episode.run,
          encounterId: episode.encounterId,
          egreso: { dateDischarge, hasAdministrativeDischarge: true },
        },
      ],
      current
    );
    const saved = await reread(applyCensusImportDiff(current, reviewed, ctx).record);
    const observed = {
      raw: dateDischarge,
      events: movements(saved).map(m => [m.movementDate, m.time]),
      conflicts: reviewed.conflicts.length,
      verified: reviewed.discharges[0]?.verification?.hospitalDischarge,
    };
    expect(observed).toMatchObject({
      events: [[calendarDay, hhmm]],
      conflicts: 0,
      verified: 'confirmed',
    });
  });
});

describe('recién nacidos, paridad de minutos, enriquecimiento y planes estructurales', () => {
  it('un RN con día civil inválido sale con su propia hora, como en main', async () => {
    const mother = encounter({ encounterId: '71001' });
    const baby = { ...newborn(), encounterId: '71002' };
    const base = recordWith(mother, baby);
    const input = reconcileCensus(
      base,
      { ...snapshotOf([]), isComplete: true },
      { reference: REFERENCE }
    );
    const report = [
      dischargeRow(mother),
      {
        ...dischargeRow(baby),
        correctedTime: '13:00',
        correctedDay: base.date,
        correctedCalendarDay: '2026-07-32',
        exactEpisodeVerification: 'verified' as const,
      },
      { ...dischargeRow(baby), fechaEgreso: '08-07-2026 13:00' },
    ];
    const validPlan = applyEgresoReport(input, [report[0], report[2]], base);
    // Control: both readable rows; mother 10:00 and RN 11:00 as on main.
    const validSaved = await reread(
      applyCensusImportDiff(base, validPlan, {
        ...ctx,
        idFactory: (() => {
          let n = 0;
          return () => String(++n);
        })(),
      }).record
    );
    expect(movements(validSaved).map(m => [m.clinicalEpisodeId, m.time, m.isNested])).toEqual([
      ['71001', '10:00', false],
      ['71002', '11:00', true],
    ]);
    const diff = applyEgresoReport(input, report, base);
    let id = 0;
    const saved = await reread(
      applyCensusImportDiff(base, diff, { ...ctx, idFactory: () => String(++id) }).record
    );
    const facts = {
      events: movements(saved).map(m => [m.clinicalEpisodeId, m.time, m.isNested]),
      conflicts: diff.conflicts.map(c => c.reason),
      remaining: Object.values(saved.beds)
        .flatMap(b => [b.clinicalEpisodeId, b.clinicalCrib?.clinicalEpisodeId])
        .filter(Boolean),
    };
    // The invalid calendar day is ignored: the RN row reads as on main (its corrected 13:00).
    expect(facts).toEqual({
      events: [
        ['71001', '10:00', false],
        ['71002', '13:00', true],
      ],
      conflicts: [],
      remaining: [],
    });
  });

  it('el plan completo trata el RN con día civil inválido como en main, en ambos órdenes', async () => {
    const mother = encounter({ encounterId: '71001' });
    const baby = { ...newborn(), encounterId: '71002' };
    const base = recordWith(mother, baby);
    const valid = { ...dischargeRow(baby), fechaEgreso: '08-07-2026 13:00' };
    const invalid = {
      ...dischargeRow(baby),
      correctedTime: '13:00',
      correctedDay: base.date,
      correctedCalendarDay: '2026-07-32',
      exactEpisodeVerification: 'verified' as const,
    };
    const snapshot = { ...snapshotOf([]), isComplete: true };
    for (const pair of [
      [valid, invalid],
      [invalid, valid],
    ]) {
      const { diff } = await planStructural({
        baseRecord: base,
        planningSnapshot: snapshot,
        egresoRows: [dischargeRow(mother), ...pair],
        reportDate: base.date,
      });
      let id = 0;
      const applied = applyCensusImportDiff(base, diff, {
        idFactory: () => String(++id),
        now: REFERENCE,
        syncRunId: 'prueba',
      });
      expect(await saveRecordStrict(applied.record)).toMatchObject({ ok: true });
      const saved = await getRecordForDateStrict(base.date);
      const events = saved?.discharges.map(m => [m.clinicalEpisodeId, m.time, m.isNested]);
      const occupied = Object.values(saved?.beds ?? {}).some(b =>
        [b.clinicalEpisodeId, b.clinicalCrib?.clinicalEpisodeId].includes(baby.encounterId)
      );
      expect({ events, occupied, conflicts: diff.conflicts.length }).toEqual({
        events: [
          ['71001', '10:00', false],
          ['71002', '13:00', true],
        ],
        occupied: false,
        conflicts: 0,
      });
    }
  });

  it('paridad de una sola fila heredada en todas las horas y minutos del día', () => {
    const hash = createHash('sha256');
    let count = 0;
    for (const day of [
      '2026-11-05',
      '2026-11-06',
      '2026-11-07',
      '2026-11-08',
      '2026-12-07',
      '2026-12-08',
    ]) {
      const current = record(day);
      const initial = plan(current);
      for (let minute = 0; minute < 1440; minute++) {
        const time = [Math.floor(minute / 60), minute % 60]
          .map(n => String(n).padStart(2, '0'))
          .join(':');
        const diff = applyEgresoReport(
          initial,
          [row('', { correctedDay: day, correctedTime: time })],
          current
        );
        const applied = applyCensusImportDiff(current, diff, ctx).record;
        expect(diff.conflicts).toHaveLength(0);
        expect(movements(applied)).toHaveLength(1);
        const m = movements(applied)[0];
        hash.update(
          JSON.stringify([
            day,
            time,
            m.movementDate,
            m.time,
            m.clinicalEpisodeId,
            m.movementDateSource,
            Boolean(applied.beds.R2?.patientName),
          ])
        );
        count++;
      }
    }
    // Measured on main (191aeb154): one legacy row per minute gives the same movements.
    expect(`${count} ${hash.digest('hex')}`).toBe(
      '8640 a5e9817698b2009133f6a52783de855a362e781cf972e51d09bba6fbc79bd7b9'
    );
  }, 120000);

  it.each(['06', '07'])('masivo, consulta y PDF de %s coinciden en un alta ordinaria', async dd => {
    const raw = dd + '-11-2026 08:30';
    const exact = {
      run: episode.run,
      encounterId: episode.encounterId,
      egreso: {
        id: 91001,
        dateDischarge: '2026-11-' + dd + 'T13:30:00Z',
        hasAdministrativeDischarge: true,
      },
    };
    const [pdf] = await enrichReportOnlyDischarges([row(raw, { encounterId: '' })], census, {
      lookupEgresos: async () => [exact],
      fetchStatisticalDischarge: async () => ({ base64: 'cGRm' }),
      extractText: async () =>
        [
          '1.RUN: 12345678-5',
          '24 INGRESO 10-00 02-11-26 Medicina',
          '29 EGRESO 08-30 ' + dd + '-11-26 Domicilio',
        ].join('\n'),
    });
    expect(pdf.exactEpisodeVerification).toBe('verified');
    const rows = [
      row(raw),
      pdf,
      reportRowFromLookup(exact, { patientName: 'Persona Sintética', bedId: 'R2' }),
    ];
    for (const order of [
      [0, 1, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
      [1, 0, 2],
      [0, 2, 1],
    ]) {
      const { diff, events, saved } = await flow(order.map(i => rows[i]));
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ time: '08:30', movementDate: '2026-11-' + dd });
      expect(diff.conflicts).toHaveLength(0);
      expect(saved.beds.R2.patientName).toBeFalsy();
    }
  });

  it.each([
    ['coincide', '07:00', '2026-11-07', false, 0],
    ['día diferente', '07:00', '2026-11-05', false, 1],
    ['hora diferente', '07:01', '2026-11-07', false, 1],
    ['dos folios', '07:00', '2026-11-07', true, 1],
  ] as const)(
    'cuna ya registrada de madrugada, %s',
    async (_label, time, day, twins, minimumConflicts) => {
      const base = {
        ...record(),
        beds: {},
        discharges: [
          {
            id: 'rn-guardado',
            bedId: 'H5C1',
            bedName: 'Cuna H5C1',
            bedType: 'Cuna',
            patientName: 'RN Sintético',
            rut: '',
            diagnosis: '',
            clinicalEpisodeId: '700002',
            isNested: true,
            movementDate: day,
            time,
            status: 'Vivo' as const,
          },
        ],
      };
      const legacy = row('', {
        correctedDay: census,
        correctedTime: '07:00',
        run: '7654321',
        encounterId: '',
        patientName: 'RN Sintético',
        bedLabel: 'Cuna H5C1',
        exactEpisodeVerification: 'unverified',
      });
      for (const historical of [false, true]) {
        let current = await reread(base);
        for (let attempt = 1; attempt <= 2; attempt++) {
          const rows = twins ? [legacy, { ...legacy, run: '7654322' }] : [legacy];
          const diff = await replanRayenStructure(
            current,
            {
              reportDate: census,
              egresoRows: rows,
              isHistoricalDay: historical,
              invalidEpisodeIds: new Set(),
              sourceSnapshot: {
                capturedAt: ctx.now.toISOString(),
                facilityId: 1342,
                isComplete: true,
                encounters: [],
              },
            },
            {
              dailyRecord: {
                getAuthoritativeForDate: async () => null,
              } as unknown as DailyRecordRepositoryPort,
              isAdmin: false,
              lookupEgresos: async () => [],
              fetchPatientFlowReport: async () => ({ base64: '' }),
              fetchStatisticalDischarge: async () => ({ base64: '' }),
            }
          );
          current = await reread(applyCensusImportDiff(current, diff, ctx).record);
          expect(movements(current).map(m => [m.id, m.movementDate, m.time])).toEqual([
            ['rn-guardado', day, time],
          ]);
          // Same as main: the historical plan keeps its review for a legacy dawn row.
          if (minimumConflicts || historical)
            expect(diff.conflicts.length).toBeGreaterThanOrEqual(minimumConflicts || 1);
          else expect(diff.conflicts).toHaveLength(0);
        }
      }
    }
  );

  it.each(['PDF disponible', 'PDF no disponible', 'solo consulta por episodio'])(
    'plan ordinario completo, %s',
    async mode => {
      const current = record();
      const calls = { lookup: 0, pdf: 0 };
      const { diff } = await planStructural({
        baseRecord: current,
        egresoRows:
          mode === 'solo consulta por episodio'
            ? []
            : [row('07-11-2026 07:00', { encounterId: '' })],
        evidenceClient: {
          lookupEgresos: async targets => {
            calls.lookup += targets.length;
            return targets.map(() => ({
              encounterId: episode.encounterId,
              run: episode.run,
              egreso: {
                id: 91001,
                dateDischarge: '2026-11-07T12:00:00Z',
                hasAdministrativeDischarge: true,
              },
            }));
          },
          fetchPatientFlowReport: async () => ({ base64: '', error: 'sin trazabilidad' }),
          fetchStatisticalDischarge: async () => {
            calls.pdf++;
            return mode === 'PDF disponible'
              ? { base64: 'cGRm' }
              : { base64: '', error: 'sin PDF' };
          },
        },
        extractStatisticalText: async () =>
          [
            '1.RUN: 12345678-5',
            '24 INGRESO 10-00 02-11-26 Medicina',
            '29 EGRESO 07-00 07-11-26 Domicilio',
          ].join('\n'),
      });
      const saved = await reread(applyCensusImportDiff(current, diff, ctx).record);
      const facts = {
        mode,
        calls,
        events: movements(saved).map(m => [m.clinicalEpisodeId, m.movementDate, m.time]),
        conflicts: diff.conflicts.map(c => c.reason),
        occupied: Boolean(saved.beds.R2?.patientName),
      };
      expect(facts.conflicts).toEqual([]);
      expect(facts.events).toEqual([[episode.encounterId, '2026-11-07', '07:00']]);
      expect(facts.occupied).toBe(false);
    }
  );
});

describe('casos malformados, duplicados, límites de entrega y solapamientos', () => {
  it.each([false, true])(
    'un mes 13 no cambia la hora de la última fila legible, invertir=%s',
    async reverse => {
      const early = row('06-11-2026 12:15', { correctedDay: '2026-13-06', correctedTime: '07:00' });
      const late = row('06-11-2026 17:45');
      const rows = reverse ? [late, early] : [early, late];
      const { saved, diff } = await flow(rows);
      expect(movements(saved).map(m => m.time)).toEqual(['17:45']);
      expect(diff.conflicts).toEqual([]);
    }
  );

  it.each([false, true])(
    'duplicados del mismo egreso con día imposible, invertir=%s',
    async reverse => {
      const duplicate = row('06-11-2026 15:20', {
        encounterId: '',
        correctedDay: census,
        correctedTime: '15:20',
      });
      const bad = { ...duplicate, correctedCalendarDay: '2026-11-31' };
      const current = record();
      const rows = reverse ? [bad, duplicate] : [duplicate, bad];
      const calls: string[] = [];
      const exact = {
        run: episode.run,
        encounterId: episode.encounterId,
        egreso: {
          id: 91001,
          dateDischarge: '2026-11-06T20:20:00Z',
          hasAdministrativeDischarge: true,
        },
      };
      const enriched = await enrichReportOnlyDischarges(rows, census, {
        lookupEgresos: async targets => {
          calls.push('lookup:' + targets.length);
          return [exact];
        },
        fetchStatisticalDischarge: async () => {
          calls.push('pdf');
          return { base64: 'cGRm' };
        },
        extractText: async () =>
          [
            '1.RUN: 12345678-5',
            '24 INGRESO 10-00 02-11-26 Medicina',
            '29 EGRESO 15-20 06-11-26 Domicilio',
          ].join('\n'),
      });
      const { saved, diff } = await flow(enriched, current);
      expect(movements(saved).map(m => m.time)).toEqual(['15:20']);
      expect(diff.conflicts).toEqual([]);
    }
  );

  it('límites completos antes de sábado y feriado con relectura', async () => {
    const mismatches: string[] = [];
    for (const day of ['2026-11-06', '2026-12-07']) {
      for (let minute = 0; minute < 60; minute++) {
        const time = '08:' + String(minute).padStart(2, '0');
        const { saved, events } = await flow(
          [row('', { correctedDay: day, correctedCalendarDay: day, correctedTime: time })],
          record(day)
        );
        if (events.length !== 1 || events[0]?.movementDate !== day || events[0]?.time !== time)
          mismatches.push(day + ' ' + time);
        expect.soft(saved.beds.R2?.patientName).toBeFalsy();
      }
    }
    expect(mismatches.length).toBe(0);
  }, 60000);

  it.each([
    ['mes13', true],
    ['duplicado', true],
    ['mes13', false],
    ['duplicado', false],
  ] as const)(
    'preparar plan completo y releer, %s, con campo malformado=%s',
    async (mode, malformed) => {
      const current = mode === 'mes13' ? record() : { ...record(), beds: {} };
      const exact = {
        run: episode.run,
        encounterId: episode.encounterId,
        egreso: {
          id: 91001,
          dateDischarge: '2026-11-06T20:20:00Z',
          hasAdministrativeDischarge: true,
        },
      };
      const duplicate = row('06-11-2026 15:20', {
        encounterId: '',
        correctedDay: census,
        correctedTime: '15:20',
      });
      const rows =
        mode === 'mes13'
          ? [
              row('06-11-2026 12:15', { correctedDay: '2026-13-06', correctedTime: '07:00' }),
              row('06-11-2026 17:45'),
            ]
          : [duplicate, { ...duplicate, correctedCalendarDay: '2026-11-31' }];
      if (!malformed) {
        if (mode === 'mes13') delete rows[0].correctedDay;
        else delete rows[1].correctedCalendarDay;
      }
      const called: string[] = [];
      const { diff } = await planStructural({
        baseRecord: current,
        encounters: mode === 'mes13' ? [{ ...episode, hasMedicalDischarge: true }] : [],
        egresoRows: rows,
        evidenceClient: {
          lookupEgresos: async targets => {
            called.push(
              ...targets.map(
                t => 'lookup:' + ((typeof t === 'string' ? t : t.encounterId) || 'por documento')
              )
            );
            return mode === 'duplicado' && targets.length ? [exact] : [];
          },
          fetchStatisticalDischarge: async () => {
            called.push('pdf');
            return { base64: 'cGRm' };
          },
        },
        extractStatisticalText: async () =>
          [
            '1.RUN: 12345678-5',
            '24 INGRESO 10-00 02-11-26 Medicina',
            '29 EGRESO 15-20 06-11-26 Domicilio',
          ].join('\n'),
      });
      const saved = await reread(applyCensusImportDiff(current, diff, ctx).record);
      expect(movements(saved).map(m => m.time)).toEqual([mode === 'mes13' ? '17:45' : '15:20']);
    }
  );

  // Measured on main (191aeb154) with this same matrix.
  const SINGLE_ROW_MAIN_RESULTS: unknown[] = [
    [['2026-11-07 08:30'], 0, false, 0, 0],
    [['2026-11-07 08:30'], 0, false, 0, 0],
    [['2026-11-07 08:30'], 0, false, 0, 0],
    [['2026-11-07 08:30'], 0, false, 0, 0],
    [['2026-11-06 23:00'], 0, false, 1, 0],
    [['2026-11-06 23:00'], 0, false, 1, 0],
    [['2026-11-06 23:00'], 0, false, 0, 0],
    [['2026-11-06 23:00'], 0, false, 0, 0],
    [[], 1, true, 1, 0],
    [[], 1, true, 1, 0],
    [[], 1, true, 1, 0],
    [[], 1, true, 1, 0],
    [[], 1, true, 1, 0],
    [[], 1, true, 1, 0],
  ];

  it('matriz A/B de una fila inválida en censo e histórico', async () => {
    const cases = [
      row('', { correctedDay: census, correctedTime: '08:30', correctedCalendarDay: '2026-11-31' }),
      row('', { correctedDay: census, correctedTime: '08:30', correctedCalendarDay: '2026-11-08' }),
      row('', { correctedDay: census, correctedTime: '08:30', correctedCalendarDay: 'texto' }),
      row('', { correctedDay: census, correctedTime: '08:30', correctedCalendarDay: '2026-13-06' }),
      row('06-11-2026 23:00', { correctedDay: '2026-13-06', correctedTime: '07:00' }),
      row('06-11-2026 23:00', { correctedDay: '2026-11-31', correctedTime: '07:00' }),
      row('06-11-2026 23:00', {
        correctedDay: census,
        correctedTime: '24:07',
        correctedCalendarDay: census,
      }),
      row('06-11-2026 23:00', {
        correctedDay: census,
        correctedTime: '07:60',
        correctedCalendarDay: census,
      }),
      row('06-13-2026 23:00'),
      row('31-11-2026 13:00'),
      row('29-02-2026 23:00'),
      row(''),
      row('ilegible'),
      row('', { correctedDay: '2026-13-06', correctedTime: '07:00' }),
    ];
    // Each malformed row alone gives main's result: movements, conflicts, occupancy and history.
    const observed: unknown[] = [];
    for (const source of cases) {
      const { saved, diff } = await flow([source]);
      const hist = await reconstructHistoricalSnapshotAtClose(
        census,
        { capturedAt: ctx.now.toISOString(), facilityId: 1342, isComplete: true, encounters: [] },
        record(),
        [source],
        { fetchReport: async () => ({ base64: '', error: 'sin informe adicional' }) }
      );
      observed.push([
        movements(saved).map(m => `${m.movementDate} ${m.time}`),
        diff.conflicts.length,
        Boolean(saved.beds.R2?.patientName),
        hist.conflicts.length,
        hist.snapshot.encounters.length,
      ]);
    }
    expect(observed).toEqual(SINGLE_ROW_MAIN_RESULTS);
  });

  const overlapFacts = (saved: DailyRecord, diff: ReturnType<typeof applyEgresoReport>) => ({
    events: movements(saved).map(m => [
      m.clinicalEpisodeId,
      m.movementDate,
      m.time,
      'status' in m ? m.status : 'traslado',
    ]),
    conflicts: diff.conflicts.map(c => c.reason),
    occupied: Boolean(saved.beds.R2?.patientName),
  });

  it.each([
    ['2026-11-31', false],
    ['2026-11-31', true],
    ['2026-11-08', false],
    ['2026-11-08', true],
  ] as const)('día civil %s con una tarde posterior, invertir=%s', async (bad, reverse) => {
    const current = record();
    const early = row('06-11-2026 08:30', {
      correctedDay: census,
      correctedTime: '08:30',
      correctedCalendarDay: bad,
    });
    const late = row('06-11-2026 17:45');
    const rows = reverse ? [late, early] : [early, late];
    const called: string[] = [];
    const { diff } = await planStructural({
      baseRecord: current,
      egresoRows: rows,
      evidenceClient: {
        lookupEgresos: async targets => {
          called.push(
            ...targets.map(
              t => 'lookup:' + ((typeof t === 'string' ? t : t.encounterId) || 'por documento')
            )
          );
          return [];
        },
        fetchStatisticalDischarge: async () => {
          called.push('pdf');
          return { base64: 'cGRm' };
        },
      },
      extractStatisticalText: async () =>
        [
          '1.RUN: 12345678-5',
          '24 INGRESO 10-00 02-11-26 Medicina',
          '29 EGRESO 15-20 06-11-26 Domicilio',
        ].join('\n'),
    });
    const saved = await reread(applyCensusImportDiff(current, diff, ctx).record);
    // Like main: the later Friday 17:45 egreso, whatever the malformed row says, in both orders.
    expect(overlapFacts(saved, diff).events.map(event => [event[1], event[2]])).toEqual([
      ['2026-11-06', '17:45'],
    ]);
  });
});

describe('validación de paquetes, recuperación D-1 y matrices A/B y fuzz', () => {
  it.each([
    ['texto inválido', '2026-11-31'],
    ['ausente', undefined],
    ['nulo', null],
    ['lista de una fecha', ['2026-11-06']],
    ['objeto simple', { day: census }],
  ])('paquete sintético y planificación con día civil %s', async (_label, value) => {
    const current = record();
    const iso = ctx.now.toISOString();
    const bundle: unknown = {
      id: 'sintetico',
      startedAt: iso,
      completedAt: iso,
      facilityId: 1342,
      dateStart: census,
      dateEnd: census,
      fichaMedicoCapturedAt: iso,
      gestionCamasCapturedAt: iso,
      sourceSkewMs: 0,
      egresoRows: [
        {
          ...row('06-11-2026 15:20', { correctedDay: census, correctedTime: '15:20' }),
          correctedCalendarDay: value,
        },
      ],
    };
    const accepted = isRayenSyncBundle(bundle);
    if (!accepted) throw new Error('Puente no admitió el paquete');
    const { diff } = await planStructural({
      baseRecord: current,
      bundle,
    });
    const saved = await reread(applyCensusImportDiff(current, diff, ctx).record);
    expect(saved.discharges[0]?.time).toBe('15:20');
    expect(diff.conflicts).toEqual([]);
  });

  it.each([
    '2026-11-06T20:20:00Z',
    '2026-11-06t20:20:00z',
    '2026-11-06 20:20:00+00:00',
    '2026-11-06T24:00:00Z',
    '2026-11-07T00:00:00Z',
  ])('recuperar desde D-1 con instante %s', async raw => {
    const previous = record('2026-11-05');
    const current = { ...record(), beds: {} };
    const snap = {
      capturedAt: ctx.now.toISOString(),
      facilityId: 1342,
      isComplete: true,
      encounters: [],
    };
    const calls: unknown[] = [];
    const rows = await recoverPreviousCensusDischarges(
      previous,
      current,
      plan(current, []),
      snap,
      async targets => {
        calls.push(targets);
        return [
          {
            run: episode.run,
            encounterId: episode.encounterId,
            egreso: { id: 91001, dateDischarge: raw, hasAdministrativeDischarge: true },
          },
        ];
      }
    );
    const diff = applyEgresoReport(plan(current, []), rows, current);
    const saved = await reread(applyCensusImportDiff(current, diff, ctx).record);
    expect(saved.discharges).toHaveLength(1);
  });

  it('A/B de orden por episodio en el censo y el historial, en ambas permutaciones', () => {
    const contenders: EgresoReportRow[] = [];
    for (const time of ['01:00', '07:59', '08:00', '08:30', '08:59', '09:00', '17:45', '23:00']) {
      for (const dd of ['06', '07']) {
        const raw = dd + '-11-2026 ' + time;
        contenders.push(row(raw));
        for (const correctedDay of [census, '2026-11-07', '2026-13-06']) {
          for (const correctedCalendarDay of [undefined, census, '2026-11-07', '2026-11-31']) {
            contenders.push(row(raw, { correctedDay, correctedTime: time, correctedCalendarDay }));
          }
        }
      }
    }
    // Main's key: census day + time (census) and the history key of the row read without the new
    // field. Main keeps the first row on equal keys, so only different keys are a firm choice of main
    // that must hold in both orders; only main's ties may be broken by a valid calendar day.
    const censusKey = (r: EgresoReportRow) => {
      const stamp = correctedStamp(r.fechaEgreso, r.correctedDay, r.correctedTime);
      return `${stamp.correctedDay}T${stamp.correctedTime}`;
    };
    const historyKey = (r: EgresoReportRow) => {
      const stamp = reportClinicalStamp({ ...r, correctedCalendarDay: undefined });
      return stamp ? `${stamp.calendarIso}T${stamp.hhmm}` : null;
    };
    type Winner = (p: EgresoReportRow[]) => EgresoReportRow | undefined;
    const censusWinner: Winner = (p: EgresoReportRow[]) =>
      Array.from(selectReportRowsByEpisode(p, () => episode.encounterId).values())[0];
    const historicalWinner = (p: EgresoReportRow[]) =>
      latestReportRowsByEpisode(p).get(episode.encounterId);
    let firm = 0;
    const changed: string[] = [];
    for (let i = 0; i < contenders.length; i++)
      for (let j = i + 1; j < contenders.length; j++) {
        const [a, b] = [contenders[i], contenders[j]];
        const checks: [Winner, EgresoReportRow | undefined][] = [];
        const [ca, cb] = [censusKey(a), censusKey(b)];
        if (ca !== cb) checks.push([censusWinner, cb > ca ? b : a]);
        const [ha, hb] = [historyKey(a), historyKey(b)];
        if (ha === null || hb === null)
          checks.push([historicalWinner, (ha ?? hb) ? (ha ? a : b) : undefined]);
        else if (ha !== hb) checks.push([historicalWinner, hb > ha ? b : a]);
        for (const [winner, expected] of checks) {
          firm++;
          if (winner([a, b]) !== expected || winner([b, a]) !== expected)
            changed.push(
              JSON.stringify(
                [a, b].map(r => [
                  r.fechaEgreso,
                  r.correctedDay,
                  r.correctedTime,
                  r.correctedCalendarDay,
                ])
              )
            );
        }
      }
    expect(firm).toBeGreaterThan(30000);
    expect(changed.slice(0, 5)).toEqual([]);
  }, 120000);

  it.each([false, true])(
    'historial con dos instantes distintos del mismo episodio, invertir=%s',
    reverse => {
      const early = row('2026-11-06T18:20:00Z');
      const late = row('2026-11-06t20:20:00z');
      const rows = reverse ? [late, early] : [early, late];
      const winner = latestReportRowsByEpisode(rows).get(episode.encounterId);
      expect(winner).toBe(late);
    }
  );

  it.each([
    '2026-11-06T20:20:00Z',
    '2026-11-06t20:20:00z',
    '2026-11-06 20:20:00+00:00',
    '2026-11-6 20:20:00+0000',
    '2026-11-06 20:20:00+0000',
    '2026-11-006 20:20:00+0000',
  ])('plan completo con respuesta administrativa D-1 %s', async raw => {
    const previous = record('2026-11-05');
    const current = { ...record(), beds: {} };
    const calls: string[] = [];
    const { diff } = await planStructural({
      baseRecord: current,
      encounters: [],
      egresoRows: [],
      isAdmin: true,
      dailyRecord: {
        getAuthoritativeForDate: async (day: string) => (day === previous.date ? previous : null),
        getForDate: async (day: string) => (day === previous.date ? previous : null),
        getLocalForDateWithMeta: async () => ({
          record: null,
          hasPendingWrites: false,
          writeState: 'none',
        }),
      } as unknown as DailyRecordRepositoryPort,
      evidenceClient: {
        lookupEgresos: async targets =>
          targets.flatMap(t => {
            if (typeof t === 'string' || t.encounterId !== episode.encounterId) return [];
            calls.push(t.encounterId);
            return [
              {
                run: episode.run,
                encounterId: episode.encounterId,
                egreso: { id: 91001, dateDischarge: raw, hasAdministrativeDischarge: true },
              },
            ];
          }),
      },
    });
    const saved = await reread(applyCensusImportDiff(current, diff, ctx).record);
    expect(saved.discharges).toHaveLength(1);
    expect(saved.discharges[0]).toMatchObject({ movementDate: census, time: '15:20' });
    expect(diff.conflicts).toEqual([]);
  });

  /** Everything a user or the history can observe from one report row. */
  const observe = async (source: EgresoReportRow) => {
    const current = record();
    const diff = applyEgresoReport(plan(current), [source], current);
    const saved = await reread(applyCensusImportDiff(current, diff, ctx).record);
    const history = await reconstructHistoricalSnapshotAtClose(
      census,
      { capturedAt: ctx.now.toISOString(), facilityId: 1342, isComplete: true, encounters: [] },
      record(),
      [source],
      { fetchReport: async () => ({ base64: '', error: 'sin informe adicional' }) }
    );
    const stamp = correctedStamp(
      source.fechaEgreso,
      source.correctedDay,
      source.correctedTime,
      source.correctedCalendarDay
    );
    return {
      stamp: [stamp.correctedDay ?? null, stamp.correctedTime ?? null],
      clinical: reportClinicalStamp(source),
      latest: latestReportRowsByEpisode([source]).has(episode.encounterId),
      movements: movements(saved).map(m => [m.movementDate, m.time, m.movementDateSource ?? null]),
      conflicts: diff.conflicts.map(c => c.reason),
      occupied: Boolean(saved.beds.R2?.patientName),
      historyConflicts: history.conflicts.length,
      historyEncounters: history.snapshot.encounters.length,
    };
  };

  const BASE_ROWS: [string, EgresoReportRow][] = [
    ['antigua 08:30', row('06-11-2026 08:30', { correctedDay: census, correctedTime: '08:30' })],
    ['antigua 15:20', row('', { correctedDay: census, correctedTime: '15:20' })],
    ['masiva sábado 08:30', row('07-11-2026 08:30')],
    ['mes 13', row('06-11-2026 12:15', { correctedDay: '2026-13-06', correctedTime: '07:00' })],
    // The same instant with the day written as 6, 06 and 006 (Date reads all three as day 6).
    ['instante día 6', row('2026-11-6 20:20:00+0000')],
    ['instante día 06', row('2026-11-06 20:20:00+0000')],
    ['instante día 006', row('2026-11-006 20:20:00+0000')],
  ];

  // Values that are not a valid text calendar day coherent with these rows (types and formats).
  const ODD_VALUES: unknown[] = [
    null,
    '',
    ' ',
    'texto',
    '2026-11-31',
    '2026-13-06',
    '2026-02-29',
    '2026-11-05',
    '2026-11-08',
    ' 2026-11-06',
    '2026-11-06 ',
    '2026-11-6',
    '06-11-2026',
    '2026/11/06',
    '2026-11-06T00:00:00Z',
    ['2026-11-06'],
    { day: '2026-11-06' },
    20261106,
    true,
    Number.NaN,
    new Date('2026-11-06T12:00:00Z'),
  ];

  // Same rows without the field, measured on main (9d0fa122a) with this observation. Movements are
  // compared by date and time: main has no `movementDateSource` marker.
  const FIELD_FUZZ_MAIN_RESULTS: Record<string, unknown> = {
    'antigua 08:30': {
      stamp: ['2026-11-06', '08:30'],
      clinical: { iso: '2026-11-06', calendarIso: '2026-11-06', hhmm: '08:30' },
      latest: true,
      movements: [['2026-11-07', '08:30']],
      conflicts: [],
      occupied: false,
      historyConflicts: 0,
      historyEncounters: 0,
    },
    'antigua 15:20': {
      stamp: ['2026-11-06', '15:20'],
      clinical: { iso: '2026-11-06', calendarIso: '2026-11-06', hhmm: '15:20' },
      latest: true,
      movements: [['2026-11-06', '15:20']],
      conflicts: [],
      occupied: false,
      historyConflicts: 0,
      historyEncounters: 0,
    },
    'masiva sábado 08:30': {
      stamp: ['2026-11-06', '08:30'],
      clinical: { iso: '2026-11-06', calendarIso: '2026-11-07', hhmm: '08:30' },
      latest: true,
      movements: [['2026-11-07', '08:30']],
      conflicts: [],
      occupied: false,
      historyConflicts: 0,
      historyEncounters: 0,
    },
    'mes 13': {
      stamp: ['2026-11-06', '12:15'],
      clinical: { iso: '2026-13-06', calendarIso: '2026-13-06', hhmm: '07:00' },
      latest: true,
      movements: [['2026-11-06', '12:15']],
      conflicts: [],
      occupied: false,
      historyConflicts: 1,
      historyEncounters: 0,
    },
    'instante día 6': {
      stamp: [null, null],
      clinical: { iso: '2026-11-06', calendarIso: '2026-11-06', hhmm: '15:20' },
      latest: true,
      movements: [],
      conflicts: [
        'El informe de Gestión de Camas contiene una fecha/hora de egreso inválida para el RUN 123456785; no se aplicó.',
      ],
      occupied: true,
      historyConflicts: 0,
      historyEncounters: 0,
    },
    'instante día 06': {
      stamp: [null, null],
      clinical: { iso: '2026-11-06', calendarIso: '2026-11-06', hhmm: '15:20' },
      latest: true,
      movements: [],
      conflicts: [
        'El informe de Gestión de Camas contiene una fecha/hora de egreso inválida para el RUN 123456785; no se aplicó.',
      ],
      occupied: true,
      historyConflicts: 0,
      historyEncounters: 0,
    },
    'instante día 006': {
      stamp: [null, null],
      clinical: { iso: '2026-11-06', calendarIso: '2026-11-06', hhmm: '15:20' },
      latest: true,
      movements: [],
      conflicts: [
        'El informe de Gestión de Camas contiene una fecha/hora de egreso inválida para el RUN 123456785; no se aplicó.',
      ],
      occupied: true,
      historyConflicts: 0,
      historyEncounters: 0,
    },
  };

  it.each(BASE_ROWS)(
    '%s: ningún valor raro del día civil cambia el resultado de main',
    async (label, base) => {
      const baseline = await observe(base);
      expect({
        ...baseline,
        movements: baseline.movements.map(([date, time]) => [date, time]),
      }).toEqual(FIELD_FUZZ_MAIN_RESULTS[label]);
      for (const value of ODD_VALUES) {
        const source = { ...base, correctedCalendarDay: value } as unknown as EgresoReportRow;
        expect({ value: String(value), ...(await observe(source)) }).toEqual({
          value: String(value),
          ...baseline,
        });
      }
    }
  );
});
