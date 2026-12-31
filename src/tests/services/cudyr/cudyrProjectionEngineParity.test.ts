import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import {
  projectCudyrPeriod,
  serializeNeonatalContextsForDate,
} from '@/services/cudyr/cudyrProjectionEngine';
import { applyCudyrCensusEvidence } from '@/services/cudyr/cudyrCensusSource';
import {
  classifyCudyrDay,
  cudyrDayClientContentDigest,
  cudyrDayV3Fingerprint,
} from '@/services/cudyr/cudyrDayStatus';
import {
  applyLocalPendingCudyrOverlay,
  mergeCudyrMonthProjection,
  missingDatesInProjection,
  sliceCudyrReportDataset,
} from '@/services/cudyr/cudyrMonthProjectionService';
import { prepareCudyrCensusApproval } from '@/services/cudyr/cudyrCensusApproval';
import { cudyrReportCache, cudyrReportIsVerified } from '@/services/cudyr/cudyrReportCache';
import { recoverCudyrMonthlyReports } from '@/features/cudyr/recovery/cudyrMonthlyRecovery';
import { admitSyntheticSession, clearSyntheticSession } from '@/tests/utils/syntheticSession';
import { pendingCudyrRecoveryPlan } from '@/features/cudyr/recovery/cudyrMonthlyRecoveryPlan';
import { planCudyrReads } from '@/features/rayen-import/domain/cudyrCapturePlan';
import { createClinicalCudyrCoordinator } from '@/features/rayen-import/domain/clinicalCudyrCoordinator';
import { createDailyCudyrRecoveryReader } from '@/features/rayen-import/workflow/dailyCudyrRecoveryReader';
import { supplementRequest } from '@/tests/fixtures/cudyrSupplementFixture';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { ArchivedCudyrSupplement } from '@/services/cudyr/cudyrSupplementService';
import {
  confirmedReportInput,
  reportCapture,
  reportObservation,
  reportPatient,
  reportRecord,
} from './reportFixtures';

const require = createRequire(import.meta.url);
const cjsEngine = require('../../../../functions/lib/generated/cudyrProjectionEngine.cjs');

const makeSupplement = (
  patients: Array<{
    sourceRow: number;
    patientName: string;
    document: string;
    category: string | null;
    sourceDay?: number;
  }>,
  id = 'archive-v3-1',
  observedAt = '2026-11-02T17:00:00Z'
): ArchivedCudyrSupplement => {
  const base = supplementRequest().report;
  const template = base.patients[0]!;
  return {
    id,
    bytesVerified: true,
    month: '2026-10',
    importedAt: observedAt,
    capture: { source: 'extension_monthly_report', observedAt },
    report: {
      ...base,
      patients: patients.map((item, idx) => ({
        ...template,
        sourceRow: item.sourceRow,
        ordinal: idx + 1,
        patientName: item.patientName,
        document: item.document,
        days: template.days.map(day => {
          const target = item.sourceDay ?? 3;
          const hit = day.sourceDay === target && item.category !== null;
          return {
            ...day,
            category: hit ? item.category : null,
            originalValue: hit ? item.category! : '',
            state: hit ? 'category' : 'blank',
          };
        }),
      })),
    },
  } as ArchivedCudyrSupplement;
};

