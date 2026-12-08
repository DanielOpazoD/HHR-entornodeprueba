import { reviewRequest } from '../../fixtures/cudyrReviewFixture';
import {
  reportCapture,
  reportInput,
  reportObservation,
  reportPatient,
  reportPlacement,
  reportRecord,
} from './reportFixtures';
import {
  cudyrReviewSourceSets,
  resolveCudyrReviewSources,
} from '@/features/cudyr/reconciliation/cudyrReviewResume';
import { cudyrControlStatus } from '@/features/cudyr/report/cudyrDailyControl';
import type { SavedCudyrReview } from '@/features/cudyr/types/cudyrReview';
import { cudyrReportCache } from '@/services/cudyr/cudyrReportCache';
import { buildCudyrReport, cudyrReportTotals } from '@/services/cudyr/cudyrReportModel';
import type { ArchivedCudyrSupplement } from '@/services/cudyr/cudyrSupplementService';
import { beforeEach, describe, expect, it } from 'vitest';

describe('cudyrReportCache', () => {
  beforeEach(() => sessionStorage.clear());
  describe('session owned local CUDYR cache', () => {
    it('restores a Firebase read after a document reload only for the same session owner/generation', () => {
      const report = buildCudyrReport(reportInput());
      cudyrReportCache({}, 'a:1', true).put(report);
      expect(cudyrReportCache({}, 'a:1', true).get(report.from, report.to)?.rows).toHaveLength(
        report.rows.length
      );
      expect(cudyrReportCache({}, 'b:1', true).get(report.from, report.to)).toBeUndefined();
      expect(cudyrReportCache({}, 'a:2', true).get(report.from, report.to)).toBeUndefined();
    });
    it('ignores malformed storage and clears a persisted snapshot on explicit invalidation', () => {
      sessionStorage.setItem('hhr_cudyr_report_cache_v1', '{bad');
      expect(cudyrReportCache({}, 'a:1', true).get('2026-10-01', '2026-10-04')).toBeUndefined();
      const cache = cudyrReportCache({}, 'a:1', true);
      cache.put(buildCudyrReport(reportInput()));
      cache.clear();
      expect(cudyrReportCache({}, 'a:1', true).get('2026-10-01', '2026-10-04')).toBeUndefined();
    });
  });
  it('does not reuse out-of-range read issues for an earlier day', () => {
    const report = buildCudyrReport(reportInput());
    report.issues = ['2026-10-04: lectura incompleta'];
    sessionStorage.setItem(
      'hhr_cudyr_report_cache_v11',
      JSON.stringify({ scope: 'earlier-range', reports: [report] })
    );
    const cache = cudyrReportCache({}, 'earlier-range', true);
    expect(cache.get(report.from, '2026-10-02')).toBeUndefined();
    expect(cache.get(report.from, report.to)?.issues).toEqual(report.issues);
  });

  it('restores a full reconstructed month larger than the old cache ceiling after reload', () => {
    const report = buildCudyrReport(reportInput());
    report.rows = Array.from({ length: 350 }, (_, i) => ({
      ...report.rows[0],
      key: `synthetic-${i}`,
      diagnosis: 'Descripción sintética '.repeat(100),
    }));
    const size = JSON.stringify(report).length;
    expect(size).toBeGreaterThan(1_000_000);
    expect(size).toBeLessThan(2_000_000);
    cudyrReportCache({}, 'month:1', true).put(report);
    expect(cudyrReportCache({}, 'month:1', true).get(report.from, report.to)?.rows).toHaveLength(
      350
    );
  });

  it('retains a complete official projection with its packed canonical copy above two million characters', () => {
    const report = buildCudyrReport(reportInput());
    report.rows = Array.from({ length: 510 }, (_, i) => ({
      ...report.rows[0],
      key: `large-${i}`,
      diagnosis: 'D'.repeat(1100),
    }));
    report.officialSnapshot = {
      version: 'verified-version',
      savedAt: '2026-10-10T12:00:00.000Z',
      packed: 'A'.repeat(230000),
    };
    expect(JSON.stringify(report).length).toBeGreaterThan(2_000_000);
    expect(JSON.stringify(report).length).toBeLessThan(2_300_000);
    cudyrReportCache({}, 'large-official:1', true).put(report);
    const restored = cudyrReportCache({}, 'large-official:1', true).get(report.from, report.to);
    expect(restored?.rows).toHaveLength(510);
    expect(restored?.officialSnapshot?.packed).toBe(report.officialSnapshot.packed);
    const cache = cudyrReportCache({}, 'large-official:1', true);
    const prefix = cache.get(report.from, '2026-10-02')!;
    cache.put(prefix);
    const reopened = cudyrReportCache({}, 'large-official:1', true);
    expect(reopened.get(report.from, report.to)?.officialSnapshot?.version).toBe(
      'verified-version'
    );
    expect(JSON.parse(sessionStorage.getItem('hhr_cudyr_report_cache_v11')!).reports).toHaveLength(
      1
    );
  });

  it('preserves the authoritative generation timestamp and pending state on cache reads', () => {
    const report = buildCudyrReport(reportInput());
    report.generatedAt = '2026-10-02T10:00:00Z';
    report.rows[0].applicationPending = true;
    const cache = cudyrReportCache({}, 'as-of:1', false);
    cache.put(report);
    expect(cache.get(report.from, report.to)?.generatedAt).toBe(report.generatedAt);
    expect(cache.get(report.from, report.to)?.rows[0].applicationPending).toBe(true);
  });

  it('retains the actual read start when a refreshed official prefix keeps its full projection', () => {
    const report = buildCudyrReport(reportInput());
    report.officialSnapshot = { version: 'read-start', savedAt: report.generatedAt };
    const cache = cudyrReportCache({}, 'start-stamp:1', true);
    cache.put({ ...report, readStartedAt: '2026-10-10T19:00:00Z' });
    const prefix = cache.get(report.from, '2026-10-02')!;
    cache.put({
      ...prefix,
      readStartedAt: '2026-10-10T20:01:00Z',
      indicatorSyncAt: '2026-10-10T20:00:00Z',
    });
    expect(cache.get(report.from, report.to)?.readStartedAt).toBe('2026-10-10T20:01:00Z');
    expect(cache.get(report.from, report.to)?.indicatorSyncAt).toBe('2026-10-10T20:00:00Z');
  });

  it('reuses complete Firebase reads with clinical review warnings without treating them as network failures', () => {
    const report = { ...buildCudyrReport(reportInput()), readIncomplete: false };
    report.issues = ['Contexto clínico pendiente de conciliación'];
    const cache = cudyrReportCache({}, 'clinical-warning:1', true);
    cache.put(report);
    const restored = cudyrReportCache({}, 'clinical-warning:1', true);
    expect(restored.get(report.from, report.to)?.issues).toEqual(report.issues);
    expect(restored.get(report.from, '2026-10-02')).toBeDefined();
    cache.put({ ...report, readIncomplete: true, rows: [] });
    expect(cache.get(report.from, report.to)?.rows).toEqual(report.rows);
  });

  it('uses the newest confirmed overlapping range after pending-only recovery', () => {
    const report = buildCudyrReport(reportInput());
    const cache = cudyrReportCache({}, 'recovery:1', false);
    cache.put({ ...report, to: '2026-10-17', loadedAt: '2026-10-18T10:00:00Z' });
    cache.put({ ...report, to: '2026-10-16', loadedAt: '2026-10-18T11:00:00Z' });
    expect(cache.get(report.from, '2026-10-12')?.loadedAt).toBe('2026-10-18T11:00:00Z');
    expect(cache.get(report.from, '2026-10-17')?.loadedAt).toBe('2026-10-18T10:00:00Z');
  });
});

