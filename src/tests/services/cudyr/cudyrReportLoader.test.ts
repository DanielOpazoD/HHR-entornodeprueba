import { describe, expect, it, vi } from 'vitest';
import {
  loadCudyrReport,
  cudyrReportDates,
  type cudyrReportLoaderPorts,
} from '@/services/cudyr/cudyrReportLoader';
import { reportRecord, reportCapture, reportObservation, reportPlacement } from './reportFixtures';
import { cudyrPlacementsFromPatientFlow } from '@/features/rayen-import/mapping/cudyrPatientFlowPlacements';

const ports = () => ({
  readRecord: vi.fn(async (date: string) => ({
    status: 'resolved' as const,
    record: reportRecord(date),
  })),
  readHistory: vi.fn(async () => ({ observations: [], nextCursor: null })),
  readCaptures: vi.fn(async () => ({ captures: [], nextCursor: null })),
  readEpisodeCaptures: vi.fn(async () => ({ captures: [], nextCursor: null })),
  readDischarges: vi.fn(async () => ({ corrections: [] })),
  readAudit: vi.fn(async () => ({ entries: [], nextCursor: null })),
  readPending: vi.fn(async () => []),
});
vi.mock('@/services/storage/firestore', () => ({
  getRecordFromFirestoreDetailed: vi.fn(),
  getRecordsRangeFromFirestore: vi.fn(),
}));
vi.mock('@/services/cudyr/cudyrHistoryService', () => ({
  readCudyrHistory: vi.fn(),
  readCudyrCaptures: vi.fn(),
  readCudyrEpisodeCaptures: vi.fn(),
}));
vi.mock('@/services/cudyr/cudyrDischargeService', () => ({
  readCudyrDischarges: vi.fn(),
  readCudyrDischargeAudit: vi.fn(),
}));
vi.mock('@/services/storage/sync/cudyrPendingRead', () => ({ readPendingCudyrEpisodes: vi.fn() }));

