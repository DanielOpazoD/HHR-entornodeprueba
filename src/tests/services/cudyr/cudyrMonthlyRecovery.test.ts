// @vitest-environment jsdom
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import {
  CudyrExtensionTimeout,
  fetchCudyrMonthlyReport,
} from '@/services/cudyr/cudyrMonthlyReportCapture';
import { describe, it, expect, vi } from 'vitest';
import {
  monthlyRecoveryWindow,
  recoverCudyrMonthlyReports,
} from '@/features/cudyr/recovery/cudyrMonthlyRecovery';
import type { ArchivedCudyrSupplement } from '@/services/cudyr/cudyrSupplementService';
import { buildCudyrReport } from '@/services/cudyr/cudyrReportModel';
import { reportInput, reportRecord } from './reportFixtures';
vi.mock('@/services/cudyr/cudyrSupplementFile', () => ({ readCudyrSupplementFile: vi.fn() }));
vi.mock('@/services/cudyr/cudyrSupplementService', () => ({
  importCudyrSupplement: vi.fn(),
  loadCudyrSupplements: vi.fn(),
}));
vi.mock('@/services/cudyr/cudyrReportLoader', () => ({ loadCudyrReport: vi.fn() }));
const now = new Date('2026-10-08T18:00:00Z');
const source = (month: string) => ({ month, base64: 'AA==', capturedAt: now.toISOString() });
const stored = (month: string, observedAt = '2026-09-02T18:00:00Z') =>
  ({
    month,
    report: { month, patients: [] },
    importedAt: observedAt,
    bytesVerified: true,
    capture: { source: 'extension_monthly_report', observedAt },
  }) as unknown as ArchivedCudyrSupplement;
const setup = () => ({
  readCensus: vi.fn().mockImplementation(async (from = '2026-08-01', to = '2026-08-31') => ({
    from,
    to,
    rows: [],
    coverage: [],
    issues: [],
  })),
  load: vi.fn().mockResolvedValue([]),
  fetchReport: vi.fn().mockImplementation(async (month: string) => source(month)),
  readFile: vi.fn().mockImplementation(async (file: File) => ({
    report: { month: file.name.match(/\d{4}-\d{2}/)![0] },
    file: { name: file.name, base64: 'AA==' },
    operationId: 'op',
  })),
  save: vi.fn().mockResolvedValue({ persisted: true, captureStored: true, id: 'synthetic-report' }),
});
const run = (ports: ReturnType<typeof setup>, signal = new AbortController().signal) =>
  recoverCudyrMonthlyReports('2026-08', signal, vi.fn(), ports as never, now);
