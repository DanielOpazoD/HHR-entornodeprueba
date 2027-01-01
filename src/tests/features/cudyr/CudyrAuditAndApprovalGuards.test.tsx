// @vitest-environment jsdom
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CudyrCensusApprovalButton } from '@/features/cudyr/components/CudyrCensusApprovalButton';
import { buildCudyrViewModel } from '@/features/cudyr/controllers/cudyrViewModelController';
import { useCudyrReport } from '@/features/cudyr/hooks/useCudyrReport';
import { recoverCudyrMonthlyReports } from '@/features/cudyr/recovery/cudyrMonthlyRecovery';
import { cudyrDayClientContentDigest } from '@/services/cudyr/cudyrDayFingerprint';
import { prepareCudyrCensusApproval } from '@/services/cudyr/cudyrCensusApproval';
import {
  applyLocalPendingCudyrOverlay,
  mergeCudyrMonthProjection,
  readCudyrMonthProjection,
} from '@/services/cudyr/cudyrMonthProjectionService';
import {
  cudyrReportCache,
  cudyrReportIsVerified,
} from '@/features/cudyr/services/cudyrReportCache';
import { loadCudyrReport } from '@/features/cudyr/services/cudyrReportLoader';
import { approveCudyrReconstructedCensus } from '@/features/cudyr/services/cudyrVerifiedContextService';
import { readPendingCudyrEpisodes } from '@/features/cudyr/services/cudyrPendingRead';
import { admitSyntheticSession, clearSyntheticSession } from '@/tests/utils/syntheticSession';
import type { CudyrReportDataset } from '@/types/domain/cudyrReport';

vi.mock('@/features/cudyr/services/cudyrVerifiedContextService', () => ({
  approveCudyrReconstructedCensus: vi.fn(),
  loadCudyrVerifiedContexts: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/features/cudyr/services/cudyrPendingRead', () => ({
  readPendingCudyrEpisodes: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/services/cudyr/cudyrMonthProjectionService', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@/services/cudyr/cudyrMonthProjectionService')>();
  return {
    ...actual,
    readCudyrMonthProjection: vi.fn(),
  };
});