describe('cudyrReportCapture', () => {
  describe('CUDYR source result and capture coverage', () => {
    it('distinguishes empty observation, unavailable source, incomplete capture and local pending', () => {
      const record = reportRecord();
      record.beds.R1.cudyr = undefined;
      const capture = reportCapture();
      expect(buildCudyrReport(reportInput({ records: [record] })).rows[0].cudyrStatus).toBe(
        'sin_captura'
      );
      for (const [change, expected] of [
        [{ status: 'observed' }, 'sin_registro_observado'],
        [{ status: 'not_observed' }, 'sin_captura'],
        [{ status: 'unavailable' }, 'fuente_no_disponible'],
        [{ totalParts: 2 }, 'captura_incompleta'],
      ] as const) {
        const result = buildCudyrReport(
          reportInput({
            records: [record],
            captures: [{ ...capture, capture: { ...capture.capture, ...change } }],
          })
        );
        expect(result.rows[0].cudyrStatus).toBe(expected);
      }
      const pending = buildCudyrReport(
        reportInput({
          observations: [reportObservation()],
          pending: [{ clinicalEpisodeId: 'synthetic-episode', dates: ['2026-10-02'] }],
        })
      );
      expect(pending.rows[0].cudyrStatus).toBe('guardado_pendiente');
      expect(cudyrReportTotals(pending.rows).categorized).toBe(0);
    });

    it('shows verification pending for an unobserved discharged episode, not a missing application', () => {
      const record = reportRecord();
      record.beds.R1.cudyr = undefined;
      const receipt = reportCapture();
      receipt.observationIds = [];
      receipt.capture = { ...receipt.capture, status: 'not_observed', totalEvaluations: 0 };
      const row = buildCudyrReport(reportInput({ records: [record], captures: [receipt] })).rows[0];

      expect(row.evaluation).toBeNull();
      expect(cudyrControlStatus(row)).toBe('Verificación pendiente');
      expect(row.warnings.join(' ')).toContain('no fue observado');
    });

    it('does not promote a legacy manual score when the episode could not be observed', () => {
      const receipt = reportCapture();
      receipt.capture = { ...receipt.capture, status: 'not_observed' };
      const data = buildCudyrReport(reportInput({ captures: [receipt] }));
      expect(data.rows[0].cudyrStatus).toBe('sin_captura');
      expect(cudyrReportTotals(data.rows).categorized).toBe(0);
    });

    it('keeps equally timed observed and unobserved captures inconclusive in either receipt order', () => {
      const record = reportRecord();
      record.beds.R1.cudyr = undefined;
      const observed = reportCapture();
      const missing = reportCapture({
        id: 'missing-receipt',
        capture: { ...observed.capture, id: 'missing-capture', status: 'not_observed' },
      });
      for (const captures of [
        [observed, missing],
        [missing, observed],
      ]) {
        const row = buildCudyrReport(reportInput({ records: [record], captures })).rows[0];
        expect(cudyrControlStatus(row)).toBe('Verificación pendiente');
      }
    });
    it('retains confirmed results when a later capture fails without changing clinical evidence', () => {
      for (const patch of [
        { totalParts: 2 },
        { status: 'unavailable' as const },
        { status: 'legacy_extension' as const },
        { status: 'not_observed' as const },
      ]) {
        const capture = reportCapture();
        const data = buildCudyrReport(
          reportInput({
            observations: [reportObservation()],
            captures: [{ ...capture, capture: { ...capture.capture, ...patch } }],
          })
        );
        const row = data.rows[0];
        expect(row.evaluation?.category).toBe('C2');
        expect(row.cudyrStatus).toBe('registrado');
        expect(row.warnings).toContain(
          'Resultado de Eloísa disponible; la última consulta no pudo completarse.'
        );
        expect(cudyrReportTotals([row]).categorized).toBe(1);
        expect(cudyrReportTotals([row]).withoutConfirmedResult).toBe(0);
      }
    });
    it('does not promote legacy local scores when the source capture is inconclusive', () => {
      const capture = reportCapture();
      const data = buildCudyrReport(
        reportInput({
          captures: [
            { ...capture, observationIds: [], capture: { ...capture.capture, totalParts: 2 } },
          ],
        })
      );
      expect(data.rows[0].evaluation?.source).toBe('HHR · puntuación manual');
      expect(data.rows[0].cudyrStatus).toBe('captura_incompleta');
      expect(cudyrReportTotals(data.rows).categorized).toBe(0);
    });
    it('counts a persisted Eloísa result from a partial capture without inventing missing results', () => {
      const capture = reportCapture();
      const observation = reportObservation({
        firstCapturedAt: capture.receivedAt,
        lastVerifiedAt: capture.receivedAt,
      });
      observation.evaluation.author = undefined;
      observation.evaluation.authorId = undefined;
      const record = reportRecord();
      record.beds.R1.cudyr = undefined;
      const input = reportInput({
        records: [record],
        observations: [observation],
        captures: [
          { ...capture, capture: { ...capture.capture, totalParts: 2, metadataStatus: 'partial' } },
        ],
      });
      const data = buildCudyrReport(input);
      expect(data.rows[0].cudyrStatus).toBe('registrado');
      expect(cudyrReportTotals(data.rows).categorized).toBe(1);
      const withoutResult = buildCudyrReport({ ...input, observations: [] });
      expect(withoutResult.rows[0].cudyrStatus).toBe('captura_incompleta');
      expect(cudyrReportTotals(withoutResult.rows).categorized).toBe(0);
    });
    it('resolves all equally timed captures conservatively independent of receipt order', () => {
      const complete = reportCapture();
      for (const patch of [
        { totalParts: 2 },
        { status: 'unavailable' as const },
        { status: 'not_observed' as const },
      ]) {
        const other = {
          ...complete,
          id: 'other-receipt',
          capture: { ...complete.capture, id: 'other-capture', ...patch },
        };
        const rows = [
          [complete, other],
          [other, complete],
        ].map(
          captures =>
            buildCudyrReport(reportInput({ observations: [reportObservation()], captures })).rows[0]
        );
        expect(rows[0].cudyrStatus).toBe(rows[1].cudyrStatus);
        expect(rows[0].captureId).toBe('other-capture');
        expect(rows[1].captureId).toBe('other-capture');
        expect(cudyrReportTotals(rows).categorized).toBe(2);
      }
    });
  });
});