describe('monthly documentary recovery', () => {
  it('stops after one unanswered extension request without reloading an unchanged archive', async () => {
    vi.useFakeTimers();
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    try {
      const ports = setup();
      const census = { load: vi.fn().mockResolvedValue([]), readFile: vi.fn(), save: vi.fn() };
      const fetchReport = vi.fn(fetchCudyrMonthlyReport);
      const task = recoverCudyrMonthlyReports(
        '2026-08',
        new AbortController().signal,
        vi.fn(),
        { ...ports, census, fetchReport } as never,
        now
      );
      await vi.runAllTimersAsync();
      const result = await task;
      expect(post).toHaveBeenCalledTimes(1);
      expect(ports.load).toHaveBeenCalledOnce();
      expect(result.extensionTimeout).toBe(true);
      expect(result.failures).toEqual(['2026-08-01']);
      expect(ports.save).not.toHaveBeenCalled();
      expect(census.save).not.toHaveBeenCalled();
    } finally {
      post.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps the first report on timeout and only retries the missing next month', async () => {
    const ports = setup();
    ports.fetchReport
      .mockResolvedValueOnce(source('2026-08'))
      .mockRejectedValueOnce(new CudyrExtensionTimeout());
    ports.load.mockResolvedValueOnce([]).mockResolvedValue([stored('2026-08')]);
    expect(await run(ports)).toMatchObject({
      extensionTimeout: true,
      recovered: 1,
      failures: ['2026-09'],
    });
    ports.fetchReport.mockClear();
    expect(await run(ports)).toMatchObject({ reused: 1, recovered: 1, failures: [] });
    expect(ports.fetchReport).toHaveBeenCalledExactlyOnceWith('2026-09', expect.any(AbortSignal));
  });

  it('does not save a response received after another session starts', async () => {
    const ports = setup();
    ports.fetchReport.mockImplementationOnce(async () => {
      setSessionGeneration('other-session', 'other-owner');
      return source('2026-08');
    });
    try {
      await expect(run(ports)).rejects.toThrow(/sesión cambió/);
      expect(ports.fetchReport).toHaveBeenCalledOnce();
      expect(ports.save).not.toHaveBeenCalled();
    } finally {
      setSessionGeneration(null);
    }
  });

  it('keeps confirmed counts when final archived reports cannot be read', async () => {
    const ports = setup();
    ports.load.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('incomplete'));
    const result = await run(ports);
    expect(result.recovered).toBe(2);
    expect(result.verificationError).toContain('lectura final de HHR');
    expect(result.remainingDays).toBeUndefined();
  });

  it.each([
    { issues: [], reads: 1 },
    { issues: ['Documentary issue'], reads: 2 },
  ])(
    'uses $reads HHR reads for a 28-night period with archived sources and issues $issues',
    async ({ issues, reads }) => {
      const ports = setup();
      const now = new Date('2026-11-29T19:00:00Z');
      const from = '2026-11-01';
      const last = '2026-11-28';
      const pending = '2026-11-26';
      const dataset = buildCudyrReport(
        reportInput({
          from,
          to: last,
          generatedAt: now.toISOString(),
          records: [reportRecord(pending)],
          coverage: Array.from({ length: 28 }, (_, i) => ({
            date: `2026-11-${String(i + 1).padStart(2, '0')}`,
            state: 'disponible' as const,
            lastSyncedAt: '',
            runId: '',
          })),
        })
      );
      ports.readCensus
        .mockResolvedValueOnce({ ...dataset, readIncomplete: false, issues })
        .mockResolvedValue(dataset);
      const observedAt = '2026-11-28T21:00:00Z';
      const versions = [stored('2026-11', observedAt)];
      ports.load.mockResolvedValue(versions);
      const census = {
        load: vi.fn().mockResolvedValue(
          [pending, '2026-11-27'].map(date => ({
            date,
            observedAt,
            importedAt: observedAt,
          }))
        ),
        readFile: vi.fn(),
        save: vi.fn(),
      };
      const signal = new AbortController().signal;
      const result = await recoverCudyrMonthlyReports(
        '2026-11',
        signal,
        vi.fn(),
        { ...ports, census } as never,
        now
      );

      expect(result).toMatchObject({
        through: last,
        pendingDays: 1,
        recovered: 0,
        reused: 1,
        reports: versions,
        remainingDays: [pending],
      });
      expect(ports.fetchReport).not.toHaveBeenCalled();
      expect(ports.save).not.toHaveBeenCalled();
      expect(census.save).not.toHaveBeenCalled();
      expect(ports.readCensus.mock.calls).toEqual(
        Array.from({ length: reads }, () => [from, last, signal, undefined, expect.any(Function)])
      );
      expect(ports.load).toHaveBeenCalledExactlyOnceWith(from, '2026-11-29', signal);
    }
  );

  it('verifies the newest source capture even when an older report was imported later', async () => {
    const ports = setup();
    const recent = { ...stored('2026-08', '2026-09-03T18:00:00Z'), id: 'recent' };
    const delayed = {
      ...stored('2026-08', '2026-09-02T18:00:00Z'),
      id: 'delayed',
      importedAt: '2026-10-08T17:00:00Z',
    };
    ports.load.mockResolvedValue([delayed, recent, stored('2026-09')]);
    const result = await run(ports);
    expect(result.reports.find(r => r.month === '2026-08')?.id).toBe('recent');
    expect(ports.fetchReport).not.toHaveBeenCalled();
  });

  it('reuses the neighboring census already captured after noon on the month closing day', async () => {
    const ports = setup();
    const closedAt = '2026-09-01T18:01:00Z';
    ports.load.mockResolvedValue([stored('2026-08', closedAt), stored('2026-09', closedAt)]);
    const census = {
      load: vi
        .fn()
        .mockResolvedValue(
          [
            ...Array.from({ length: 31 }, (_, i) => `2026-08-${String(i + 1).padStart(2, '0')}`),
            '2026-09-01',
          ].map(date => ({ date, observedAt: closedAt, importedAt: closedAt }))
        ),
      readFile: vi.fn(),
      save: vi.fn(),
    };
    await recoverCudyrMonthlyReports(
      '2026-08',
      new AbortController().signal,
      vi.fn(),
      { ...ports, census } as never,
      new Date('2026-09-01T18:10:00Z')
    );
    expect(ports.fetchReport).not.toHaveBeenCalled();
  });

  it('reuses saved censuses and queries only the following calendar day with its own month', async () => {
    const ports = setup();
    ports.load.mockResolvedValue([stored('2026-08'), stored('2026-09')]);
    const census = {
      load: vi.fn().mockResolvedValue(
        Array.from({ length: 31 }, (_, i) => ({
          date: `2026-08-${String(i + 1).padStart(2, '0')}`,
          observedAt: '2026-10-07T18:00:00Z',
          importedAt: '2026-10-07T18:00:00Z',
        }))
      ),
      readFile: vi.fn().mockResolvedValue({ date: '2026-09-01', patients: [] }),
      save: vi.fn().mockResolvedValue({ persisted: true }),
    };
    await run({ ...ports, census } as never);
    expect(census.load).toHaveBeenCalledWith('2026-08-01', '2026-09-01', expect.any(AbortSignal));
    expect(ports.fetchReport).toHaveBeenCalledExactlyOnceWith(
      '2026-09',
      expect.any(AbortSignal),
      '2026-09-01'
    );
    expect(census.save).toHaveBeenCalledTimes(1);
  });

  it('includes the next month even across the year boundary and rejects malformed periods', async () => {
    const future = new Date('2027-01-02T20:00:00Z');
    expect(monthlyRecoveryWindow('2026-12', future)).toMatchObject({
      last: '2026-12-31',
      next: '2027-01-01',
    });
    expect(monthlyRecoveryWindow('2024-02', future)?.last).toBe('2024-02-29');
    expect(() => monthlyRecoveryWindow('2026-13')).toThrow();
    const ports = setup();
    await recoverCudyrMonthlyReports(
      '2026-12',
      new AbortController().signal,
      vi.fn(),
      ports as never,
      future
    );
    expect(ports.fetchReport.mock.calls.map(call => call[0])).toEqual(['2026-12', '2027-01']);
  });
  it('archives both reports without claiming full history or changing clinical data', async () => {
    const ports = setup();
    const result = await run(ports);
    expect(ports.fetchReport.mock.calls.map(c => c[0])).toEqual(['2026-08', '2026-09']);
    expect(result).toMatchObject({
      recovered: 2,
      reused: 0,
      failures: [],
      verification: 'documentary',
    });
    expect(ports.save.mock.calls[0][0]).toHaveProperty(
      'capture.source',
      'extension_monthly_report'
    );
  });
  it('reuses acknowledged reports after closing and resumes only the missing report', async () => {
    const ports = setup();
    ports.load.mockResolvedValue([stored('2026-08')]);
    expect(await run(ports)).toMatchObject({ reused: 1, recovered: 1 });
    expect(ports.fetchReport).toHaveBeenCalledTimes(1);
    expect(ports.fetchReport.mock.calls[0][0]).toBe('2026-09');
    expect(ports.load).toHaveBeenCalledTimes(2);
    expect(ports.readCensus.mock.calls.filter(([from]) => from === '2026-08-01')).toHaveLength(2);
  });
  it('never treats an unverified workbook as a recovery checkpoint', async () => {
    const ports = setup();
    ports.load.mockResolvedValue([
      { ...stored('2026-08'), bytesVerified: false },
      stored('2026-09'),
    ]);
    const result = await run(ports);
    expect(ports.fetchReport).toHaveBeenCalledExactlyOnceWith('2026-08', expect.any(AbortSignal));
    expect(result.reports.map(r => r.month)).toEqual(['2026-09']);
  });

  it('does not reuse manual imports or pre-noon captures as a final source receipt', async () => {
    const ports = setup();
    ports.load.mockResolvedValue([
      { ...stored('2026-08'), capture: undefined },
      stored('2026-09', '2026-09-01T16:59:00Z'),
    ]);
    expect(await run(ports)).toMatchObject({ reused: 0, recovered: 2 });
  });
  it('keeps successful checkpoints when another report fails; never infers absence', async () => {
    const ports = setup();
    ports.fetchReport.mockRejectedValueOnce(new Error('network'));
    expect(await run(ports)).toMatchObject({
      recovered: 1,
      failures: ['2026-08'],
      verification: 'documentary',
    });
  });
  it('preserves saved sources and partial failures if final reconciliation cannot be read', async () => {
    const ports = setup();
    ports.fetchReport.mockRejectedValueOnce(new Error('network'));
    const initial = await ports.readCensus();
    ports.readCensus
      .mockResolvedValueOnce(initial)
      .mockRejectedValueOnce(new Error('firebase unavailable'));
    expect(await run(ports)).toMatchObject({
      recovered: 1,
      failures: ['2026-08'],
      verificationError: expect.stringContaining('Puede reintentar'),
    });
  });
  it('makes zero daily census XLS requests or neighboring census probes across month boundaries by default', async () => {
    const ports = setup();
    await recoverCudyrMonthlyReports(
      '2026-12',
      new AbortController().signal,
      vi.fn(),
      ports as never,
      new Date('2027-01-02T20:00:00Z')
    );
    // Only monthly Categorización Excels (target month + next month for final night), never daily census XLS.
    expect(ports.fetchReport.mock.calls).toEqual([
      ['2026-12', expect.any(AbortSignal)],
      ['2027-01', expect.any(AbortSignal)],
    ]);
    // No neighboring-day census probe (`2027-01-01`).
    expect(ports.readCensus.mock.calls.every(([from]) => from === '2026-12-01')).toBe(true);
  });
  it('ends by naming the closed days that the final HHR read still leaves unverified', async () => {
    const ports = setup();
    const days = Array.from({ length: 31 }, (_, i) => `2026-08-${String(i + 1).padStart(2, '0')}`);
    // Every day has its census except the 12th; the final read is the one that counts.
    const census = (missing: string[]) => ({
      from: '2026-08-01',
      to: '2026-08-31',
      rows: [],
      captures: [],
      issues: [],
      coverage: days.map(date => ({
        date,
        state: missing.includes(date) ? 'sin_censo' : 'disponible',
      })),
    });
    ports.readCensus
      .mockResolvedValueOnce(census(['2026-08-12', '2026-08-24']))
      .mockResolvedValueOnce(census(['2026-08-12']));
    const result = await run(ports);
    expect(result.pendingDays).toBe(2);
    expect(result.remainingDays).toEqual(['2026-08-12']);

    ports.readCensus
      .mockResolvedValueOnce(census(['2026-08-12']))
      .mockResolvedValueOnce(census([]));
    expect((await run(ports)).remainingDays).toEqual([]);
  });

  it.each([
    ['flags an incomplete read', { readIncomplete: true }],
    ['flags it without issues left by the projection', { readIncomplete: true, issues: [] }],
    ['carries a read issue', { issues: ['Capturas del período: lectura incompleta.'] }],
    ['has a day that could not be read', { errorDay: '2026-08-05' }],
  ] as const)(
    'offers a retry instead of naming days for review when the final HHR read %s',
    async (_case, partial) => {
      const ports = setup();
      const days = Array.from(
        { length: 31 },
        (_, i) => `2026-08-${String(i + 1).padStart(2, '0')}`
      );
      const census = (missing: string[], change: Record<string, unknown> = {}) => ({
        from: '2026-08-01',
        to: '2026-08-31',
        rows: [],
        captures: [],
        issues: [],
        coverage: days.map(date => ({
          date,
          state:
            'errorDay' in change && change.errorDay === date
              ? 'error'
              : missing.includes(date)
                ? 'sin_censo'
                : 'disponible',
        })),
        ...('errorDay' in change ? {} : change),
      });
      ports.readCensus
        .mockResolvedValueOnce(census(['2026-08-12']))
        .mockResolvedValueOnce(census(['2026-08-12'], partial));
      const result = await run(ports);
      expect(result.failures).toEqual([]);
      expect(result.remainingDays).toBeUndefined();
      expect(result.verificationError).toContain('lectura final de HHR quedó incompleta');
    }
  );

  it('propagates cancellation during the final reconciliation read', async () => {
    const ports = setup();
    const control = new AbortController();
    ports.readCensus.mockImplementation(async () => {
      control.abort();
      throw new Error('aborted');
    });
    await expect(run(ports, control.signal)).rejects.toThrow();
  });
  it('rejects a mismatched report and unacknowledged/old-server writes', async () => {
    const ports = setup();
    ports.readFile.mockResolvedValueOnce({ report: { month: '2026-07' } });
    ports.save.mockResolvedValue({ persisted: true });
    expect(await run(ports)).toMatchObject({ recovered: 0, failures: ['2026-08', '2026-09'] });
    expect(ports.save).toHaveBeenCalledTimes(1);
  });
  it('does not query Eloisa when Firebase archive reading fails', async () => {
    const ports = setup();
    ports.load.mockRejectedValue(new Error('firebase'));
    await expect(run(ports)).rejects.toThrow('firebase');
    expect(ports.fetchReport).not.toHaveBeenCalled();
  });
  it('cancels before saving an in-flight response or starting another request', async () => {
    const ports = setup();
    const control = new AbortController();
    ports.fetchReport.mockImplementationOnce(async () => {
      control.abort();
      return source('2026-08');
    });
    await expect(run(ports, control.signal)).rejects.toThrow();
    expect(ports.save).not.toHaveBeenCalled();
    expect(ports.fetchReport).toHaveBeenCalledTimes(1);
  });
  it('refuses recovery when no night has closed yet', async () => {
    const ports = setup();
    await expect(
      recoverCudyrMonthlyReports(
        '2026-08',
        new AbortController().signal,
        vi.fn(),
        ports as never,
        new Date('2026-08-02T16:59:00Z')
      )
    ).rejects.toThrow(/turnos cerrados/);
    expect(ports.load).not.toHaveBeenCalled();
  });
});