const makeDataset = async (
  month = '2026-09',
  overrides: Partial<CudyrReportDataset> = {}
): Promise<CudyrReportDataset> => {
  const lastDay = month === '2026-09' ? '2026-09-30' : `${month}-31`;
  const days = month === '2026-09' ? 30 : 31;
  const coverage = Array.from({ length: days }, (_, i) => ({
    date: `${month}-${String(i + 1).padStart(2, '0')}`,
    state: 'disponible' as const,
    lastSyncedAt: '',
    runId: '',
    recordVersion: 'v1',
  }));
  const archivedCoverage = coverage.map(day => ({
    date: day.date,
    state: 'complete' as const,
    reason: 'OK',
  }));
  const dayStatuses = Object.fromEntries(
    await Promise.all(
      coverage.map(async (day, idx) => [
        day.date,
        {
          date: day.date,
          revision: 1,
          fingerprint: 'a'.repeat(64),
          contentDigest: await cudyrDayClientContentDigest({
            date: day.date,
            rows: [],
            coverage: day,
            archive: archivedCoverage[idx],
            exclusions: [],
            issues: [],
          }),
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
      ])
    )
  );
  return {
    schemaVersion: 1,
    policyVersion: 3,
    monthRevision: 2,
    reviewRevision: 1,
    from: `${month}-01`,
    to: lastDay,
    generatedAt: '2026-10-05T18:00:00Z',
    rows: [],
    observations: [],
    captures: [],
    corrections: [],
    dischargeAudit: [],
    exclusions: [],
    coverage,
    archivedCoverage,
    dayStatuses,
    issues: [],
    readIncomplete: false,
    ...overrides,
  };
};

beforeEach(() => {
  admitSyntheticSession('owner-guard', '1');
  sessionStorage.clear();
  vi.mocked(readPendingCudyrEpisodes).mockReset().mockResolvedValue([]);
  vi.mocked(approveCudyrReconstructedCensus)
    .mockReset()
    .mockResolvedValue({ ok: true } as never);
  vi.mocked(readCudyrMonthProjection).mockReset();
});

afterEach(clearSyntheticSession);

describe('CUDYR fail-closed guards (cache, approval, local pending & recovery)', () => {
  it('locks export in buildCudyrViewModel whenever readIncomplete, issues, busy or error is active', async () => {
    const clean = await makeDataset();
    expect(
      buildCudyrViewModel({
        data: clean,
        date: '2026-09-30',
        filter: 'all',
        selectedRowKey: '',
        busy: false,
        error: '',
      }).canExport
    ).toBe(true);

    expect(
      buildCudyrViewModel({
        data: { ...clean, readIncomplete: true },
        date: '2026-09-30',
        filter: 'all',
        selectedRowKey: '',
        busy: false,
        error: '',
      }).canExport
    ).toBe(false);

    expect(
      buildCudyrViewModel({
        data: clean,
        date: '2026-09-30',
        filter: 'all',
        selectedRowKey: '',
        busy: false,
        error: 'Error de red',
      }).canExport
    ).toBe(false);

    expect(
      buildCudyrViewModel({
        data: { ...clean, readViewSnapshot: '2026-10-05T18:00:00Z' },
        date: '2026-09-30',
        filter: 'all',
        selectedRowKey: '',
        busy: false,
        error: '',
      }).canExport
    ).toBe(false);
  });

  it('blocks official month approval when local offline CUDYR items exist and invalidates cache on server data-loss', async () => {
    const data = await makeDataset('2026-09', {
      officialSnapshot: { version: 'v1', savedAt: '2026-10-05T18:00:00Z' },
    });
    const cache = cudyrReportCache(loadCudyrReport, 'owner-guard:1', true);
    cache.put(data);
    expect(cache.getFullMonth('2026-09')).toBeDefined();

    // 1. Local pending item blocks approval BEFORE calling the callable.
    vi.mocked(readPendingCudyrEpisodes).mockResolvedValueOnce([
      { clinicalEpisodeId: 'ep-local-1', dates: ['2026-09-12'] },
    ]);
    const onApproved = vi.fn();
    render(<CudyrCensusApprovalButton data={data} onApproved={onApproved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Aprobar censo reconstruido' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar cierre oficial' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('alert')).toHaveTextContent('pendientes en este dispositivo');
    expect(approveCudyrReconstructedCensus).not.toHaveBeenCalled();

    // 2. Server data-loss invalidates the shared cache for the month immediately.
    vi.mocked(readPendingCudyrEpisodes).mockResolvedValueOnce([]);
    vi.mocked(approveCudyrReconstructedCensus).mockRejectedValueOnce(
      Object.assign(new Error('Evidencia dañada'), { code: 'functions/data-loss' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar cierre oficial' }));
    await waitFor(() => expect(cache.getFullMonth('2026-09')).toBeUndefined());
    expect(onApproved).not.toHaveBeenCalled();
  });

  it('keeps local pending overlays out of shared cache and blocks approval on overlaid datasets', async () => {
    const clean = await makeDataset('2026-09');
    const cache = cudyrReportCache({}, 'owner-guard:1', false);
    expect(cache.put(clean)).toBe(true);

    const overlaid = applyLocalPendingCudyrOverlay(clean, [
      { clinicalEpisodeId: 'ep-unmatched', dates: ['2026-09-10'] },
    ]);
    expect(overlaid.localPendingApplied).toBe(true);
    // Blocked by the pending save, not by an incomplete read: Firebase did answer in full.
    expect(overlaid.readIncomplete).toBe(false);
    expect(cudyrReportIsVerified(overlaid, false, '')).toBe(false);
    expect(cache.put(overlaid)).toBe(false);
    await expect(prepareCudyrCensusApproval(overlaid)).rejects.toThrow();
    expect(cache.getFullMonth('2026-09')?.localPendingApplied).toBeUndefined();
  });

  it('marks readIncomplete when Policy v3 reply omits days declared in days index', () => {
    const merged = mergeCudyrMonthProjection({
      policyVersion: 3,
      state: 'ready',
      month: '2026-09',
      revision: 3,
      generatedAt: '2026-10-05T18:00:00Z',
      days: {
        '2026-09-01': {
          date: '2026-09-01',
          revision: 1,
          fingerprint: 'a'.repeat(64),
          state: 'conforme',
          archiveState: 'complete',
          censusAccepted: true,
          approvable: true,
          needsEloisa: false,
          eligible: 0,
          categorized: 0,
          review: 0,
          excluded: 0,
        },
      },
      changedDays: [],
      removedDates: [],
      readIncomplete: false,
    });
    expect(merged.readIncomplete).toBe(true);
    expect(cudyrReportIsVerified(merged, false, '')).toBe(false);
  });

  it('invalidates shared cache on Policy v3 readIncomplete and data-loss in loadCudyrReport', async () => {
    const cache = cudyrReportCache(loadCudyrReport, 'owner-guard:1', true);
    cache.put(await makeDataset('2026-09'));
    expect(cache.getFullMonth('2026-09')).toBeDefined();

    vi.mocked(readCudyrMonthProjection).mockRejectedValueOnce(
      Object.assign(new Error('Respaldo incompleto'), { code: 'functions/data-loss' })
    );
    await expect(loadCudyrReport('2026-09-01', '2026-09-30')).rejects.toThrow();
    expect(cache.getFullMonth('2026-09')).toBeUndefined();
  });

  it('aborts monthly recovery cleanly when baseline HHR read is incomplete', async () => {
    const incomplete = await makeDataset('2026-09', {
      readIncomplete: true,
      issues: ['Lectura parcial'],
    });
    await expect(
      recoverCudyrMonthlyReports(
        '2026-09',
        new AbortController().signal,
        vi.fn(),
        {
          fetchReport: vi.fn(),
          readFile: vi.fn(),
          save: vi.fn(),
          load: vi.fn(),
          readCensus: vi.fn().mockResolvedValue(incomplete),
        },
        new Date('2026-10-05T18:00:00Z')
      )
    ).rejects.toThrow('No se pudo verificar el archivo de HHR');
  });

  it('wipes visible data immediately when the active authoring session changes', async () => {
    const loader = vi.fn().mockResolvedValue(await makeDataset('2026-09'));
    const { result, rerender } = renderHook(() => useCudyrReport('2026-09-30', loader));
    await waitFor(() => expect(result.current.data).not.toBeNull());
    act(() => admitSyntheticSession('owner-other', '2'));
    rerender();
    expect(result.current.data).toBeNull();
  });

  it('checks pending dates individually and does not let a later-month capture block an unrelated earlier month', async () => {
    const aug = await makeDataset('2026-08', { to: '2026-08-31' });
    const augWithLaterPending = applyLocalPendingCudyrOverlay(aug, [
      {
        clinicalEpisodeId: 'ep-new-sep',
        dates: ['2026-09-10'],
        contextUnknownBefore: '2026-09-10',
      },
    ]);
    expect(augWithLaterPending.localPendingApplied).toBeUndefined();
    expect(augWithLaterPending.readIncomplete).toBe(false);

    const sep = await makeDataset('2026-09', {
      rows: [
        {
          key: '2026-09-10:R1:ep-multi',
          date: '2026-09-10',
          bedId: 'R1',
          bedName: 'R1',
          clinicalEpisodeId: 'ep-multi',
          patientName: 'Paciente Multi',
          rut: '11.111.111-1',
          documentType: 'RUT',
          admissionDate: '2026-09-09',
          admissionTime: '08:00',
          group: 'intermedia',
          modality: 'hospitalizacion',
          eligibility: 'elegible',
          eligibilityReason: 'OK',
          cudyrStatus: 'registrado',
          evaluation: null,
          warnings: [],
          referenceAt: '2026-09-10T23:00:00Z',
        } as unknown as CudyrReportDataset['rows'][number],
      ],
    });
    const sepOverlaid = applyLocalPendingCudyrOverlay(sep, [
      { clinicalEpisodeId: 'ep-multi', dates: ['2026-09-10', '2026-09-11'] },
    ]);
    // Matching Sep 10 must NOT hide missing Sep 11!
    expect(sepOverlaid.dayIssues?.['2026-09-11']?.[0]).toContain('Guardado pendiente');
    expect(sepOverlaid.dayIssues?.['2026-09-10']).toBeUndefined();
    expect(cudyrReportIsVerified(sepOverlaid, false, '')).toBe(false);
    expect(sepOverlaid.dayStatuses?.['2026-09-11']?.approvable).toBe(false);
  });

  it('sends knownDays for warm reads, blocks late reads after invalidation, and never falls back to legacy on transport errors', async () => {
    const cache = cudyrReportCache(loadCudyrReport, 'owner-guard:1', true);
    const rev2 = await makeDataset('2026-09', { monthRevision: 2 });
    cache.put(rev2);

    vi.mocked(readCudyrMonthProjection).mockResolvedValueOnce({
      policyVersion: 3,
      state: 'unchanged',
      month: '2026-09',
      revision: 2,
      generatedAt: '2026-10-05T19:00:00Z',
      days: rev2.dayStatuses!,
      changedDays: [],
      removedDates: [],
      readIncomplete: false,
    });
    await loadCudyrReport('2026-09-01', '2026-09-30');
    expect(readCudyrMonthProjection).toHaveBeenCalledWith(
      expect.objectContaining({
        month: '2026-09',
        knownRevision: 2,
        knownDays: expect.objectContaining({ '2026-09-01': 1, '2026-09-30': 1 }),
      }),
      expect.any(Object),
      expect.any(Object)
    );

    // Late lower revision or post-invalidation write cannot overwrite newer cache.
    const startedEpoch = cache.epochFor('2026-09');
    cache.invalidateMonth('2026-09');
    expect(cache.put(rev2, startedEpoch)).toBe(false);
    expect(cache.getFullMonth('2026-09')).toBeUndefined();

    // Transport failure throws failed verification instead of rebuilding from legacy Firestore.
    vi.mocked(readCudyrMonthProjection).mockRejectedValueOnce(
      Object.assign(new Error('503'), { code: 'functions/unavailable' })
    );
    await expect(loadCudyrReport('2026-09-01', '2026-09-30')).rejects.toThrow(
      'Lectura incompleta de Firebase.'
    );
  });

  it('keeps export locked when a mutable census revision stays stale after retry', async () => {
    const stale = await makeDataset('2026-09');
    const loader = vi.fn().mockResolvedValue(stale);
    const { result } = renderHook(() =>
      useCudyrReport('2026-09-30', loader, { date: '2026-09-30', version: 'v2-live' })
    );
    // Make day 30 mutable (non-conforme) so revisionMismatch triggers retry and stays unverified.
    stale.dayStatuses!['2026-09-30'] = {
      ...stale.dayStatuses!['2026-09-30']!,
      state: 'pending',
    };
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(loader).toHaveBeenCalledTimes(2);
    expect(result.current.error).toContain('cambios pendientes');
    expect(
      cudyrReportIsVerified(result.current.data, result.current.busy, result.current.error)
    ).toBe(false);
  });
});

describe('CUDYR months with saves still pending on this device', () => {
  const now = new Date('2026-10-05T18:00:00Z');
  const pendingRow = {
    key: 'r1',
    date: '2026-09-10',
    clinicalEpisodeId: 'ep-1',
    bedId: 'B1',
    patientName: 'Paciente Sintético',
    eligibility: 'elegible',
    cudyrStatus: 'registrado',
    warnings: [],
  } as unknown as CudyrReportDataset['rows'][number];

  const replyFrom = (data: CudyrReportDataset, extra: Record<string, unknown> = {}) =>
    ({
      policyVersion: 3,
      state: 'ready',
      month: '2026-09',
      revision: data.monthRevision,
      reviewRevision: 1,
      generatedAt: data.generatedAt,
      days: data.dayStatuses,
      removedDates: [],
      monthIssues: [],
      readIncomplete: false,
      changedDays: data.coverage.map((coverage, index) => ({
        date: coverage.date,
        revision: 1,
        fingerprint: 'a'.repeat(64),
        rows: data.rows.filter(row => row.date === coverage.date),
        coverage,
        archive: data.archivedCoverage![index],
        exclusions: [],
        issues: [],
      })),
      ...extra,
    }) as unknown as Awaited<ReturnType<typeof readCudyrMonthProjection>>;

  const recover = () =>
    recoverCudyrMonthlyReports('2026-09', new AbortController().signal, vi.fn(), undefined, now);

  it('keeps showing the month just read when a pending save has no row in it yet', async () => {
    const data = await makeDataset('2026-09');
    vi.mocked(readCudyrMonthProjection).mockResolvedValue(replyFrom(data));
    const { result } = renderHook(() => useCudyrReport('2026-09-30'));
    await waitFor(() => expect(result.current.busy).toBe(false));

    vi.mocked(readPendingCudyrEpisodes).mockResolvedValue([
      { clinicalEpisodeId: 'ep-new', dates: ['2026-09-10'] },
    ]);
    vi.mocked(readCudyrMonthProjection).mockResolvedValue(replyFrom({ ...data, monthRevision: 9 }));
    await act(async () => result.current.load('2026-09-01', '2026-09-30'));

    expect(result.current.data?.monthRevision).toBe(9);
    expect(result.current.error).toBe('');
    expect(result.current.data?.issues).toEqual([expect.stringContaining('Guardado pendiente')]);
    expect(cudyrReportIsVerified(result.current.data, false, result.current.error)).toBe(false);
    // The clean month stays cached, without this device's marks.
    const cached = cudyrReportCache(loadCudyrReport, 'owner-guard:1', true).getFullMonth('2026-09');
    expect(cached?.monthRevision).toBe(9);
    expect(cached?.issues).toEqual([]);
  });

  it.each([
    ['matched to a row', 'ep-1'],
    ['without a row yet', 'ep-new'],
  ])('reports the affected day as remaining when the save is %s', async (_, episode) => {
    vi.mocked(readCudyrMonthProjection).mockResolvedValue(
      replyFrom(await makeDataset('2026-09', { rows: [pendingRow] }))
    );
    vi.mocked(readPendingCudyrEpisodes).mockResolvedValue([
      { clinicalEpisodeId: episode, dates: ['2026-09-10'] },
    ]);
    const result = await recover();
    expect(result.verificationError).toBeUndefined();
    expect(result.remainingDays).toEqual(['2026-09-10']);
    expect(result.localPendingDays).toEqual(['2026-09-10']);
  });

  it('reports both kinds of pending day when Eloísa also has to be consulted', async () => {
    const data = await makeDataset('2026-09');
    Object.assign(data.dayStatuses!['2026-09-12']!, {
      state: 'pending',
      archiveState: 'pending',
      needsEloisa: true,
      approvable: false,
    });
    vi.mocked(readCudyrMonthProjection).mockResolvedValue(replyFrom(data));
    vi.mocked(readPendingCudyrEpisodes).mockResolvedValue([
      { clinicalEpisodeId: 'ep-new', dates: ['2026-09-10'] },
    ]);
    const recoverWithEloisa = () =>
      recoverCudyrMonthlyReports(
        '2026-09',
        new AbortController().signal,
        vi.fn(),
        {
          fetchReport: vi.fn().mockRejectedValue(new Error('Eloísa no disponible')),
          readFile: vi.fn(),
          save: vi.fn(),
          load: vi.fn().mockResolvedValue([]),
          readCensus: loadCudyrReport,
        },
        now
      );
    const result = await recoverWithEloisa();
    expect(result.failures).toEqual(['2026-09']);
    expect(result.verificationError).toBeUndefined();
    expect(result.remainingDays).toEqual(['2026-09-10', '2026-09-12']);
    expect(result.localPendingDays).toEqual(['2026-09-10']);

    // A problem reported by the server still means the count cannot be trusted.
    vi.mocked(readCudyrMonthProjection).mockResolvedValue(
      replyFrom(data, { monthIssues: ['Respaldo en conflicto'] })
    );
    const conflicted = await recoverWithEloisa();
    expect(conflicted.verificationError).toContain('Puede reintentar');
    expect(conflicted.remainingDays).toBeUndefined();
  });

  it('still asks to retry when the month is invalidated during the recovery read', async () => {
    const data = await makeDataset('2026-09', { rows: [pendingRow] });
    vi.mocked(readCudyrMonthProjection).mockResolvedValue(replyFrom(data));
    vi.mocked(readPendingCudyrEpisodes).mockImplementation(async () => {
      cudyrReportCache(loadCudyrReport, 'owner-guard:1', true).invalidateMonth('2026-09');
      return [{ clinicalEpisodeId: 'ep-1', dates: ['2026-09-10'] }];
    });
    const result = await recover();
    expect(result.verificationError).toContain('Puede reintentar');
    expect(result.remainingDays).toBeUndefined();
  });

  it('leaves a day that is still in time open, but not approvable', async () => {
    const data = await makeDataset('2026-09', { rows: [pendingRow] });
    Object.assign(data.dayStatuses!['2026-09-10']!, { state: 'open', archiveState: 'open' });
    data.archivedCoverage![9]!.state = 'open';
    const overlaid = applyLocalPendingCudyrOverlay(data, [
      { clinicalEpisodeId: 'ep-1', dates: ['2026-09-10'] },
    ]);
    expect(overlaid.dayStatuses!['2026-09-10']).toMatchObject({
      state: 'open',
      archiveState: 'open',
      reason: 'local_unsaved',
      approvable: false,
    });
    expect(overlaid.archivedCoverage![9]!.state).toBe('open');
  });

  it('demands a full audit after the server rejects an approval with data-loss (R5-09, R6-09)', async () => {
    const data = await makeDataset('2026-09');
    const details: unknown[] = [];
    let evidenceRepaired = false;
    vi.mocked(readCudyrMonthProjection).mockImplementation(async params => {
      details.push(params.detail);
      return params.detail === 'full' && !evidenceRepaired
        ? replyFrom(data, { readIncomplete: true, monthIssues: ['Falta evidencia'] })
        : replyFrom(data);
    });
    const { result } = renderHook(() => useCudyrReport('2026-09-30'));
    await waitFor(() => expect(result.current.busy).toBe(false));
    const verified = () =>
      cudyrReportIsVerified(result.current.data, result.current.busy, result.current.error);
    expect(verified()).toBe(true);

    vi.mocked(approveCudyrReconstructedCensus).mockRejectedValueOnce(
      Object.assign(new Error('Evidencia dañada'), { code: 'functions/data-loss' })
    );
    render(<CudyrCensusApprovalButton data={result.current.data!} onApproved={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Aprobar censo reconstruido' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar cierre oficial' }));
    await screen.findByRole('alert');

    const reload = () => act(async () => result.current.load('2026-09-01', '2026-09-30'));
    await reload();
    await reload();
    expect(details).toEqual(['control', 'full', 'full']);
    expect(verified()).toBe(false);

    // Once the evidence is back, one full read releases the month and routine reads resume.
    evidenceRepaired = true;
    await reload();
    expect(verified()).toBe(true);
    await reload();
    expect(details).toEqual(['control', 'full', 'full', 'full', 'control']);
  });
});
