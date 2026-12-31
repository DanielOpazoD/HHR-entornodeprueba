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
import { cudyrReportCache, cudyrReportIsVerified } from '@/services/cudyr/cudyrReportCache';
import { loadCudyrReport } from '@/services/cudyr/cudyrReportLoader';
import { approveCudyrReconstructedCensus } from '@/services/cudyr/cudyrVerifiedContextService';
import { readPendingCudyrEpisodes } from '@/services/storage/sync/cudyrPendingRead';
import { admitSyntheticSession, clearSyntheticSession } from '@/tests/utils/syntheticSession';
import type { CudyrReportDataset } from '@/types/domain/cudyrReport';

vi.mock('@/services/cudyr/cudyrVerifiedContextService', () => ({
  approveCudyrReconstructedCensus: vi.fn(),
  loadCudyrVerifiedContexts: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/services/storage/sync/cudyrPendingRead', () => ({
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
    expect(overlaid.readIncomplete).toBe(true);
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
});