describe('cudyrReportTemporalEvidence', () => {
  describe('CUDYR independent temporal evidence', () => {
    it('preserves the known original evaluation instant across result and author conflicts', () => {
      const original = reportObservation();
      original.evaluation.recordedAt = '2026-10-02T22:00:00-05:00';
      const capture = reportCapture();
      capture.capture.sourcePlacements = [
        reportPlacement({ sourceEndAt: '2026-10-03T00:00:00-05:00' }),
        reportPlacement({
          sourceMappingId: 'crib',
          bedId: 'NEO1',
          modality: 'cuna',
          sourceStartAt: '2026-10-03T00:00:00-05:00',
        }),
      ];
      for (const other of [
        {
          ...original,
          id: 'another-event',
          eventKey: 'another-event',
          evaluation: {
            ...original.evaluation,
            sourceEvaluationId: 'another-event',
            author: 'Otra autora',
          },
        },
        {
          ...original,
          id: 'other-version',
          evaluation: { ...original.evaluation, category: 'B1' },
        },
      ]) {
        const row = buildCudyrReport(
          reportInput({ observations: [original, other], captures: [capture] })
        ).rows[0];
        expect(Date.parse(row.referenceAt)).toBe(Date.parse(original.evaluation.recordedAt));
        expect(row).toMatchObject({
          group: 'intermedia',
          modality: 'hospitalizacion',
          eligibility: 'por_revisar',
          cudyrStatus: 'por_revisar',
        });
        // Bed context belongs to the evaluation; the eight-hour stay belongs to the 01:00 cutoff.
        // This episode moved to a crib before that cutoff, so the earlier evaluation cannot prove a hospital stay.
        expect(cudyrReportTotals([row])).toMatchObject({ eligible: 0, categorized: 0, review: 1 });
      }
    });
    it('does not choose between contradictory admission times around the eight-hour cutoff', () => {
      for (const times of [
        ['16:00', '20:00'],
        ['20:00', '16:00'],
      ]) {
        const record = reportRecord();
        record.beds.R1.admissionDate = record.date;
        record.beds.R1.admissionTime = times[0];
        record.discharges = [
          {
            id: 'later-departure',
            clinicalEpisodeId: 'synthetic-episode',
            bedId: 'R1',
            bedName: 'R1',
            bedType: 'irrelevant',
            patientName: 'Paciente Sintético',
            rut: 'synthetic-rut',
            diagnosis: 'Sintético',
            time: '10:00',
            movementDate: '2026-10-04',
            status: 'Vivo',
            originalData: reportPatient({ admissionDate: record.date, admissionTime: times[1] }),
          },
        ];
        const row = buildCudyrReport(reportInput({ records: [record] })).rows[0];
        expect(row.eligibility).toBe('por_revisar');
        expect(cudyrReportTotals([row])).toMatchObject({ eligible: 0, review: 1 });
      }
    });
  });
});