describe('persisted-only report loader', () => {
  it('shares complete source reads with recovery, then verifies new saves with fresh sources', async () => {
    const { recoverCudyrMonthlyReports } =
      await import('@/features/cudyr/recovery/cudyrMonthlyRecovery');
    const readSupplements = vi.fn().mockResolvedValue([]);
    const readCensusSources = vi.fn().mockResolvedValue([]);
    const reads = {
      ...ports(),
      readRecord: vi.fn().mockResolvedValue({ status: 'missing', record: null }),
      readSupplements,
      readCensusSources,
    };
    const readCensus: typeof loadCudyrReport = (from, to, signal, _ports, share) =>
      loadCudyrReport(from, to, signal, reads, share);
    const now = new Date('2026-10-02T19:00:00Z');
    const result = await recoverCudyrMonthlyReports(
      '2026-10',
      new AbortController().signal,
      vi.fn(),
      {
        readCensus,
        load: readSupplements,
        fetchReport: vi
          .fn()
          .mockResolvedValue({ month: '2026-10', base64: 'AA==', capturedAt: now.toISOString() }),
        readFile: vi.fn().mockResolvedValue({ report: { month: '2026-10' } }),
        save: vi.fn().mockResolvedValue({ persisted: true, captureStored: true, id: 'receipt' }),
        census: {
          load: readCensusSources,
          readFile: vi
            .fn()
            .mockResolvedValueOnce({ date: '2026-10-01' })
            .mockResolvedValueOnce({ date: '2026-10-02' }),
          save: vi.fn().mockResolvedValue({ persisted: true }),
        },
      },
      now
    );
    expect(result.recovered).toBe(1);
    expect(readSupplements).toHaveBeenCalledTimes(2);
    expect(readCensusSources).toHaveBeenCalledTimes(2);
    expect(result.remainingDays).toEqual(['2026-10-01']);
  });

  it('reads decisions for each month, preserves successful months and marks failed exclusion reads as incomplete', async () => {
    const septemberExclusion = {
      id: 'sep-excl',
      date: '2026-09-30',
      clinicalEpisodeId: 'synthetic-episode',
      revision: 1,
      operationId: '00000000-0000-4000-8000-000000000001',
      reason: 'cma' as const,
      note: 'Modalidad verificada.',
      source: 'manual' as const,
      updatedAt: '2026-10-02T12:00:00Z',
      updatedBy: { uid: 'u', name: 'Revisora', email: 'r@example.com', role: 'nurse_hospital' },
    };
    const readExclusions = vi
      .fn()
      .mockResolvedValueOnce([septemberExclusion])
      .mockRejectedValueOnce(new Error('unavailable'));
    const result = await loadCudyrReport('2026-09-30', '2026-10-02', undefined, {
      ...ports(),
      readExclusions,
    });
    expect(readExclusions.mock.calls.map(call => call[0])).toEqual(['2026-09', '2026-10']);
    expect(result.readIncomplete).toBe(true);
    expect(result.exclusions).toEqual([septemberExclusion]);
    expect(result.rows.find(row => row.date === '2026-09-30')?.eligibility).toBe('no_elegible');
    expect(result.issues).toContain(
      'Exclusiones diarias: lectura incompleta. Vuelva a cargar el período.'
    );
  });
  it('bounds periods, rejects impossible dates and crosses months in calendar days', () => {
    expect(cudyrReportDates('2026-09-30', '2026-10-02')).toEqual([
      '2026-09-30',
      '2026-10-01',
      '2026-10-02',
    ]);
    // Years 0–99 are read as written, not as 1900–1999 (year 0 is a leap year).
    expect(cudyrReportDates('0099-12-31', '0100-01-01')).toEqual(['0099-12-31', '0100-01-01']);
    expect(cudyrReportDates('0000-02-28', '0000-03-01')).toEqual([
      '0000-02-28',
      '0000-02-29',
      '0000-03-01',
    ]);
    for (const pair of [
      ['2026-02-30', '2026-03-01'],
      ['2026-01-01', '2026-03-01'],
      ['bad', 'bad'],
      ['2026-10-03', '2026-10-01'],
    ])
      expect(() => cudyrReportDates(pair[0], pair[1])).toThrow();
  });
  it('exhausts observation and later episode-capture pages before deriving historical bed context', async () => {
    const p = ports();
    const observation = reportObservation();
    const capture = reportCapture({ censusDate: '2026-10-04' });
    capture.capture.sourcePlacements = [reportPlacement({ bedId: 'NEO1' })];
    const readHistory = vi
      .fn()
      .mockResolvedValueOnce({
        observations: [observation],
        nextCursor: { date: '2026-10-02', id: 'cursor' },
      })
      .mockResolvedValueOnce({
        observations: [{ ...observation, id: 'second-version' }],
        nextCursor: null,
      });
    const readEpisodeCaptures = vi
      .fn()
      .mockResolvedValueOnce({
        captures: [capture],
        nextCursor: { date: '2026-10-04', id: 'cursor' },
      })
      .mockResolvedValueOnce({
        captures: [{ ...capture, id: 'second-capture' }],
        nextCursor: null,
      });
    const result = await loadCudyrReport('2026-10-02', '2026-10-02', undefined, {
      ...p,
      readHistory,
      readEpisodeCaptures,
    });
    expect(readHistory).toHaveBeenCalledTimes(2);
    expect(readEpisodeCaptures).toHaveBeenCalledTimes(2);
    expect(result.readIncomplete).toBe(false);
    expect(result.observations).toHaveLength(2);
    expect(result.captures).toHaveLength(2);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      group: 'media',
      bedId: 'NEO1',
      contextSource: 'eloisa_interval',
    });
    expect(p.readRecord).toHaveBeenCalledWith('2026-10-02', { source: 'server' });
  });
  it('fills an old October admission from subsequently archived patient-flow evidence', async () => {
    const p = ports();
    const capture = reportCapture({ censusDate: '2026-10-08', observationIds: [] });
    capture.capture.observedAt = '2026-10-08T15:00:00Z';
    capture.capture.sourcePlacements = cudyrPlacementsFromPatientFlow(
      `RUN: 111111111
01/10/2026 08:00:00 Urgencias B1UEA
02/10/2026 14:15:37 Servicio Hospitalizados Habitacion 1 Básica H1C1
07/10/2026 20:41:00 Servicio Hospitalizados Habitacion 6 Básica H6C2`,
      '1001',
      '111111111',
      capture.capture.observedAt
    ).map(placement => ({ ...placement, clinicalEpisodeId: 'synthetic-episode' }));
    const result = await loadCudyrReport('2026-10-03', '2026-10-03', undefined, {
      ...p,
      readEpisodeCaptures: vi.fn().mockResolvedValue({ captures: [capture], nextCursor: null }),
    });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      date: '2026-10-03',
      hospitalAdmissionAt: '2026-10-02T14:15:37-05:00',
      eligibility: 'elegible',
    });
    expect(result.rows[0].hospitalAdmissionSource).toContain('Flujo del Paciente');
    expect(result.rows[0].bedHistory).toHaveLength(3);
  });
  it('uses one confirmed range for 31 days and keeps the point-read results', async () => {
    const from = '2026-10-01';
    const to = '2026-10-31';
    const missingDate = '2026-10-07';
    const p = {
      ...ports(),
      readRecord: vi.fn(async (date: string) =>
        date === missingDate
          ? { status: 'missing' as const, record: null }
          : { status: 'resolved' as const, record: reportRecord(date) }
      ),
    };
    const perDay = await loadCudyrReport(from, to, undefined, p);
    expect(p.readRecord).toHaveBeenCalledTimes(31);
    p.readRecord.mockClear();

    const records = cudyrReportDates(from, to)
      .filter(date => date !== missingDate)
      .map(date => reportRecord(date));
    const readRecordRange = vi.fn().mockResolvedValue(records);
    const byRange = await loadCudyrReport(from, to, undefined, { ...p, readRecordRange });
    expect(readRecordRange).toHaveBeenCalledExactlyOnceWith(from, to);
    expect(p.readRecord).not.toHaveBeenCalled();
    expect(byRange.coverage).toEqual(perDay.coverage);
    expect(byRange.rows).toEqual(perDay.rows);
    expect(byRange.coverage.find(day => day.date === missingDate)?.state).toBe('sin_censo');
  });

  it('separates absent censuses, failed days and archive read failures without manufacturing patient-days', async () => {
    const p: typeof cudyrReportLoaderPorts = {
      ...ports(),
      readRecordRange: vi.fn().mockRejectedValue(new Error('synthetic range read failure')),
      readRecord: vi
        .fn()
        .mockResolvedValueOnce({ status: 'missing', record: null })
        .mockResolvedValueOnce({ status: 'failed', record: null, error: new Error('synthetic') }),
      readHistory: vi.fn().mockRejectedValue(new Error('synthetic')),
    };
    const result = await loadCudyrReport('2026-10-01', '2026-10-02', undefined, p);
    expect(result.rows).toHaveLength(0);
    expect(result.coverage.map(day => day.state)).toEqual(['sin_censo', 'error']);
    expect(result.issues).toHaveLength(1);
  });
  it('rejects cancellation after an in-flight read and starts no later reads', async () => {
    const p = ports();
    const controller = new AbortController();
    p.readRecord.mockImplementation(async date => {
      controller.abort();
      return { status: 'resolved', record: reportRecord(date) };
    });
    await expect(
      loadCudyrReport('2026-10-01', '2026-10-02', controller.signal, p)
    ).rejects.toThrow();
    expect(p.readHistory).not.toHaveBeenCalled();
  });
  it('fails a repeated cursor visibly instead of claiming a complete archive', async () => {
    const p = {
      ...ports(),
      readHistory: vi.fn().mockResolvedValue({
        observations: [reportObservation()],
        nextCursor: { date: '2026-10-02', id: 'same' },
      }),
    };
    const result = await loadCudyrReport('2026-10-02', '2026-10-02', undefined, p);
    expect(p.readHistory).toHaveBeenCalledTimes(2);
    expect(result.issues.join()).toContain('Historial CUDYR');
    expect(result.observations).toHaveLength(0);
  });
});