describe('PR 3 CUDYR projection engine parity, day lifecycle & selective sync', () => {
  it('produces identical output between TypeScript client engine and bundled Node CJS engine', async () => {
    const mother = reportPatient({
      bedId: 'H5C2',
      clinicalEpisodeId: 'ep-mother-p',
      patientName: 'Ana Sofía Prueba',
      firstName: 'Ana Sofía',
      lastName: 'Prueba',
      secondLastName: '',
      rut: '11.111.111-1',
      cudyr: undefined,
      clinicalCrib: reportPatient({
        bedId: 'H5C2',
        bedMode: 'Cuna',
        clinicalEpisodeId: 'ep-crib-p',
        patientName: 'Rn De Ana Prueba',
        rut: '',
        cudyr: undefined,
      }),
    });
    const input = confirmedReportInput({
      from: '2026-10-02',
      to: '2026-10-04',
      generatedAt: '2026-11-04T20:00:00Z',
      sourcePolicy: 'eloisa_only',
      coverage: [
        { date: '2026-10-02', state: 'disponible', lastSyncedAt: '', runId: '' },
        { date: '2026-10-03', state: 'sin_censo', lastSyncedAt: '', runId: '' },
        { date: '2026-10-04', state: 'disponible', lastSyncedAt: '', runId: '' },
      ],
      records: [
        reportRecord('2026-10-02', { H5C2: mother }),
        reportRecord('2026-10-04', { H5C2: mother }),
      ],
      observations: [
        reportObservation({
          id: 'obs-m-1',
          eventKey: 'ev-m-1',
          censusDate: '2026-10-02',
          evaluation: {
            ...reportObservation().evaluation,
            clinicalEpisodeId: 'ep-mother-p',
            category: 'C2',
          },
        }),
      ],
      captures: [
        reportCapture({
          id: 'cap-m-1',
          censusDate: '2026-10-02',
          observationIds: ['obs-m-1'],
          capture: {
            ...reportCapture().capture,
            clinicalEpisodeId: 'ep-mother-p',
            observedAt: '2026-10-04T18:00:00Z',
          },
          receivedAt: '2026-10-04T18:00:00Z',
        }),
      ],
    });
    const supplement = makeSupplement([
      {
        sourceRow: 10,
        patientName: 'Ana Sofía Prueba',
        document: '11111111-1',
        category: 'C2',
        sourceDay: 3,
      },
      {
        sourceRow: 11,
        patientName: 'RN DE ANA PRUEBA',
        document: '11111111-1',
        category: 'D1',
        sourceDay: 3,
      },
    ]);

    const tsResult = await projectCudyrPeriod({
      input,
      supplements: [supplement],
      reviews: [],
      censusSources: [],
    });
    const cjsResult = await cjsEngine.projectCudyrPeriod({
      input,
      supplements: [supplement],
      reviews: [],
      censusSources: [],
    });

    expect(cjsResult.dataset.rows).toEqual(tsResult.dataset.rows);
    expect(cjsResult.dataset.coverage).toEqual(tsResult.dataset.coverage);
    expect([...cjsResult.archiveByDate.entries()]).toEqual([...tsResult.archiveByDate.entries()]);

    const tsHash = await cudyrDayV3Fingerprint({
      date: '2026-10-02',
      rows: tsResult.dataset.rows.filter(r => r.date === '2026-10-02'),
      coverage: tsResult.dataset.coverage.find(d => d.date === '2026-10-02'),
      archive: tsResult.archiveByDate.get('2026-10-02')!,
    });
    const cjsHash = await cjsEngine.cudyrDayV3Fingerprint({
      date: '2026-10-02',
      rows: cjsResult.dataset.rows.filter((r: { date: string }) => r.date === '2026-10-02'),
      coverage: cjsResult.dataset.coverage.find((d: { date: string }) => d.date === '2026-10-02'),
      archive: cjsResult.archiveByDate.get('2026-10-02'),
    });
    expect(cjsHash).toBe(tsHash);
    expect(cjsHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('preserves frozen conforme days verbatim even under a contradictory XLS while bridging continuity to mutable target days', async () => {
    const adult = reportPatient({
      bedId: 'R1',
      clinicalEpisodeId: 'ep-cont-v3',
      patientName: 'Paciente Continuo',
      rut: '22.222.222-2',
      admissionDate: '2026-10-01',
      admissionTime: '10:00',
      cudyr: undefined,
    });
    const fullInput = confirmedReportInput({
      from: '2026-10-02',
      to: '2026-10-04',
      generatedAt: '2026-11-04T20:00:00Z',
      sourcePolicy: 'eloisa_only',
      coverage: [
        { date: '2026-10-02', state: 'disponible', lastSyncedAt: '', runId: '' },
        { date: '2026-10-03', state: 'sin_censo', lastSyncedAt: '', runId: '' },
        { date: '2026-10-04', state: 'disponible', lastSyncedAt: '', runId: '' },
      ],
      records: [
        reportRecord('2026-10-02', { R1: adult }),
        reportRecord('2026-10-04', { R1: adult }),
      ],
      observations: [
        reportObservation({
          id: 'obs-c-1',
          eventKey: 'ev-c-1',
          censusDate: '2026-10-02',
          evaluation: {
            ...reportObservation().evaluation,
            clinicalEpisodeId: 'ep-cont-v3',
            category: 'B2',
          },
        }),
      ],
      captures: [
        reportCapture({
          id: 'cap-c-1',
          censusDate: '2026-10-02',
          observationIds: ['obs-c-1'],
          capture: {
            ...reportCapture().capture,
            clinicalEpisodeId: 'ep-cont-v3',
            observedAt: '2026-10-04T18:00:00Z',
          },
          receivedAt: '2026-10-04T18:00:00Z',
        }),
      ],
    });

    const initial = await projectCudyrPeriod({
      input: fullInput,
      supplements: [],
      reviews: [],
      censusSources: [],
    });
    const frozenDay2Rows = initial.dataset.rows.filter(r => r.date === '2026-10-02');
    const frozenDay2Cov = initial.dataset.coverage.find(d => d.date === '2026-10-02')!;
    const frozenDay2Archive = initial.archiveByDate.get('2026-10-02')!;
    const frozenContext = serializeNeonatalContextsForDate(
      frozenDay2Rows,
      initial.neonatalContexts
    );

    // Reproject ONLY 2026-10-03 and 2026-10-04 without passing 2026-10-02 DailyRecord,
    // and inject a contradictory XLS category ('D3') on 2026-10-03 (for night 2026-10-02).
    const contradictoryXls = makeSupplement(
      [
        {
          sourceRow: 10,
          patientName: 'Paciente Continuo',
          document: '22222222-2',
          category: 'D3',
          sourceDay: 3,
        },
      ],
      'archive-contradictory'
    );
    const partialInput = confirmedReportInput({
      from: '2026-10-02',
      to: '2026-10-04',
      generatedAt: '2026-11-04T20:00:00Z',
      sourcePolicy: 'eloisa_only',
      coverage: [
        { date: '2026-10-03', state: 'sin_censo', lastSyncedAt: '', runId: '' },
        { date: '2026-10-04', state: 'disponible', lastSyncedAt: '', runId: '' },
      ],
      records: [reportRecord('2026-10-04', { R1: adult })],
      observations: [],
      captures: [],
    });
    const reprojected = await projectCudyrPeriod({
      input: partialInput,
      supplements: [contradictoryXls],
      reviews: [],
      censusSources: [],
      frozenDays: [
        {
          date: '2026-10-02',
          rows: frozenDay2Rows,
          coverage: frozenDay2Cov,
          archive: frozenDay2Archive,
          context: frozenContext,
        },
      ],
      targetDates: new Set(['2026-10-03', '2026-10-04']),
    });

    // Frozen day 2026-10-02 MUST remain byte-for-byte identical (still B2, untouched by D3 XLS).
    expect(reprojected.dataset.rows.filter(r => r.date === '2026-10-02')).toEqual(frozenDay2Rows);
    expect(reprojected.archiveByDate.get('2026-10-02')).toEqual(frozenDay2Archive);
    // Cross-day continuity MUST still bridge 2026-10-03 using frozen 2026-10-02 + live 2026-10-04!
    expect(
      reprojected.dataset.rows.filter(
        r => r.date === '2026-10-03' && r.contextSource === 'hhr_census_continuity'
      )
    ).toHaveLength(1);
  });

  it('classifies open, pending reasons, conforme with <100% confirmed absence, DST closures, and approvable reconstructions', async () => {
    const res = await projectCudyrPeriod({
      input: confirmedReportInput(),
      supplements: [],
      reviews: [],
      censusSources: [],
    });
    const row = res.dataset.rows[0]!;
    const cov = { date: '2026-04-04', state: 'disponible' as const, lastSyncedAt: '', runId: '' };

    // Chile/Rapa Nui autumn DST weekend (2026-04-04 -> 2026-04-05 12:00 Pacific/Easter = 18:00Z).
    const beforeDstNoon = classifyCudyrDay({
      date: '2026-04-04',
      rows: [{ ...row, date: '2026-04-04' }],
      coverage: cov,
      archive: { date: '2026-04-04', state: 'open', reason: 'Abierta' },
      now: new Date('2026-04-05T17:59:00Z'),
    });
    expect(beforeDstNoon.state).toBe('open');
    expect(beforeDstNoon.needsEloisa).toBe(false);

    // Confirmed absence (<100% compliance) after noon closes as `conforme`!
    const absentRow = {
      ...row,
      date: '2026-04-04',
      evaluation: null,
      cudyrStatus: 'sin_registro_observado' as const,
      monthlyEvidence: {
        reportId: 'r1',
        sourceDate: '2026-04-05',
        checkedAt: '2026-04-06T12:00:00Z',
        state: 'absent' as const,
      },
    };
    const conformeWithAbsence = classifyCudyrDay({
      date: '2026-04-04',
      rows: [absentRow],
      coverage: cov,
      archive: { date: '2026-04-04', state: 'complete', reason: 'Comprobado' },
      now: new Date('2026-04-05T18:01:00Z'),
    });
    expect(conformeWithAbsence.state).toBe('conforme');
    expect(conformeWithAbsence.eligible).toBe(1);
    expect(conformeWithAbsence.categorized).toBe(0);
    expect(conformeWithAbsence.needsEloisa).toBe(false);

    // Documentary reconstruction awaiting human approval: pending/census_missing, NOT needsEloisa, YES approvable!
    const reconstructed = classifyCudyrDay({
      date: '2026-04-04',
      rows: [absentRow],
      coverage: {
        ...cov,
        documentaryReconstruction: {
          date: '2026-04-04',
          reason: 'Reconstrucción documental',
          evidenceHashes: ['a'.repeat(64)],
        },
      },
      archive: { date: '2026-04-04', state: 'complete', reason: 'Comprobado' },
      now: new Date('2026-04-05T18:01:00Z'),
    });
    expect(reconstructed.state).toBe('pending');
    expect(reconstructed.reason).toBe('census_missing');
    expect(reconstructed.needsEloisa).toBe(false);
    expect(reconstructed.approvable).toBe(true);

    // Identity conflict only -> pending/identity_conflict and needsEloisa = false (no wasted Eloísa fetch).
    const conflictOnly = classifyCudyrDay({
      date: '2026-04-04',
      rows: [{ ...row, date: '2026-04-04', cudyrStatus: 'por_revisar' as const }],
      coverage: cov,
      archive: { date: '2026-04-04', state: 'pending', reason: '1 conflicto' },
      now: new Date('2026-04-05T18:01:00Z'),
    });
    expect(conflictOnly.state).toBe('pending');
    expect(conflictOnly.reason).toBe('identity_conflict');
    expect(conflictOnly.needsEloisa).toBe(false);
  });

  it('skips all Eloísa CUDYR reads, writes and monthly recovery calls for conforme dates and keeps offline overlay ephemeral', async () => {
    const patient = reportPatient({ clinicalEpisodeId: 'ep-sync-1' });
    const rec = DataFactory.createMockDailyRecord('2026-10-05', {
      beds: { R1: patient as never },
    });
    const conformeBoth = new Set(['2026-10-04', '2026-10-05']);

    // 1. planCudyrReads -> zero reads, zero captures when both D and D-1 are conforme.
    const plan = planCudyrReads(
      rec,
      [{ bedId: 'R1', clinicalCrib: false, patient: patient as never }],
      {
        archiveCudyrCapture: vi.fn(),
        conformeCudyrDates: conformeBoth,
      }
    );
    expect(plan.needsRead).toBe(false);
    expect(plan.captureEpisodes).toEqual([]);
    expect(plan.cudyrEpisodeIds).toEqual([]);
    expect(plan.historicalCudyrEpisodeIds).toEqual([]);

    // 2. createClinicalCudyrCoordinator -> never touches current or prior conforme days.
    const applyBatch = vi.fn();
    const coordinator = createClinicalCudyrCoordinator({
      censusDate: '2026-10-05',
      clinicalEpisodeIds: ['ep-sync-1'],
      conformeCudyrDates: conformeBoth,
      source: {
        map: new Map([
          [
            'ep-sync-1',
            {
              source: 'gestion_camas',
              category: 'A1',
              observations: [],
            } as never,
          ],
        ]),
        historyAvailable: true,
        observedEpisodeIds: ['ep-sync-1'],
      },
      applyBatch,
      enqueueWrite: op => op(),
      onPersistenceEvidence: vi.fn(),
      onRetries: vi.fn(),
      onHistoricalPatch: vi.fn(),
      onAdministrativeOverridePreserved: vi.fn(),
      onError: vi.fn(),
    });
    const applied = await coordinator.apply(patient as never, 'ep-sync-1', 'R1');
    expect(applied.patient).toBe(patient);
    expect(applyBatch).not.toHaveBeenCalled();

    // 3. createDailyCudyrRecoveryReader -> zero capture calls when both dates are conforme.
    const captureSpy = vi.fn();
    const loadDaySpy = vi.fn();
    const reader = createDailyCudyrRecoveryReader({
      signal: new AbortController().signal,
      loadDay: loadDaySpy,
      now: () => new Date('2026-10-08T18:00:00Z'),
      capture: captureSpy,
      conformeDates: conformeBoth,
    });
    const recovery = await reader(rec, ['ep-sync-1'], { map: new Map(), historyAvailable: false });
    expect(recovery.errors).toEqual([]);
    expect(captureSpy).not.toHaveBeenCalled();
    expect(loadDaySpy).not.toHaveBeenCalled();

    // 4. pendingCudyrRecoveryPlan -> skips conforme & non-needsEloisa pending days in Policy v3.
    const merged = mergeCudyrMonthProjection('2026-10', {
      policyVersion: 3,
      state: 'ready',
      month: '2026-10',
      revision: 2,
      generatedAt: '2026-10-08T18:00:00Z',
      days: {
        '2026-10-01': {
          date: '2026-10-01',
          revision: 1,
          fingerprint: 'a'.repeat(64),
          state: 'conforme',
          archiveState: 'complete',
          censusAccepted: true,
          approvable: true,
          needsEloisa: false,
          eligible: 1,
          categorized: 1,
          review: 0,
          excluded: 0,
        },
        '2026-10-02': {
          date: '2026-10-02',
          revision: 1,
          fingerprint: 'b'.repeat(64),
          state: 'pending',
          reason: 'identity_conflict',
          archiveState: 'pending',
          censusAccepted: true,
          approvable: false,
          needsEloisa: false,
          eligible: 1,
          categorized: 0,
          review: 1,
          excluded: 0,
        },
      },
      changedDays: [
        {
          date: '2026-10-01',
          revision: 1,
          fingerprint: 'a'.repeat(64),
          rows: [],
          coverage: { date: '2026-10-01', state: 'disponible', lastSyncedAt: '', runId: '' },
          archive: { date: '2026-10-01', state: 'complete', reason: 'OK' },
          exclusions: [],
          issues: [],
        },
        {
          date: '2026-10-02',
          revision: 1,
          fingerprint: 'b'.repeat(64),
          rows: [],
          coverage: { date: '2026-10-02', state: 'disponible', lastSyncedAt: '', runId: '' },
          archive: { date: '2026-10-02', state: 'pending', reason: 'Conflicto' },
          exclusions: [],
          issues: [],
        },
      ],
      removedDates: [],
      readIncomplete: false,
    });
    expect(pendingCudyrRecoveryPlan(merged, new Date('2026-10-08T18:00:00Z')).dates).toEqual([]);

    // 5. Offline local pending overlay never mutates the shared cached dataset.
    const withRow = {
      ...merged,
      rows: [
        {
          ...(
            await projectCudyrPeriod({
              input: confirmedReportInput(),
              supplements: [],
              reviews: [],
              censusSources: [],
            })
          ).dataset.rows[0]!,
          date: '2026-10-01',
          clinicalEpisodeId: 'ep-local-1',
        },
      ],
    };
    const overlaid = applyLocalPendingCudyrOverlay(withRow, [
      { clinicalEpisodeId: 'ep-local-1', dates: ['2026-10-01'] },
    ]);
    expect(overlaid.rows[0]!.cudyrStatus).toBe('guardado_pendiente');
    expect(overlaid.dayStatuses?.['2026-10-01']?.reason).toBe('local_unsaved');
    expect(overlaid.dayStatuses?.['2026-10-01']?.approvable).toBe(false);
    expect(overlaid.archivedCoverage?.find(d => d.date === '2026-10-01')?.state).toBe('pending');
    expect(overlaid.localPendingApplied).toBe(true);
    expect(withRow.rows[0]!.cudyrStatus).not.toBe('guardado_pendiente');
    expect(withRow.dayStatuses?.['2026-10-01']?.state).toBe('conforme');
  });

  it('maintains full vs incremental parity for a 00:30 discharge on frozen D+1 and reconciles discharge corrections on documentary-only episodes (P1-5, P2-9)', async () => {
    const patient = reportPatient({
      bedId: 'R1',
      clinicalEpisodeId: 'ep-0030',
      patientName: 'Paciente Alta Madrugada',
      rut: '44.444.444-4',
      admissionDate: '2026-10-01',
      admissionTime: '10:00',
      cudyr: undefined,
    });
    const d1Record = reportRecord('2026-10-02', { R1: patient });
    const d2Record = {
      ...reportRecord('2026-10-03', {}),
      discharges: [
        {
          id: 'dis-0030',
          bedName: 'R1',
          bedId: 'R1',
          bedType: 'Intermedia',
          patientName: 'Paciente Alta Madrugada',
          rut: '44.444.444-4',
          diagnosis: 'Diagnóstico',
          status: 'Vivo' as const,
          time: '00:30',
          movementDate: '2026-10-03',
          clinicalEpisodeId: 'ep-0030',
        },
      ],
    };

    const fullInput = confirmedReportInput({
      from: '2026-10-02',
      to: '2026-10-03',
      generatedAt: '2026-10-05T18:00:00Z',
      sourcePolicy: 'eloisa_only',
      coverage: [
        { date: '2026-10-02', state: 'disponible', lastSyncedAt: '', runId: '' },
        { date: '2026-10-03', state: 'disponible', lastSyncedAt: '', runId: '' },
      ],
      records: [d1Record, d2Record],
      observations: [],
      captures: [],
    });

    const full = await projectCudyrPeriod({
      input: fullInput,
      supplements: [],
      reviews: [],
      censusSources: [],
    });
    const fullD1 = full.dataset.rows.find(
      r => r.date === '2026-10-02' && r.clinicalEpisodeId === 'ep-0030'
    )!;
    expect(fullD1.eligibility).toBe('no_elegible');
    expect(fullD1.movements).toHaveLength(1);

    // Freeze D+1 (2026-10-03) and reproject ONLY D (2026-10-02) without D+1's DailyRecord!
    const d2Rows = full.dataset.rows.filter(r => r.date === '2026-10-03');
    const d2Cov = full.dataset.coverage.find(d => d.date === '2026-10-03')!;
    const d2Context = serializeNeonatalContextsForDate(d2Rows, full.neonatalContexts, '2026-10-03');
    expect(d2Context.dailyMovements).toHaveLength(1);

    const incremental = await projectCudyrPeriod({
      input: {
        ...fullInput,
        records: [d1Record],
        coverage: [{ date: '2026-10-02', state: 'disponible', lastSyncedAt: '', runId: '' }],
      },
      supplements: [],
      reviews: [],
      censusSources: [],
      frozenDays: [
        {
          date: '2026-10-03',
          rows: d2Rows,
          coverage: d2Cov,
          archive: full.archiveByDate.get('2026-10-03'),
          context: d2Context,
        },
      ],
      targetDates: new Set(['2026-10-02']),
    });
    const incD1 = incremental.dataset.rows.find(
      r => r.date === '2026-10-02' && r.clinicalEpisodeId === 'ep-0030'
    )!;
    expect(incD1.eligibility).toBe('no_elegible');
    expect(incD1.movements).toHaveLength(1);
    expect(incD1.eligibilityReason).toBe(fullD1.eligibilityReason);

    // P2-9: Documentary-only episode with a discharge correction before 01:00 cutoff MUST become no_elegible!
    const docSupplement = makeSupplement(
      [
        {
          sourceRow: 10,
          patientName: 'Paciente Documental',
          document: '55555555-5',
          category: 'C2',
          sourceDay: 3,
        },
      ],
      'archive-doc-corr',
      '2026-11-02T17:00:00Z'
    );
    const docResult = await projectCudyrPeriod({
      input: confirmedReportInput({
        from: '2026-10-02',
        to: '2026-10-02',
        generatedAt: '2026-11-04T20:00:00Z',
        sourcePolicy: 'eloisa_only',
        coverage: [{ date: '2026-10-02', state: 'sin_censo', lastSyncedAt: '', runId: '' }],
        records: [],
        observations: [],
        captures: [],
        corrections: [
          {
            schemaVersion: 1,
            clinicalEpisodeId: '999001',
            revision: 1,
            operationId: '00000000-0000-4000-8000-000000000901',
            actualDischarge: { date: '2026-10-02', time: '22:00', timeZone: 'Pacific/Easter' },
            reason: 'Alta real previa al corte',
            authorityDate: '2026-10-02',
            admissionDate: '2026-10-01',
            sourceContexts: [],
            updatedAt: '2026-11-03T12:00:00Z',
            updatedBy: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          },
        ],
      }),
      supplements: [docSupplement],
      reviews: [
        {
          schemaVersion: 1,
          month: '2026-10',
          revision: 1,
          verification: 'reviewed_documentary_context',
          updatedAt: '2026-11-03T10:00:00Z',
          reviewedBy: { uid: 'u1', name: 'Nurse', email: 'n@example.com', role: 'nurse_hospital' },
          files: [],
          reconstructedDays: [
            {
              date: '2026-10-02',
              reason: 'Reconstruido con evidencia',
              evidenceHashes: ['a'.repeat(64)],
            },
          ],
          entries: [
            {
              date: '2026-10-02',
              reportId: 'archive-doc-corr',
              sourceRow: 10,
              clinicalEpisodeId: '999001',
              admissionAt: '2026-10-01T10:00:00-05:00',
              dischargeAt: '2026-10-04T10:00:00-05:00',
              modality: 'hospitalizacion',
              group: 'intermedia',
              bedId: 'R1',
              bedName: 'R1',
              document: '55555555-5',
              documentType: 'RUT',
              basis: 'reviewed_documentary_context',
              reason: 'Estadía verificada en PDF clínico.',
              evidenceHashes: ['a'.repeat(64)],
            },
          ],
        },
      ],
      censusSources: [],
    });
    const docRow = docResult.dataset.rows.find(r => r.clinicalEpisodeId === '999001')!;
    expect(docRow.correction?.actualDischarge?.date).toBe('2026-10-02');
    expect(docRow.eligibility).toBe('no_elegible');
  });

  it('handles all 4 (D-1, D) conformance quadrants in planCudyrReads without dropping D recovery or D-1 capture receipts (P1-6)', () => {
    const patient = reportPatient({ clinicalEpisodeId: 'ep-q-1' });
    const rec = DataFactory.createMockDailyRecord('2026-10-05', {
      beds: { R1: patient as never },
    });
    const eligible = [{ bedId: 'R1', clinicalCrib: false, patient: patient as never }];
    const archiveSpy = vi.fn();

    // Q1: D-1 conforme, D conforme -> skip all
    const q1 = planCudyrReads(rec, eligible, {
      archiveCudyrCapture: archiveSpy,
      conformeCudyrDates: new Set(['2026-10-04', '2026-10-05']),
    });
    expect(q1.needsRead).toBe(false);
    expect(q1.recoveryEpisodeIds).toEqual([]);
    expect(q1.captureEpisodes).toEqual([]);

    // Q2: D-1 conforme, D pending -> MUST keep recoveryEpisodeIds & captureEpisodes for overdue D while skipping D-1 historical write!
    const q2 = planCudyrReads(rec, eligible, {
      archiveCudyrCapture: archiveSpy,
      conformeCudyrDates: new Set(['2026-10-04']),
    });
    expect(q2.needsRead).toBe(true);
    expect(q2.cudyrEpisodeIds).toEqual(['ep-q-1']);
    expect(q2.historicalCudyrEpisodeIds).toEqual([]);
    expect(q2.recoveryEpisodeIds).toEqual(['ep-q-1']);
    expect(q2.captureEpisodes).toEqual(['ep-q-1']);

    // Q3: D-1 pending, D conforme -> MUST keep historicalCudyrEpisodeIds, recoveryEpisodeIds AND captureEpisodes for D-1 archive receipts while skipping D writes!
    const q3 = planCudyrReads(rec, eligible, {
      archiveCudyrCapture: archiveSpy,
      conformeCudyrDates: new Set(['2026-10-05']),
    });
    expect(q3.needsRead).toBe(true);
    expect(q3.cudyrEpisodeIds).toEqual([]);
    expect(q3.historicalCudyrEpisodeIds).toEqual(['ep-q-1']);
    expect(q3.recoveryEpisodeIds).toEqual(['ep-q-1']);
    expect(q3.captureEpisodes).toEqual(['ep-q-1']);

    // Q4: D-1 pending, D pending -> full normal behavior
    const q4 = planCudyrReads(rec, eligible, {
      archiveCudyrCapture: archiveSpy,
      conformeCudyrDates: new Set(),
    });
    expect(q4.needsRead).toBe(true);
    expect(q4.cudyrEpisodeIds).toEqual(['ep-q-1']);
    expect(q4.historicalCudyrEpisodeIds).toEqual(['ep-q-1']);
    expect(q4.recoveryEpisodeIds).toEqual(['ep-q-1']);
    expect(q4.captureEpisodes).toEqual(['ep-q-1']);
  });

  it('keeps clean cache pure of offline overlays, blocks approval on local pending/issues, and detects truncated merge gaps (P1-9, P1-10, P1-12)', async () => {
    admitSyntheticSession('owner-overlay', '1');
    try {
      const owner = {};
      const store = cudyrReportCache(owner, 'owner-overlay:1', false);
      const baseDataset = (
        await projectCudyrPeriod({
          input: confirmedReportInput({
            from: '2026-09-01',
            to: '2026-09-30',
            generatedAt: '2026-10-05T18:00:00Z',
            records: [
              reportRecord('2026-09-01', {
                R1: reportPatient({
                  clinicalEpisodeId: 'ep-off-1',
                  admissionDate: '2026-08-30',
                  admissionTime: '10:00',
                }),
              }),
            ],
            coverage: Array.from({ length: 30 }, (_, i) => ({
              date: `2026-09-${String(i + 1).padStart(2, '0')}`,
              state: 'disponible' as const,
              lastSyncedAt: '',
              runId: '',
            })),
          }),
          supplements: [],
          reviews: [],
          censusSources: [],
        })
      ).dataset;
      const cleanRows = [
        {
          ...baseDataset.rows[0]!,
          date: '2026-09-01',
          clinicalEpisodeId: 'ep-off-1',
        },
      ];
      const cleanCoverage = Array.from({ length: 30 }, (_, i) => ({
        date: `2026-09-${String(i + 1).padStart(2, '0')}`,
        state: 'disponible' as const,
        lastSyncedAt: '',
        runId: '',
      }));
      const cleanArchive = Array.from({ length: 30 }, (_, i) => ({
        date: `2026-09-${String(i + 1).padStart(2, '0')}`,
        state: 'complete' as const,
        reason: 'OK',
      }));
      const cleanDayStatuses = Object.fromEntries(
        await Promise.all(
          Array.from({ length: 30 }, async (_, i) => {
            const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
            const contentDigest = await cudyrDayClientContentDigest({
              date,
              rows: i === 0 ? cleanRows : [],
              coverage: baseDataset.coverage[i] || cleanCoverage[i],
              archive: cleanArchive[i],
              exclusions: [],
              issues: [],
            });
            return [
              date,
              {
                date,
                revision: 1,
                fingerprint: 'a'.repeat(64),
                contentDigest,
                state: 'conforme' as const,
                archiveState: 'complete' as const,
                censusAccepted: true,
                approvable: true,
                needsEloisa: false,
                eligible: i === 0 ? 1 : 0,
                categorized: 0,
                review: 0,
                excluded: 0,
              },
            ];
          })
        )
      );
      const cleanV3 = {
        ...baseDataset,
        policyVersion: 3 as const,
        monthRevision: 5,
        dayStatuses: cleanDayStatuses,
        archivedCoverage: cleanArchive,
        rows: cleanRows,
      };

      // Clean snapshot approves cleanly.
      const cleanDays = await prepareCudyrCensusApproval(cleanV3);
      expect(cleanDays).toHaveLength(30);

      // Overlaid snapshot MUST block approval and NEVER contaminate clean cache on put().
      store.put(cleanV3);
      const overlaid = applyLocalPendingCudyrOverlay(cleanV3, [
        { clinicalEpisodeId: 'ep-off-1', dates: ['2026-09-01'] },
      ]);
      await expect(prepareCudyrCensusApproval(overlaid)).rejects.toThrow();
      store.put(overlaid);
      expect(store.get('2026-09-01', '2026-09-30')?.rows[0]?.cudyrStatus).not.toBe(
        'guardado_pendiente'
      );

      // Truncated prefix merge MUST report missing dates so loader refetches authoritatively.
      const truncatedPrev = {
        ...cleanV3,
        to: '2026-09-10',
        coverage: cleanV3.coverage.slice(0, 10),
        rows: cleanV3.rows,
      };
      const unchangedReply = {
        policyVersion: 3 as const,
        state: 'unchanged' as const,
        month: '2026-09',
        revision: 5,
        generatedAt: '2026-10-05T18:00:00Z',
        days: cleanV3.dayStatuses,
        changedDays: [],
        removedDates: [],
        monthIssues: [],
        readIncomplete: false,
      };
      const mergedPartial = mergeCudyrMonthProjection('2026-09', unchangedReply, truncatedPrev);
      expect(missingDatesInProjection(unchangedReply, mergedPartial)).toHaveLength(20);
    } finally {
      clearSyntheticSession();
    }
  });

  it('reports remainingDays for non-Eloísa blockers when 0 Eloísa calls are needed and preserves full-month daysAvailable (P2-4, P2-5)', async () => {
    admitSyntheticSession('owner-rec', '1');
    try {
      const makeDayStatus = (day: number, conflict = false) => {
        const date = `2026-09-${String(day).padStart(2, '0')}`;
        return [
          date,
          {
            date,
            revision: 1,
            fingerprint: 'a'.repeat(64),
            state: conflict ? ('pending' as const) : ('conforme' as const),
            ...(conflict ? { reason: 'identity_conflict' as const } : {}),
            archiveState: conflict ? ('pending' as const) : ('complete' as const),
            censusAccepted: true,
            approvable: !conflict,
            needsEloisa: false,
            eligible: 1,
            categorized: conflict ? 0 : 1,
            review: conflict ? 1 : 0,
            excluded: 0,
          },
        ];
      };
      const dataset = {
        ...(
          await projectCudyrPeriod({
            input: confirmedReportInput({
              from: '2026-09-01',
              to: '2026-09-30',
              coverage: Array.from({ length: 30 }, (_, i) => ({
                date: `2026-09-${String(i + 1).padStart(2, '0')}`,
                state: 'disponible' as const,
                lastSyncedAt: '',
                runId: '',
              })),
            }),
            supplements: [],
            reviews: [],
            censusSources: [],
          })
        ).dataset,
        policyVersion: 3 as const,
        dayStatuses: Object.fromEntries(
          Array.from({ length: 30 }, (_, i) => makeDayStatus(i + 1, i + 1 === 15))
        ),
      };

      const fetchReport = vi.fn();
      const outcome = await recoverCudyrMonthlyReports(
        '2026-09',
        new AbortController().signal,
        vi.fn(),
        {
          fetchReport,
          readFile: vi.fn(),
          save: vi.fn(),
          load: vi.fn(),
          readCensus: vi.fn().mockResolvedValue(dataset),
        },
        new Date('2026-10-05T18:00:00Z')
      );
      expect(fetchReport).not.toHaveBeenCalled();
      expect(outcome.pendingDays).toBe(0);
      expect(outcome.remainingDays).toEqual(['2026-09-15']);

      // P2-C & P2-5: Post-recovery branch with 28 conforme + 1 needsEloisa + 1 documentary-pending:
      // verifies full-month daysAvailable === 30 (not 2/30!) AND remainingDays still includes day 30!
      const withEloisaAndDocPending = {
        ...dataset,
        dayStatuses: {
          ...dataset.dayStatuses,
          '2026-09-15': {
            ...dataset.dayStatuses['2026-09-15']!,
            reason: 'missing_eloisa' as const,
            needsEloisa: true,
          },
          '2026-09-30': {
            ...dataset.dayStatuses['2026-09-30']!,
            state: 'pending' as const,
            reason: 'census_missing' as const,
            archiveState: 'complete' as const,
            censusAccepted: false,
            approvable: true,
            needsEloisa: false,
          },
        },
      };
      const afterEloisa = {
        ...withEloisaAndDocPending,
        dayStatuses: {
          ...withEloisaAndDocPending.dayStatuses,
          '2026-09-15': {
            ...withEloisaAndDocPending.dayStatuses['2026-09-15']!,
            state: 'conforme' as const,
            reason: undefined,
            archiveState: 'complete' as const,
            needsEloisa: false,
          },
        },
      };
      const readCensus = vi
        .fn()
        .mockResolvedValueOnce(withEloisaAndDocPending)
        .mockResolvedValueOnce(afterEloisa);
      const octSup = makeSupplement(
        [
          {
            sourceRow: 10,
            patientName: 'Paciente',
            document: '11111111-1',
            category: 'C2',
            sourceDay: 16,
          },
        ],
        'sup-sep-1',
        '2026-10-05T18:00:00Z'
      );
      octSup.month = '2026-09';
      octSup.report.month = '2026-09';
      const postRecovery = await recoverCudyrMonthlyReports(
        '2026-09',
        new AbortController().signal,
        vi.fn(),
        {
          fetchReport: vi.fn().mockResolvedValue({
            base64: 'c3ludGhldGlj',
            fileName: 'cudyr_2026_09.xls',
            capturedAt: '2026-10-05T18:00:00Z',
          }),
          readFile: vi.fn().mockResolvedValue(octSup.report),
          save: vi.fn().mockResolvedValue({ persisted: true, id: octSup.id }),
          load: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([octSup]),
          readCensus,
        },
        new Date('2026-10-05T18:00:00Z')
      );
      expect(readCensus).toHaveBeenCalledTimes(2);
      expect(postRecovery.verificationResult?.daysAvailable).toBe(30);
      expect(postRecovery.verificationResult?.expectedDays).toBe(30);
      expect(postRecovery.verificationResult?.censusIncomplete).toBe(false);
      // Day 30 (complete archive, census pending acceptance) MUST remain in remainingDays!
      expect(postRecovery.remainingDays).toEqual(['2026-09-30']);
    } finally {
      clearSyntheticSession();
    }
  });

  it('enforces monotonic monthRevision in shared cache, preserves fullEvidenceLoaded, and blocks unmatched local pending items (P1-F, P1-G)', async () => {
    admitSyntheticSession('owner-mono', '1');
    try {
      const owner = {};
      const store = cudyrReportCache(owner, 'owner-mono:1', false);
      const base = (
        await projectCudyrPeriod({
          input: confirmedReportInput({
            from: '2026-09-01',
            to: '2026-09-30',
            generatedAt: '2026-10-05T18:00:00Z',
            coverage: Array.from({ length: 30 }, (_, i) => ({
              date: `2026-09-${String(i + 1).padStart(2, '0')}`,
              state: 'disponible' as const,
              lastSyncedAt: '',
              runId: '',
            })),
          }),
          supplements: [],
          reviews: [],
          censusSources: [],
        })
      ).dataset;

      // Newer rev 4 (non-official) arrives first, then out-of-order older rev 2 (official) arrives second!
      store.put({
        ...base,
        policyVersion: 3,
        monthRevision: 4,
        fullEvidenceLoaded: true,
        officialSnapshot: undefined,
      });
      store.put({
        ...base,
        policyVersion: 3,
        monthRevision: 2,
        officialSnapshot: { version: 'old-official', savedAt: '2026-10-05T17:00:00Z' },
      });
      const cached = store.get('2026-09-01', '2026-09-30')!;
      expect(cached.monthRevision).toBe(4);
      expect(cached.officialSnapshot).toBeUndefined();
      expect(cached.fullEvidenceLoaded).toBe(true);

      // Same rev 4 control write MUST NOT wipe hydrated fullEvidenceLoaded!
      store.put({
        ...base,
        policyVersion: 3,
        monthRevision: 4,
        fullEvidenceLoaded: false,
      });
      expect(store.get('2026-09-01', '2026-09-30')?.fullEvidenceLoaded).toBe(true);

      // P1-G: Unmatched local pending item (episode not yet in rows) MUST still block approval!
      const withUnmatched = applyLocalPendingCudyrOverlay(
        {
          ...base,
          policyVersion: 3,
          monthRevision: 4,
          dayStatuses: Object.fromEntries(
            Array.from({ length: 30 }, (_, i) => {
              const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
              return [
                date,
                {
                  date,
                  revision: 1,
                  fingerprint: 'a'.repeat(64),
                  state: 'conforme' as const,
                  archiveState: 'complete' as const,
                  censusAccepted: true,
                  approvable: true,
                  needsEloisa: false,
                  eligible: 0,
                  categorized: 0,
                  review: 0,
                  excluded: 0,
                },
              ];
            })
          ),
        },
        [{ clinicalEpisodeId: 'ep-not-in-rows-yet', dates: ['2026-09-10'] }]
      );
      expect(withUnmatched.localPendingApplied).toBe(true);
      expect(withUnmatched.dayStatuses?.['2026-09-10']?.approvable).toBe(false);
      await expect(prepareCudyrCensusApproval(withUnmatched)).rejects.toThrow();
    } finally {
      clearSyntheticSession();
    }
  });

  it('prevents month-boundary double categorization when Oct 01 has an evening 20:15 observation (R3-02)', async () => {
    const episodeId = 'ep-boundary-evening';
    const sep30Record = reportRecord('2026-09-30', {
      R1: reportPatient({
        bedId: 'R1',
        patientName: 'Paciente Frontera Mes',
        rut: '12.345.678-5',
        clinicalEpisodeId: episodeId,
        admissionDate: '2026-09-28',
        admissionTime: '08:00',
      }),
    });
    const oct01Record = reportRecord('2026-10-01', {
      R1: reportPatient({
        bedId: 'R1',
        patientName: 'Paciente Frontera Mes',
        rut: '12.345.678-5',
        clinicalEpisodeId: episodeId,
        admissionDate: '2026-09-28',
        admissionTime: '08:00',
      }),
    });
    const oct01EveningObs = {
      schemaVersion: 1 as const,
      id: 'obs-oct01-eve',
      eventKey: 'evt-oct01-eve',
      censusDate: '2026-10-01',
      attributionRule: 'hhr-night-v1' as const,
      firstCapturedAt: '2026-10-02T18:00:00Z',
      firstCapturedBy: 'nurse@example.com',
      lastVerifiedAt: '2026-10-02T18:00:00Z',
      firstCaptureRunId: 'run-1',
      lastVerifiedRunId: 'run-1',
      captureCensusDate: '2026-10-01',
      captureContexts: [
        {
          clinicalEpisodeId: episodeId,
          section: 'census' as const,
          bedId: 'R1',
          patientName: 'Paciente Frontera Mes',
          rut: '12.345.678-5',
        },
      ],
      evaluation: {
        clinicalEpisodeId: episodeId,
        sourceEvaluationId: 'src-oct01-eve',
        source: 'gestion_camas' as const,
        recordedAt: '2026-10-01T20:15:00-05:00',
        category: 'C2',
        author: 'Enf Turno',
        isDeleted: false,
      },
    };
    const octSupplement = makeSupplement(
      [
        {
          sourceRow: 10,
          patientName: 'Paciente Frontera Mes',
          document: '12345678-5',
          category: 'C2',
          sourceDay: 1,
        },
      ],
      'sup-oct-r302',
      '2026-10-05T18:00:00Z'
    );

    // Reference: continuous engine over 2026-09-30..2026-10-01 -> Sep 30 = 0, Oct 01 = 1, Total = 1!
    const continuous = await projectCudyrPeriod({
      input: confirmedReportInput({
        from: '2026-09-30',
        to: '2026-10-01',
        generatedAt: '2026-10-05T19:00:00Z',
        records: [sep30Record, oct01Record],
        observations: [oct01EveningObs],
        coverage: [
          { date: '2026-09-30', state: 'disponible', lastSyncedAt: '', runId: '' },
          { date: '2026-10-01', state: 'disponible', lastSyncedAt: '', runId: '' },
        ],
      }),
      supplements: [octSupplement],
      reviews: [],
      censusSources: [],
    });
    const contSep = continuous.dataset.rows.filter(r => r.date === '2026-09-30' && r.evaluation);
    const contOct = continuous.dataset.rows.filter(r => r.date === '2026-10-01' && r.evaluation);
    expect(continuous.dataset.rows).toHaveLength(2);
    expect(contSep).toHaveLength(0);
    expect(contOct).toHaveLength(1);

    // Persisted v3 separate months: September receives `nextDayObservations: [oct01EveningObs]`!
    const sepOnly = await projectCudyrPeriod({
      input: confirmedReportInput({
        from: '2026-09-30',
        to: '2026-09-30',
        generatedAt: '2026-10-05T19:00:00Z',
        records: [sep30Record],
        observations: [],
        coverage: [{ date: '2026-09-30', state: 'disponible', lastSyncedAt: '', runId: '' }],
      }),
      supplements: [octSupplement],
      reviews: [],
      censusSources: [],
      nextDayObservations: [oct01EveningObs],
    });
    const octOnly = await projectCudyrPeriod({
      input: confirmedReportInput({
        from: '2026-10-01',
        to: '2026-10-01',
        generatedAt: '2026-10-05T19:00:00Z',
        records: [oct01Record],
        observations: [oct01EveningObs],
        coverage: [{ date: '2026-10-01', state: 'disponible', lastSyncedAt: '', runId: '' }],
      }),
      supplements: [octSupplement],
      reviews: [],
      censusSources: [],
    });
    expect(sepOnly.dataset.rows).toHaveLength(1);
    expect(sepOnly.dataset.rows.filter(r => r.evaluation)).toHaveLength(0);
    expect(octOnly.dataset.rows).toHaveLength(1);
    expect(octOnly.dataset.rows.filter(r => r.evaluation)).toHaveLength(1);
  });

  it('scopes localized census issues by date in applyCudyrCensusEvidence so D30 issues never invalidate D01 (extra P1-H)', async () => {
    const base = (
      await projectCudyrPeriod({
        input: confirmedReportInput({
          from: '2026-09-01',
          to: '2026-09-30',
          generatedAt: '2026-10-05T19:00:00Z',
          records: [
            reportRecord('2026-09-01', {
              R1: reportPatient({
                bedId: 'R1',
                patientName: 'Paciente Uno',
                rut: '11.111.111-1',
                clinicalEpisodeId: 'ep-d1',
                admissionDate: '2026-08-30',
                admissionTime: '08:00',
              }),
            }),
            reportRecord('2026-09-30', {
              R1: reportPatient({
                bedId: 'R1',
                patientName: 'Paciente Treinta',
                rut: '22.222.222-2',
                clinicalEpisodeId: 'ep-d30',
                admissionDate: '2026-09-28',
                admissionTime: '08:00',
              }),
            }),
          ],
          coverage: [
            { date: '2026-09-01', state: 'disponible', lastSyncedAt: '', runId: '' },
            { date: '2026-09-30', state: 'disponible', lastSyncedAt: '', runId: '' },
          ],
          issues: ['2026-09-30: respaldo documental faltante para revisión del día.'],
        }),
        supplements: [],
        reviews: [],
        censusSources: [],
      })
    ).dataset;

    const withCensus = applyCudyrCensusEvidence(base, [
      {
        id: 'cs-d1',
        date: '2026-09-01',
        observedAt: '2026-09-02T18:00:00Z',
        importedAt: '2026-09-02T18:00:00Z',
        source: {
          date: '2026-09-01',
          patients: [
            { name: 'Paciente Uno', discharged: false, transferred: false, deceased: false },
          ],
        },
      },
      {
        id: 'cs-d30',
        date: '2026-09-30',
        observedAt: '2026-10-01T18:00:00Z',
        importedAt: '2026-10-01T18:00:00Z',
        source: {
          date: '2026-09-30',
          patients: [
            { name: 'Paciente Treinta', discharged: false, transferred: false, deceased: false },
          ],
        },
      },
    ]);

    expect(withCensus.coverage.find(d => d.date === '2026-09-01')?.censusVerification?.state).toBe(
      'verified'
    );
    expect(withCensus.coverage.find(d => d.date === '2026-09-30')?.censusVerification?.state).toBe(
      'mismatch'
    );
  });

  it('does not let an unrelated annulled eventKey suppress a live Oct 01 20:15 evening observation (R4-02 Half A)', async () => {
    const episodeId = 'ep-r402-multi-event';
    const sep30Record = reportRecord('2026-09-30', {
      R1: reportPatient({
        bedId: 'R1',
        patientName: 'Paciente Evento Dual',
        rut: '12.345.678-5',
        clinicalEpisodeId: episodeId,
        admissionDate: '2026-09-28',
        admissionTime: '08:00',
      }),
    });
    const oct01Record = reportRecord('2026-10-01', {
      R1: reportPatient({
        bedId: 'R1',
        patientName: 'Paciente Evento Dual',
        rut: '12.345.678-5',
        clinicalEpisodeId: episodeId,
        admissionDate: '2026-09-28',
        admissionTime: '08:00',
      }),
    });
    const liveOct01Eve = {
      schemaVersion: 1 as const,
      id: 'obs-live-oct01-eve',
      eventKey: 'evt-live-oct01',
      censusDate: '2026-10-01',
      attributionRule: 'hhr-night-v1' as const,
      firstCapturedAt: '2026-10-02T18:00:00Z',
      firstCapturedBy: 'nurse@example.com',
      lastVerifiedAt: '2026-10-02T18:00:00Z',
      firstCaptureRunId: 'run-1',
      lastVerifiedRunId: 'run-1',
      captureCensusDate: '2026-10-01',
      captureContexts: [
        {
          clinicalEpisodeId: episodeId,
          section: 'census' as const,
          bedId: 'R1',
          patientName: 'Paciente Evento Dual',
          rut: '12.345.678-5',
        },
      ],
      evaluation: {
        clinicalEpisodeId: episodeId,
        sourceEvaluationId: 'src-live-oct01',
        source: 'gestion_camas' as const,
        recordedAt: '2026-10-01T20:15:00-05:00',
        category: 'C2',
        author: 'Enf Turno',
        isDeleted: false,
      },
    };
    const unrelatedAnnulledOct02Morning = {
      ...liveOct01Eve,
      id: 'obs-del-oct02-morn',
      eventKey: 'evt-del-other',
      evaluation: {
        ...liveOct01Eve.evaluation,
        sourceEvaluationId: 'src-del-other',
        recordedAt: '2026-10-02T08:40:00-05:00',
        isDeleted: true,
      },
    };
    const octSupplement = makeSupplement(
      [
        {
          sourceRow: 10,
          patientName: 'Paciente Evento Dual',
          document: '12345678-5',
          category: 'C2',
          sourceDay: 1,
        },
      ],
      'sup-oct-r402',
      '2026-10-05T18:00:00Z'
    );

    const sepOnly = await projectCudyrPeriod({
      input: confirmedReportInput({
        from: '2026-09-30',
        to: '2026-09-30',
        generatedAt: '2026-10-05T19:00:00Z',
        records: [sep30Record],
        observations: [],
        coverage: [{ date: '2026-09-30', state: 'disponible', lastSyncedAt: '', runId: '' }],
      }),
      supplements: [octSupplement],
      reviews: [],
      censusSources: [],
      nextDayObservations: [liveOct01Eve, unrelatedAnnulledOct02Morning],
    });
    const octOnly = await projectCudyrPeriod({
      input: confirmedReportInput({
        from: '2026-10-01',
        to: '2026-10-01',
        generatedAt: '2026-10-05T19:00:00Z',
        records: [oct01Record],
        observations: [liveOct01Eve, unrelatedAnnulledOct02Morning],
        coverage: [{ date: '2026-10-01', state: 'disponible', lastSyncedAt: '', runId: '' }],
      }),
      supplements: [octSupplement],
      reviews: [],
      censusSources: [],
    });
    expect(sepOnly.dataset.rows.filter(r => r.evaluation)).toHaveLength(0);
    expect(octOnly.dataset.rows.filter(r => r.evaluation)).toHaveLength(1);
  });

  it('preserves unmatched local pending alert inside dayIssues when slicing 30 days to 29 days (R4-13)', async () => {
    const base = (
      await projectCudyrPeriod({
        input: confirmedReportInput({
          from: '2026-09-01',
          to: '2026-09-30',
          generatedAt: '2026-10-05T19:00:00Z',
          records: [],
          coverage: Array.from({ length: 30 }, (_, i) => ({
            date: `2026-09-${String(i + 1).padStart(2, '0')}`,
            state: 'disponible' as const,
            lastSyncedAt: '',
            runId: '',
          })),
        }),
        supplements: [],
        reviews: [],
        censusSources: [],
      })
    ).dataset;

    const overlaid = applyLocalPendingCudyrOverlay(
      { ...base, policyVersion: 3, monthRevision: 2, dayIssues: {}, monthIssues: [] },
      [{ clinicalEpisodeId: 'ep-unmatched-d15', dates: ['2026-09-15'] }]
    );
    const sliced29 = sliceCudyrReportDataset(overlaid, '2026-09-01', '2026-09-29');
    expect(sliced29.issues.some(i => i.includes('Guardado pendiente'))).toBe(true);
    expect(cudyrReportIsVerified(sliced29, false, '')).toBe(false);
    // Slicing strictly before the pending date (01..14) excludes the unrelated day-15 alert cleanly.
    const sliced14 = sliceCudyrReportDataset(overlaid, '2026-09-01', '2026-09-14');
    expect(sliced14.issues).toEqual([]);
  });
});