describe('cudyrReviewResume', () => {
  const sources = [{ ...reviewRequest().evidence.sources[0], kind: 'categories' as const }];
  const archived = (id: string, hash: string) =>
    ({
      id,
      month: '2026-07',
      file: { name: 'Julio.xls', sha256: hash },
    }) as ArchivedCudyrSupplement;

  describe('resume original source versions', () => {
    it('selects the original archived hash instead of the latest or same filename', () => {
      const result = resolveCudyrReviewSources(
        sources,
        [archived('new', 'b'.repeat(64)), archived('original', sources[0].sha256)],
        [],
        '2026-07'
      );
      expect(result).toEqual({ archiveId: 'original', files: [], missing: [] });
    });
    it('lists missing originals and never uses a different month', () => {
      expect(
        resolveCudyrReviewSources(sources, [archived('original', sources[0].sha256)], [], '2026-08')
          .missing
      ).toEqual(sources);
      expect(
        resolveCudyrReviewSources(sources, [archived('wrong', 'b'.repeat(64))], [], '2026-07')
          .missing
      ).toEqual(sources);
    });
    it('reuses only local files with the exact kind and hash', () => {
      const discharge = { kind: 'discharges' as const, name: 'Altas.xls', sha256: 'c'.repeat(64) };
      const file = {
        ...discharge,
        report: { from: '2026-07-01', to: '2026-07-31', generatedLabel: '', rows: [] },
      };
      expect(resolveCudyrReviewSources([...sources, discharge], [], [file], '2026-07')).toEqual({
        archiveId: '',
        files: [file],
        missing: sources,
      });
    });
    it('offers distinct original sets only for the exact reviewed period', () => {
      const request = reviewRequest();
      const record: SavedCudyrReview = {
        ...request,
        schemaVersion: 1,
        evidence: { ...request.evidence, sources },
        decision: { ...request.decision, action: 'pending' },
        id: 'synthetic',
        revision: 1,
        verification: 'user_review',
        updatedAt: '2026-10-07T20:00:00Z',
        reviewedBy: { uid: 'synthetic', name: 'Revisor', email: 'test@example.com', role: 'admin' },
      };
      const sets = cudyrReviewSourceSets(
        [record, record, { ...record, evidence: { ...record.evidence, to: '2026-07-20' } }],
        '2026-07-01',
        '2026-07-31'
      );
      expect(sets).toHaveLength(1);
      expect(sets[0].sources).toEqual(sources);
    });
  });
});