it('starts independent persisted reads together while waiting for all evidence before projecting', async () => {
  const p = {
    ...ports(),
    readExclusions: vi.fn().mockResolvedValue([]),
    readSupplements: vi.fn().mockResolvedValue([]),
    readCensusSources: vi.fn().mockResolvedValue([]),
    readVerifiedContexts: vi.fn().mockResolvedValue([]),
  };
  let release!: () => void;
  const pending = new Promise<void>(resolve => {
    release = resolve;
  });
  p.readHistory.mockImplementation(async () => {
    await pending;
    return { observations: [], nextCursor: null };
  });
  const loading = loadCudyrReport('2026-10-02', '2026-10-02', undefined, p);
  await vi.waitFor(() => expect(p.readCaptures).toHaveBeenCalledTimes(1));
  expect(p.readRecord).toHaveBeenCalledTimes(1);
  expect(p.readPending).toHaveBeenCalledTimes(1);
  expect(p.readExclusions).toHaveBeenCalledTimes(1);
  expect(p.readSupplements).toHaveBeenCalledTimes(1);
  expect(p.readCensusSources).toHaveBeenCalledTimes(1);
  expect(p.readVerifiedContexts).toHaveBeenCalledTimes(1);
  expect(p.readEpisodeCaptures).not.toHaveBeenCalled();
  release();
  const result = await loading;
  expect(result.readIncomplete).toBe(false);
  expect(p.readEpisodeCaptures).toHaveBeenCalledTimes(1);
});
