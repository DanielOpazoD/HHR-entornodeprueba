// @vitest-environment jsdom
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { CudyrCensusApprovalButton } from '@/features/cudyr/components/CudyrCensusApprovalButton';
import { useCudyrReport } from '@/features/cudyr/hooks/useCudyrReport';
import {
  loadCudyrFullReport,
  loadCudyrReport,
  cudyrReportLoaderPorts,
} from '@/services/cudyr/cudyrReportLoader';
import { prepareCudyrCensusApproval } from '@/services/cudyr/cudyrCensusApproval';
import {
  applyLocalPendingCudyrOverlay,
  mergeCudyrMonthProjection,
  missingDatesInProjection,
  sliceCudyrReportDataset,
} from '@/services/cudyr/cudyrMonthProjectionService';
import { buildCudyrViewModel } from '@/features/cudyr/controllers/cudyrViewModelController';
import {
  collectEpisodeArchiveLocalContext,
  collectEpisodeMovementAffectedRange,
} from '@/features/rayen-import/domain/persistCudyrSyncCapture';
import { cudyrReportCache, cudyrReportIsVerified } from '@/services/cudyr/cudyrReportCache';
import { recoverCudyrMonthlyReports } from '@/features/cudyr/recovery/cudyrMonthlyRecovery';
import {
  canonicalJsonStringify,
  cudyrDayClientContentDigest,
} from '@/services/cudyr/cudyrDayFingerprint';
import { admitSyntheticSession, clearSyntheticSession } from '@/tests/utils/syntheticSession';
import type { CudyrReportDataset } from '@/types/domain/cudyrReport';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';

const syncDayContentDigest = (payload: {
  date: string;
  rows: CudyrReportDataset['rows'];
  coverage?: CudyrReportDataset['coverage'][number];
  archive?: NonNullable<CudyrReportDataset['archivedCoverage']>[number];
  exclusions?: unknown[];
  issues?: string[];
}) => {
  const {
    reconstructionApproval: _a,
    recordVersion: _v,
    ...stableCoverage
  } = payload.coverage || {
    date: payload.date,
    state: 'sin_censo' as const,
    lastSyncedAt: '',
    runId: '',
  };
  const normalizedRows = [...payload.rows]
    .map(row => ({
      ...row,
      ...(row.verifiedContext ? { verifiedContext: { ...row.verifiedContext, revision: 0 } } : {}),
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
  const sortedIssues = [...new Set(payload.issues ?? [])].sort();
  return createHash('sha256')
    .update(
      canonicalJsonStringify({
        contentDigestVersion: 1,
        date: payload.date,
        rows: normalizedRows,
        coverage: stableCoverage,
        archive: payload.archive ?? null,
        exclusions: payload.exclusions ?? [],
        ...(sortedIssues.length ? { issues: sortedIssues } : {}),
      })
    )
    .digest('hex');
};

const mocks = vi.hoisted(() => ({
  readProjection: vi.fn(),
  readPending: vi.fn(),
  approve: vi.fn(),
  loadContexts: vi.fn(),
}));

vi.mock('@/services/cudyr/cudyrMonthProjectionService', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@/services/cudyr/cudyrMonthProjectionService')>();
  return {
    ...actual,
    readCudyrMonthProjection: async (...args: unknown[]) => {
      const reply = await mocks.readProjection(...args);
      if (
        reply &&
        typeof reply === 'object' &&
        (reply as { policyVersion?: unknown }).policyVersion === 3 &&
        !(reply as { _omitContentDigest?: boolean })._omitContentDigest
      ) {
        const v3 = reply as {
          days?: Record<string, Record<string, unknown>>;
          changedDays?: Array<{
            date: string;
            rows: CudyrReportDataset['rows'];
            coverage: CudyrReportDataset['coverage'][number];
            archive: NonNullable<CudyrReportDataset['archivedCoverage']>[number];
            exclusions?: unknown[];
            issues?: string[];
          }>;
        };
        if (v3.days && Array.isArray(v3.changedDays)) {
          const byDate = new Map(v3.changedDays.map(c => [c.date, c]));
          for (const [date, status] of Object.entries(v3.days)) {
            if (status && !('contentDigest' in status)) {
              const ch = byDate.get(date);
              if (ch) {
                status.contentDigest = syncDayContentDigest({
                  date,
                  rows: ch.rows || [],
                  coverage: ch.coverage,
                  archive: ch.archive,
                  exclusions: ch.exclusions || [],
                  issues: ch.issues || [],
                });
              } else if ((reply as { state?: string }).state === 'unchanged') {
                status.contentDigest = syncDayContentDigest({
                  date,
                  rows: [],
                  coverage: { date, state: 'disponible', lastSyncedAt: '', runId: '' },
                  archive: { date, state: 'complete', reason: 'OK' },
                  exclusions: [],
                  issues: [],
                });
              }
            }
          }
        }
      }
      return reply;
    },
  };
});

vi.mock('@/services/storage/sync/cudyrPendingRead', () => ({
  readPendingCudyrEpisodes: mocks.readPending,
}));

vi.mock('@/services/cudyr/cudyrVerifiedContextService', () => ({
  approveCudyrReconstructedCensus: mocks.approve,
  loadCudyrVerifiedContexts: mocks.loadContexts,
}));

const makeFullMonthV3Dataset = (reviewRevision = 1): CudyrReportDataset => ({
  schemaVersion: 1,
  policyVersion: 3,
  monthRevision: 5,
  reviewRevision,
  from: '2026-09-01',
  to: '2026-09-30',
  generatedAt: '2026-10-05T18:00:00.000Z',
  rows: [],
  observations: [],
  captures: [],
  corrections: [],
  dischargeAudit: [],
  coverage: Array.from({ length: 30 }, (_, i) => ({
    date: `2026-09-${String(i + 1).padStart(2, '0')}`,
    state: 'disponible' as const,
    lastSyncedAt: '',
    runId: '',
  })),
  archivedCoverage: Array.from({ length: 30 }, (_, i) => ({
    date: `2026-09-${String(i + 1).padStart(2, '0')}`,
    state: 'complete' as const,
    reason: 'OK',
  })),
  dayStatuses: Object.fromEntries(
    Array.from({ length: 30 }, (_, i) => {
      const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
      return [
        date,
        {
          date,
          revision: 1,
          fingerprint: 'a'.repeat(64),
          contentDigest: syncDayContentDigest({
            date,
            rows: [],
            coverage: { date, state: 'disponible', lastSyncedAt: '', runId: '' },
            archive: { date, state: 'complete', reason: 'OK' },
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
      ];
    })
  ),
  issues: [],
  readIncomplete: false,
});

describe('PR 3 audit incomplete isolation (P1-E) and live offline approval guard (P1-G, P1-J)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    admitSyntheticSession('owner-guards', '1');
    cudyrReportCache(loadCudyrReport, 'owner-guards:1', true).clear();
    vi.spyOn(cudyrReportLoaderPorts, 'readPending').mockResolvedValue([]);
    mocks.readPending.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearSyntheticSession();
  });

  it('never masks an incomplete detail="full" audit response with a previously cached detail="control" snapshot (P1-E)', async () => {
    const dayEntry = {
      date: '2026-09-01',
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
    };
    const changedDay = {
      date: '2026-09-01',
      revision: 1,
      fingerprint: 'a'.repeat(64),
      rows: [],
      coverage: { date: '2026-09-01', state: 'disponible' as const, lastSyncedAt: '', runId: '' },
      archive: { date: '2026-09-01', state: 'complete' as const, reason: 'OK' },
      exclusions: [],
      issues: [],
    };

    // 1. First load `control` cleanly -> stored in cache.
    mocks.readProjection.mockResolvedValueOnce({
      policyVersion: 3,
      state: 'ready',
      month: '2026-09',
      revision: 1,
      reviewRevision: 0,
      generatedAt: '2026-09-01T18:00:00Z',
      days: { '2026-09-01': dayEntry },
      changedDays: [changedDay],
      removedDates: [],
      monthIssues: [],
      readIncomplete: false,
    });
    const control = await loadCudyrReport('2026-09-01', '2026-09-01');
    expect(control.readIncomplete).toBe(false);
    expect(control.fullEvidenceLoaded).toBe(false);

    // 2. Now request `detail: 'full'` and server reports missing audit evidence (`readIncomplete: true`)!
    mocks.readProjection.mockResolvedValueOnce({
      policyVersion: 3,
      state: 'ready',
      month: '2026-09',
      revision: 1,
      reviewRevision: 0,
      generatedAt: '2026-09-01T18:01:00Z',
      days: { '2026-09-01': dayEntry },
      changedDays: [changedDay],
      removedDates: [],
      monthIssues: ['Evidencia de auditoría incompleta en Firebase; vuelva a consultar.'],
      evidence: { observations: [], captures: [], corrections: [], dischargeAudit: [] },
      readIncomplete: true,
    });
    const full = await loadCudyrFullReport('2026-09-01', '2026-09-01');
    expect(full.readIncomplete).toBe(true);
    expect(full.fullEvidenceLoaded).toBe(false);
    expect(full.issues).toContain(
      'Evidencia de auditoría incompleta en Firebase; vuelva a consultar.'
    );
    expect(cudyrReportIsVerified(full, false, '')).toBe(false);
  });

  it('never rolls back a concurrent full-evidence consumer to stale revision 11 after revision 12 revoked official closure (R3-07)', async () => {
    const dayEntry = (rev: number) => ({
      date: '2026-09-01',
      revision: rev,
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
    });
    const changedDay = (rev: number) => ({
      date: '2026-09-01',
      revision: rev,
      fingerprint: 'a'.repeat(64),
      rows: [],
      coverage: { date: '2026-09-01', state: 'disponible' as const, lastSyncedAt: '', runId: '' },
      archive: { date: '2026-09-01', state: 'complete' as const, reason: 'OK' },
      exclusions: [],
      issues: [],
    });

    let resolveDelayedFull!: (value: unknown) => void;
    // Call 1 (Explorer full read): hangs on old revision 11 (official).
    mocks.readProjection
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveDelayedFull = resolve;
          })
      )
      // Call 2 (View control read): completes FIRST with revision 12 (official withdrawn!).
      .mockResolvedValueOnce({
        policyVersion: 3,
        state: 'ready',
        month: '2026-09',
        revision: 12,
        reviewRevision: 2,
        generatedAt: '2026-09-01T18:02:00Z',
        days: { '2026-09-01': dayEntry(2) },
        changedDays: [changedDay(2)],
        removedDates: [],
        monthIssues: [],
        readIncomplete: false,
      })
      // Call 3 (automatic authoritative full re-fetch triggered when rev 11 is rejected!):
      .mockResolvedValueOnce({
        policyVersion: 3,
        state: 'ready',
        month: '2026-09',
        revision: 12,
        reviewRevision: 2,
        generatedAt: '2026-09-01T18:03:00Z',
        days: { '2026-09-01': dayEntry(2) },
        changedDays: [changedDay(2)],
        removedDates: [],
        monthIssues: [],
        evidence: { observations: [], captures: [], corrections: [], dischargeAudit: [] },
        readIncomplete: false,
      });

    const slowFullPromise = loadCudyrFullReport('2026-09-01', '2026-09-01');
    const fastControl = await loadCudyrReport('2026-09-01', '2026-09-01');
    expect(fastControl.monthRevision).toBe(12);
    expect(fastControl.officialSnapshot).toBeUndefined();

    // Now the slow full read finishes with stale revision 11 claiming official!
    resolveDelayedFull({
      policyVersion: 3,
      state: 'ready',
      month: '2026-09',
      revision: 11,
      reviewRevision: 1,
      generatedAt: '2026-09-01T18:01:00Z',
      days: { '2026-09-01': dayEntry(1) },
      changedDays: [changedDay(1)],
      removedDates: [],
      monthIssues: [],
      evidence: { observations: [], captures: [], corrections: [], dischargeAudit: [] },
      readIncomplete: false,
    });

    const fullResult = await slowFullPromise;
    expect(fullResult.monthRevision).toBe(12);
    expect(fullResult.officialSnapshot).toBeUndefined();
    expect(fullResult.fullEvidenceLoaded).toBe(true);
    expect(
      cudyrReportCache(loadCudyrReport, 'owner-guards:1', true).getFullMonth('2026-09')
        ?.monthRevision
    ).toBe(12);
  });

  it('loads all 3 calendar months for 32-day ranges (31/08–01/10 and 31/01–01/03) and keeps getFullMonth / knownDays bounded (R3-10)', async () => {
    const mockMonthReply = (month: string) => {
      const [y, m] = month.split('-').map(Number);
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const days: Record<string, Record<string, unknown>> = {};
      const changedDays = [];
      for (let d = 1; d <= lastDay; d += 1) {
        const date = `${month}-${String(d).padStart(2, '0')}`;
        days[date] = {
          date,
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
        };
        changedDays.push({
          date,
          revision: 1,
          fingerprint: 'a'.repeat(64),
          rows: [],
          coverage: { date, state: 'disponible', lastSyncedAt: '', runId: '' },
          archive: { date, state: 'complete', reason: 'OK' },
          exclusions: [],
          issues: [],
        });
      }
      return {
        policyVersion: 3 as const,
        state: 'ready' as const,
        month,
        revision: 1,
        reviewRevision: 0,
        generatedAt: '2026-10-05T18:00:00Z',
        days,
        changedDays,
        removedDates: [],
        monthIssues: [],
        evidence: { observations: [], captures: [], corrections: [], dischargeAudit: [] },
        readIncomplete: false,
      };
    };

    mocks.readProjection.mockImplementation(
      async (params: { month: string; knownDays?: Record<string, number> }) => {
        const known = Object.keys(params.knownDays || {});
        expect(known.length).toBeLessThanOrEqual(31);
        expect(known.every(date => date.startsWith(`${params.month}-`))).toBe(true);
        return mockMonthReply(params.month);
      }
    );

    // 32-day range spanning Aug, Sep, Oct (31/08 -> 01/10): MUST return all 32 days!
    const augOct = await loadCudyrFullReport('2026-08-31', '2026-10-01');
    expect(augOct.coverage).toHaveLength(32);
    expect(augOct.coverage[0]?.date).toBe('2026-08-31');
    expect(augOct.coverage[1]?.date).toBe('2026-09-01');
    expect(augOct.coverage[30]?.date).toBe('2026-09-30');
    expect(augOct.coverage[31]?.date).toBe('2026-10-01');

    // 30-day range spanning Jan, Feb, Mar (31/01 -> 01/03): MUST return all 30 days!
    const janMar = await loadCudyrFullReport('2026-01-31', '2026-03-01');
    expect(janMar.coverage).toHaveLength(30);
    expect(janMar.coverage.some(d => d.date === '2026-02-15')).toBe(true);

    // Cross-month cache entry MUST NOT pollute single-month getFullMonth('2026-09')!
    const cache = cudyrReportCache(loadCudyrReport, 'owner-guards:1', true);
    cache.put({
      ...augOct,
      from: '2026-09-01',
      to: '2026-10-02',
    });
    expect(cache.getFullMonth('2026-09')?.to).toBe('2026-09-30');
  });

  it('never copies narrow-range fullEvidenceLoaded onto a wider same-revision report in cache (R4-07)', () => {
    const cache = cudyrReportCache(loadCudyrReport, 'owner-guards:1', true);
    const fullMonthBase = makeFullMonthV3Dataset(1);
    const obsDay30 = {
      schemaVersion: 1 as const,
      id: 'obs-d30-only',
      eventKey: 'ev-d30',
      censusDate: '2026-09-30',
      attributionRule: 'hhr-night-v1' as const,
      firstCapturedAt: '2026-10-01T10:00:00Z',
      firstCapturedBy: 'n@example.com',
      lastVerifiedAt: '2026-10-01T10:00:00Z',
      firstCaptureRunId: 'r1',
      lastVerifiedRunId: 'r1',
      captureCensusDate: '2026-09-30',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: 'ep-30',
        sourceEvaluationId: 'src-30',
        source: 'gestion_camas' as const,
        recordedAt: '2026-09-30T22:00:00-05:00',
        category: 'C2',
      },
    };
    // 1. Store 1-day full-evidence entry (2026-09-30..2026-09-30) at rev 5 with 1 observation.
    cache.put({
      ...fullMonthBase,
      from: '2026-09-30',
      to: '2026-09-30',
      coverage: fullMonthBase.coverage.filter(d => d.date === '2026-09-30'),
      observations: [obsDay30],
      fullEvidenceLoaded: true,
    });
    // 2. Store full 30-day control entry (2026-09-01..2026-09-30) at the SAME rev 5 without full evidence!
    cache.put({
      ...fullMonthBase,
      from: '2026-09-01',
      to: '2026-09-30',
      observations: [],
      fullEvidenceLoaded: false,
    });
    const stored = cache.get('2026-09-01', '2026-09-30');
    expect(stored?.fullEvidenceLoaded).toBe(false);
    expect(stored?.observations).toEqual([]);
  });

  it('revalidates stale month parts in multi-month joins (R4-08) and after delayed local pending queue reads (R4-09)', async () => {
    const mkMonth = (month: string, rev: number, official = false) => {
      const [y, m] = month.split('-').map(Number);
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const days: Record<string, Record<string, unknown>> = {};
      const changedDays = [];
      for (let d = 1; d <= lastDay; d += 1) {
        const date = `${month}-${String(d).padStart(2, '0')}`;
        days[date] = {
          date,
          revision: rev,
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
          ...(official
            ? { approved: { approvedAt: '2026-10-05T18:00:00Z', approvedBy: 'Enf', reason: 'OK' } }
            : {}),
        };
        changedDays.push({
          date,
          revision: rev,
          fingerprint: 'a'.repeat(64),
          rows: [],
          coverage: { date, state: 'disponible', lastSyncedAt: '', runId: '' },
          archive: { date, state: 'complete', reason: 'OK' },
          exclusions: [],
          issues: [],
        });
      }
      return {
        policyVersion: 3 as const,
        state: 'ready' as const,
        month,
        revision: rev,
        reviewRevision: official ? 1 : 2,
        generatedAt: '2026-10-05T18:00:00Z',
        days,
        changedDays,
        removedDates: [],
        monthIssues: [],
        ...(official
          ? { official: { version: `off-v${rev}`, savedAt: '2026-10-05T18:00:00Z' } }
          : {}),
        evidence: { observations: [], captures: [], corrections: [], dischargeAudit: [] },
        readIncomplete: false,
      };
    };

    // R4-08: 30/09..01/10 query -> Sep finishes rev 11 (official), Oct waits while another consumer
    // caches Sep rev 12 (official withdrawn!). Combined result MUST reflect Sep rev 12 (no approval)!
    let resolveOct!: (v: unknown) => void;
    let sepCalls = 0;
    mocks.readProjection.mockImplementation(async (params: { month: string }) => {
      if (params.month === '2026-09') {
        sepCalls += 1;
        return sepCalls === 1 ? mkMonth('2026-09', 11, true) : mkMonth('2026-09', 12, false);
      }
      return new Promise(resolve => {
        resolveOct = resolve;
      });
    });

    const multiPromise = loadCudyrFullReport('2026-09-30', '2026-10-01');
    await waitFor(() => expect(resolveOct).toBeTypeOf('function'));
    // Concurrent consumer receives September rev 12 (official withdrawn) before October finishes!
    const freshSep = await loadCudyrFullReport('2026-09-01', '2026-09-30');
    expect(freshSep.monthRevision).toBe(12);
    expect(freshSep.officialSnapshot).toBeUndefined();

    resolveOct(mkMonth('2026-10', 1, false));
    const combined = await multiPromise;
    expect(combined.monthRevisions?.['2026-09']).toBe(12);
    expect(
      combined.coverage.find(d => d.date === '2026-09-30')?.reconstructionApproval
    ).toBeUndefined();

    // R4-09: Delayed `readPending()` on rev 11 while rev 12 enters cache -> MUST NOT return rev 11!
    cudyrReportCache(loadCudyrReport, 'owner-guards:1', true).clear();
    let resolvePending!: (v: Array<{ clinicalEpisodeId: string; dates: string[] }>) => void;
    vi.spyOn(cudyrReportLoaderPorts, 'readPending').mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolvePending = resolve;
        })
    );
    mocks.readProjection.mockReset();
    mocks.readProjection
      .mockResolvedValueOnce(mkMonth('2026-09', 11, false))
      .mockResolvedValueOnce(mkMonth('2026-09', 12, true));

    const pendingSlow = loadCudyrFullReport('2026-09-01', '2026-09-30');
    await waitFor(() => expect(resolvePending).toBeTypeOf('function'));
    // While rev 11 awaits IndexedDB `readPending`, rev 12 commits to cache!
    const rev12 = await loadCudyrFullReport('2026-09-01', '2026-09-30');
    expect(rev12.monthRevision).toBe(12);
    expect(rev12.officialSnapshot?.version).toBe('off-v12');

    resolvePending([{ clinicalEpisodeId: 'ep-x', dates: ['2026-09-30'] }]);
    const resolvedSlow = await pendingSlow;
    expect(resolvedSlow.monthRevision).toBe(12);
    expect(resolvedSlow.officialSnapshot?.version).toBe('off-v12');
    // Also verify cache.put directly rejects a stale localPendingApplied rev 11!
    const putStaleLocal = cudyrReportCache(loadCudyrReport, 'owner-guards:1', true).put({
      ...rev12,
      monthRevision: 11,
      localPendingApplied: true,
    });
    expect(putStaleLocal.accepted).toBe(false);
    expect(putStaleLocal.newerCached?.monthRevision).toBe(12);
  });

  it('keeps failed audit invalidated across control unchanged (R5-09), revalidates multi-month to fixed point (R5-10), preserves v2 over delayed v3 (R5-11), preserves narrow full & rev sort in cache (R5-14), isolates pending errors (R5-15), and preserves dayIssues on multi-month slices (R5-16)', async () => {
    const mkMonth = (
      month: string,
      rev: number,
      official = false,
      readIncomplete = false,
      withEvidence = true
    ) => {
      const [y, m] = month.split('-').map(Number);
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const days: Record<string, Record<string, unknown>> = {};
      const changedDays = [];
      for (let d = 1; d <= lastDay; d += 1) {
        const date = `${month}-${String(d).padStart(2, '0')}`;
        days[date] = {
          date,
          revision: rev,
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
          ...(official
            ? { approved: { approvedAt: '2026-10-05T18:00:00Z', approvedBy: 'Enf', reason: 'OK' } }
            : {}),
        };
        changedDays.push({
          date,
          revision: rev,
          fingerprint: 'a'.repeat(64),
          rows: [],
          coverage: { date, state: 'disponible', lastSyncedAt: '', runId: '' },
          archive: { date, state: 'complete', reason: 'OK' },
          exclusions: [],
          issues: [],
        });
      }
      return {
        policyVersion: 3 as const,
        state: 'ready' as const,
        month,
        revision: rev,
        reviewRevision: official ? 1 : 2,
        generatedAt: '2026-10-05T18:00:00Z',
        days,
        changedDays,
        removedDates: [],
        monthIssues: readIncomplete ? ['Evidencia de auditoría incompleta'] : [],
        ...(official
          ? { official: { version: `off-v${rev}`, savedAt: '2026-10-05T18:00:00Z' } }
          : {}),
        ...(withEvidence
          ? { evidence: { observations: [], captures: [], corrections: [], dischargeAudit: [] } }
          : {}),
        readIncomplete,
      };
    };

    const cache = cudyrReportCache(loadCudyrReport, 'owner-guards:1', true);

    // R5-09: full OK -> full incomplete same rev -> control unchanged -> MUST NOT restore fullEvidenceLoaded: true!
    mocks.readProjection
      .mockResolvedValueOnce(mkMonth('2026-09', 5, false, false, true))
      .mockResolvedValueOnce(mkMonth('2026-09', 5, false, true, true))
      .mockResolvedValueOnce({
        ...mkMonth('2026-09', 5, false, false, false),
        state: 'unchanged' as const,
        changedDays: [],
      });
    const fullOk = await loadCudyrFullReport('2026-09-01', '2026-09-30');
    expect(fullOk.fullEvidenceLoaded).toBe(true);
    const fullFail = await loadCudyrFullReport('2026-09-01', '2026-09-30');
    expect(fullFail.readIncomplete).toBe(true);
    const afterControlUnchanged = await loadCudyrReport('2026-09-01', '2026-09-30');
    expect(afterControlUnchanged.fullEvidenceLoaded).toBe(false);
    expect(cache.get('2026-09-01', '2026-09-15')?.fullEvidenceLoaded).toBe(false);

    // R5-10: During second revalidation of 30/09..01/10, Oct refetches asynchronously while Sep advances 11 -> 12!
    cache.clear();
    mocks.readProjection.mockReset();
    let resolvePending10!: (v: Array<{ clinicalEpisodeId: string; dates: string[] }>) => void;
    let resolveOctRefetch!: (v: unknown) => void;
    let octCallCount = 0;
    vi.spyOn(cudyrReportLoaderPorts, 'readPending').mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolvePending10 = resolve;
        })
    );
    mocks.readProjection.mockImplementation(async (params: { month: string; detail?: string }) => {
      if (params.month === '2026-09') return mkMonth('2026-09', 11, true, false, true);
      octCallCount += 1;
      if (octCallCount === 1) return mkMonth('2026-10', 1, false, false, true);
      return new Promise(resolve => {
        resolveOctRefetch = resolve;
      });
    });
    const multi10 = loadCudyrFullReport('2026-09-30', '2026-10-01');
    await waitFor(() => expect(resolvePending10).toBeTypeOf('function'));
    // Put Oct rev 2 WITHOUT full evidence into cache so Oct triggers async refetch after readPending!
    cache.put({
      ...makeFullMonthV3Dataset(1),
      from: '2026-10-01',
      to: '2026-10-31',
      monthRevision: 2,
      fullEvidenceLoaded: false,
      coverage: Array.from({ length: 31 }, (_, i) => ({
        date: `2026-10-${String(i + 1).padStart(2, '0')}`,
        state: 'disponible' as const,
        lastSyncedAt: '',
        runId: '',
      })),
    });
    resolvePending10([]);
    await waitFor(() => expect(resolveOctRefetch).toBeTypeOf('function'));
    // While Oct's async refetch is in flight, Sep advances from rev 11 (official) to rev 12 (withdrawn)!
    cache.put({
      ...makeFullMonthV3Dataset(2),
      from: '2026-09-01',
      to: '2026-09-30',
      monthRevision: 12,
      fullEvidenceLoaded: true,
      officialSnapshot: undefined,
    });
    resolveOctRefetch(mkMonth('2026-10', 2, false, false, true));
    const res10 = await multi10;
    expect(res10.monthRevisions?.['2026-09']).toBe(12);
    expect(
      res10.coverage.find(d => d.date === '2026-09-30')?.reconstructionApproval
    ).toBeUndefined();

    // R5-11: Delayed v3 official response MUST NOT displace a valid v2 official report stored concurrently!
    cache.clear();
    mocks.readProjection.mockReset();
    let resolveDelayedV3!: (v: unknown) => void;
    mocks.readProjection.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveDelayedV3 = resolve;
        })
    );
    const delayedV3Promise = loadCudyrReport('2026-09-01', '2026-09-30');
    await waitFor(() => expect(resolveDelayedV3).toBeTypeOf('function'));
    // Concurrent valid Policy v2 official report commits to shared cache!
    cache.put({
      ...makeFullMonthV3Dataset(1),
      policyVersion: 2,
      monthRevision: undefined,
      officialSnapshot: { version: 'v2-official-hash', savedAt: '2026-10-06T00:00:00Z' },
    });
    resolveDelayedV3(mkMonth('2026-09', 9, true, false, false));
    const res11 = await delayedV3Promise;
    expect(res11.policyVersion).toBe(2);
    expect(res11.officialSnapshot?.version).toBe('v2-official-hash');
    expect(cache.getFullMonth('2026-09')?.policyVersion).toBe(2);

    // R5-14: Narrow full entry survives wider control put at same revision; get() sorts by revision before loadedAt!
    cache.clear();
    const base14 = makeFullMonthV3Dataset(1);
    cache.put({
      ...base14,
      from: '2026-09-01',
      to: '2026-09-01',
      coverage: base14.coverage.filter(d => d.date === '2026-09-01'),
      monthRevision: 5,
      fullEvidenceLoaded: true,
      loadedAt: '2026-10-05T18:00:00Z',
    });
    cache.put({
      ...base14,
      from: '2026-09-01',
      to: '2026-09-30',
      monthRevision: 5,
      fullEvidenceLoaded: false,
      loadedAt: '2026-10-05T18:05:00Z',
    });
    expect(cache.get('2026-09-01', '2026-09-01')?.fullEvidenceLoaded).toBe(true);

    // R5-15: readPending failure after newer rev 12 enters cache still returns rev 12 (not stale rev 11)!
    cache.clear();
    mocks.readProjection.mockReset();
    let rejectPending15!: (err: Error) => void;
    vi.spyOn(cudyrReportLoaderPorts, 'readPending').mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectPending15 = reject;
        })
    );
    mocks.readProjection.mockResolvedValueOnce(mkMonth('2026-09', 11, false, false, false));
    const p15 = loadCudyrReport('2026-09-01', '2026-09-30');
    await waitFor(() => expect(rejectPending15).toBeTypeOf('function'));
    cache.put({ ...makeFullMonthV3Dataset(2), monthRevision: 12, fullEvidenceLoaded: false });
    rejectPending15(new Error('IDB offline error'));
    const res15 = await p15;
    expect(res15.monthRevision).toBe(12);
    expect(res15.readIncomplete).toBe(true);
    expect(res15.issues.some(i => i.includes('Pendientes de este dispositivo'))).toBe(true);

    // R5-16: Multi-month combines preserve dayIssues so slicing 30/09..01/10 -> 01/10 drops 30/09 pending alert!
    cache.clear();
    mocks.readProjection.mockReset();
    vi.spyOn(cudyrReportLoaderPorts, 'readPending').mockResolvedValueOnce([
      { clinicalEpisodeId: 'ep-unmatched-sep30', dates: ['2026-09-30'] },
    ]);
    mocks.readProjection
      .mockResolvedValueOnce(mkMonth('2026-09', 1, false, false, false))
      .mockResolvedValueOnce(mkMonth('2026-10', 1, false, false, false));
    const multi16 = await loadCudyrReport('2026-09-30', '2026-10-01');
    expect(multi16.issues.some(i => i.includes('Guardado pendiente'))).toBe(true);
    const octOnly16 = sliceCudyrReportDataset(multi16, '2026-10-01', '2026-10-01');
    expect(octOnly16.issues).toEqual([]);
    const sepOnly16 = sliceCudyrReportDataset(multi16, '2026-09-30', '2026-09-30');
    expect(sepOnly16.issues.some(i => i.includes('Guardado pendiente'))).toBe(true);
  });

  it('re-checks local offline pending queue right before confirming official approval and binds v3 reviewRevision (P1-G, P1-J)', async () => {
    const onApproved = vi.fn();
    render(<CudyrCensusApprovalButton data={makeFullMonthV3Dataset(3)} onApproved={onApproved} />);

    // Open approval panel while local queue is still empty.
    fireEvent.click(screen.getByRole('button', { name: 'Aprobar censo reconstruido' }));

    // A local offline pending item enters the queue BEFORE the user clicks Confirm!
    mocks.readPending.mockResolvedValueOnce([
      { clinicalEpisodeId: 'ep-offline-late', dates: ['2026-09-15'] },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar cierre oficial' }));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/guardados CUDYR pendientes/i)
    );
    expect(mocks.approve).not.toHaveBeenCalled();
    expect(onApproved).not.toHaveBeenCalled();

    // Queue read failure also blocks approval fail-closed!
    mocks.readPending.mockRejectedValueOnce(new Error('IndexedDB unavailable'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar cierre oficial' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/no se pudo verificar la cola local/i)
    );
    expect(mocks.approve).not.toHaveBeenCalled();

    // Once queue drains cleanly, approval submits bound to the exact viewed `reviewRevision: 3` (no fresh context read!).
    mocks.readPending.mockResolvedValueOnce([]);
    mocks.approve.mockResolvedValueOnce({ persisted: true, revision: 4 });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar cierre oficial' }));
    await waitFor(() => expect(onApproved).toHaveBeenCalledTimes(1));
    expect(mocks.loadContexts).not.toHaveBeenCalled();
    expect(mocks.approve).toHaveBeenCalledWith(
      expect.objectContaining({
        month: '2026-09',
        expectedRevision: 3,
        expectedMonthRevision: 5,
        policyVersion: 3,
      }),
      expect.any(Object)
    );
  });

  it('blocks in-flight control audit resurrection (R6-09), guards reverse v2/v3 race (R6-10), restores seq from sessionStorage (R6-11), fails closed on unconverged multi-month refresh (R6-12), promotes v2 in useCudyrReport pending race (R6-13), and protects official months in multi-month pending overlay (R6-16)', async () => {
    const mkMonth = (
      month: string,
      rev: number,
      official: boolean,
      readIncomplete: boolean,
      withEvidence: boolean,
      generatedAt = '2026-10-05T18:00:00Z'
    ) => {
      const lastDay = month === '2026-09' ? 30 : 31;
      const days: Record<string, unknown> = {};
      const changedDays: Array<Record<string, unknown>> = [];
      for (let i = 1; i <= lastDay; i += 1) {
        const d = `${month}-${String(i).padStart(2, '0')}`;
        days[d] = {
          date: d,
          revision: rev,
          fingerprint: `fp-${month}-${rev}-${i}`,
          state: 'conforme',
          archiveState: 'complete',
          censusAccepted: true,
          approvable: true,
          needsEloisa: false,
          eligible: 1,
          categorized: 1,
          review: 0,
          excluded: 0,
        };
        changedDays.push({
          date: d,
          revision: rev,
          fingerprint: `fp-${month}-${rev}-${i}`,
          rows: [
            {
              key: `${d}:ep-shared:cama`,
              date: d,
              bedId: 'R1',
              bedName: 'R1',
              patientName: 'Paciente R6',
              rut: '11.111.111-1',
              clinicalEpisodeId: 'ep-shared',
              modality: 'hospitalizacion',
              group: 'media',
              eligibility: 'elegible',
              eligibilityReason: 'OK',
              cudyrStatus: 'registrado',
              evaluation: { category: 'C2', source: 'gestion_camas' },
              evaluationCount: 1,
              captureId: 'c1',
              captureActor: 'Enf',
              sourceRunId: 'r1',
              lastCaptureAt: '',
              lastPersistedAt: '',
              dailyCudyrSavedAt: '',
              dailyCudyrSavedBy: '',
              movements: [],
              warnings: [],
            },
          ],
          coverage: {
            date: d,
            state: 'disponible',
            lastSyncedAt: '',
            runId: '',
            ...(official
              ? {
                  reconstructionApproval: {
                    approvedAt: '2026-10-05T18:00:00Z',
                    approvedBy: 'Admin',
                    reason: 'OK',
                  },
                }
              : {}),
          },
          archive: { date: d, state: 'complete', reason: 'OK' },
          exclusions: [],
          issues: [],
        });
      }
      return {
        policyVersion: 3 as const,
        state: 'ready' as const,
        month,
        revision: rev,
        reviewRevision: official ? 1 : 2,
        generatedAt,
        days,
        changedDays,
        removedDates: [],
        monthIssues: readIncomplete ? ['Evidencia incompleta'] : [],
        ...(official ? { official: { version: `off-v${rev}`, savedAt: generatedAt } } : {}),
        ...(withEvidence
          ? { evidence: { observations: [], captures: [], corrections: [], dischargeAudit: [] } }
          : {}),
        readIncomplete,
      };
    };

    const cache = cudyrReportCache(loadCudyrReport, 'owner-guards:1', true);

    // R6-09: Load full r5 OK -> start control (suspended) -> run full r5 incomplete -> resolve control unchanged!
    let resolveControl09!: (v: unknown) => void;
    mocks.readProjection
      .mockResolvedValueOnce(mkMonth('2026-09', 5, false, false, true))
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveControl09 = resolve;
          })
      )
      .mockResolvedValueOnce(mkMonth('2026-09', 5, false, true, true));

    const firstFull09 = await loadCudyrFullReport('2026-09-01', '2026-09-30');
    expect(firstFull09.fullEvidenceLoaded).toBe(true);
    const pendingControl09 = loadCudyrReport('2026-09-01', '2026-09-30');
    await waitFor(() => expect(resolveControl09).toBeTypeOf('function'));
    const failedFull09 = await loadCudyrFullReport('2026-09-01', '2026-09-30');
    expect(failedFull09.readIncomplete).toBe(true);
    resolveControl09({
      ...mkMonth('2026-09', 5, false, false, false),
      state: 'unchanged' as const,
      changedDays: [],
    });
    const afterControl09 = await pendingControl09;
    expect(afterControl09.fullEvidenceLoaded).toBe(false);
    expect(cache.getFullMonth('2026-09')?.fullEvidenceLoaded).toBe(false);

    // R6-10: Reverse v2/v3 race — suspend old v2 (04/10), complete newer v3 r10 (05/10), then release old v2!
    cache.clear();
    mocks.readProjection.mockReset();
    const v2Dataset10 = {
      ...makeFullMonthV3Dataset(1),
      policyVersion: undefined,
      monthRevision: undefined,
      generatedAt: '2026-10-04T18:00:00.000Z',
      coverage: Array.from({ length: 30 }, (_, i) => ({
        date: `2026-09-${String(i + 1).padStart(2, '0')}`,
        state: 'disponible' as const,
        lastSyncedAt: '',
        runId: '',
        reconstructionApproval: {
          approvedAt: '2026-10-04T18:00:00.000Z',
          approvedBy: 'Admin',
          reason: 'Cierre v2',
        },
      })),
    };
    const v2Packed10 = gzipSync(Buffer.from(JSON.stringify(v2Dataset10), 'utf8')).toString(
      'base64'
    );
    const v2SourceVer10 = 'sv-r610';
    const v2Version10 = createHash('sha256')
      .update(JSON.stringify([v2SourceVer10, JSON.parse(JSON.stringify(v2Dataset10))]))
      .digest('hex');
    let resolveDelayedV2!: (v: unknown) => void;
    mocks.readProjection
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveDelayedV2 = resolve;
          })
      )
      .mockResolvedValueOnce(
        mkMonth('2026-09', 10, false, false, false, '2026-10-05T18:00:00.000Z')
      );
    const v2Promise10 = loadCudyrReport('2026-09-01', '2026-09-30');
    await waitFor(() => expect(resolveDelayedV2).toBeTypeOf('function'));
    const v3Win10 = await loadCudyrReport('2026-09-01', '2026-09-30');
    expect(v3Win10.policyVersion).toBe(3);
    expect(v3Win10.monthRevision).toBe(10);
    resolveDelayedV2({
      policyVersion: 2 as const,
      official: {
        state: 'ready' as const,
        sourceVersion: v2SourceVer10,
        version: v2Version10,
        savedAt: '2026-10-04T18:00:00.000Z',
        report: v2Packed10,
      },
    });
    const delayedRes10 = await v2Promise10;
    // Delayed v2 MUST NOT overwrite newer v3 r10 in return value or cache!
    expect(delayedRes10.policyVersion).toBe(3);
    expect(delayedRes10.monthRevision).toBe(10);
    expect(cache.getFullMonth('2026-09')?.policyVersion).toBe(3);
    expect(cache.getFullMonth('2026-09')?.monthRevision).toBe(10);

    // R6-11: Restoring v2 from sessionStorage initializes seq >= storedSeq so post-requireVerification v3 is accepted!
    const freshOwnerA = {};
    const freshOwnerB = {};
    sessionStorage.clear();
    const cacheA = cudyrReportCache(freshOwnerA, 'owner-guards:1', true);
    cacheA.put({
      ...makeFullMonthV3Dataset(1),
      policyVersion: 2,
      monthRevision: undefined,
      officialSnapshot: { version: 'v2-restored', savedAt: '2026-10-04T18:00:00.000Z' },
      generatedAt: '2026-10-04T18:00:00.000Z',
    });
    const cacheB = cudyrReportCache(freshOwnerB, 'owner-guards:1', true);
    cacheB.requireVerification();
    const startAfterRestore = cacheB.currentSeq();
    const putV3AfterRestore = cacheB.put(
      {
        ...makeFullMonthV3Dataset(2),
        policyVersion: 3,
        monthRevision: 10,
        officialSnapshot: undefined,
        generatedAt: '2026-10-05T18:00:00.000Z',
      },
      { startedAtSeq: startAfterRestore }
    );
    expect(putV3AfterRestore.accepted).toBe(true);
    expect(cacheB.getFullMonth('2026-09')?.policyVersion).toBe(3);
    expect(cacheB.getFullMonth('2026-09')?.monthRevision).toBe(10);

    // R6-12: Alternating advances across all 3 multi-month revalidation passes MUST fail closed (`readIncomplete: true`)!
    cache.clear();
    mocks.readProjection.mockReset();
    let sepRev12 = 1;
    let octRev12 = 1;
    mocks.readProjection.mockImplementation(async (params: { month: string }) => {
      if (params.month === '2026-09') {
        const cur = sepRev12;
        sepRev12 += 1;
        // Advance October in cache without fullEvidence while September refreshes!
        cache.put({
          ...makeFullMonthV3Dataset(1),
          from: '2026-10-01',
          to: '2026-10-31',
          monthRevision: octRev12 + 1,
          fullEvidenceLoaded: false,
          coverage: Array.from({ length: 31 }, (_, i) => ({
            date: `2026-10-${String(i + 1).padStart(2, '0')}`,
            state: 'disponible' as const,
            lastSyncedAt: '',
            runId: '',
          })),
        });
        return mkMonth('2026-09', cur, false, false, true);
      }
      octRev12 += 1;
      const curOct = octRev12;
      cache.put({
        ...makeFullMonthV3Dataset(1),
        from: '2026-09-01',
        to: '2026-09-30',
        monthRevision: sepRev12 + 1,
        fullEvidenceLoaded: false,
      });
      return mkMonth('2026-10', curOct, false, false, true);
    });
    const res12 = await loadCudyrFullReport('2026-09-30', '2026-10-01');
    expect(res12.readIncomplete).toBe(true);
    expect(res12.fullEvidenceLoaded).toBe(false);

    // R6-13: In `useCudyrReport`, reuse cached v3 r5, suspend readPending, publish v2 in cache -> React MUST adopt v2!
    cache.clear();
    mocks.readProjection.mockReset();
    const nowIso13 = new Date().toISOString();
    // The hook compares against the hospital calendar day, which differs from the UTC date
    // between 19:00 and midnight on the island.
    const todayClinical13 = getClinicalCalendarDateISO(new Date(nowIso13));
    const cachedV3For13: CudyrReportDataset & { readStartedAt?: string } = {
      ...makeFullMonthV3Dataset(1),
      policyVersion: 3,
      monthRevision: 5,
      officialSnapshot: undefined,
      loadedAt: nowIso13,
      readStartedAt: nowIso13,
    };
    cache.put(cachedV3For13);
    let resolvePending13!: (v: Array<{ clinicalEpisodeId: string; dates: string[] }>) => void;
    mocks.readPending.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolvePending13 = resolve;
        })
    );
    const { result: hook13 } = renderHook(() =>
      useCudyrReport('2026-09-30', loadCudyrReport, undefined, false, {
        day: todayClinical13,
        firstSyncAt: '',
      })
    );
    await waitFor(() => expect(resolvePending13).toBeTypeOf('function'));
    cache.put({
      ...makeFullMonthV3Dataset(1),
      policyVersion: 2,
      monthRevision: undefined,
      officialSnapshot: { version: 'v2-race-13', savedAt: '2026-10-05T20:00:00.000Z' },
      loadedAt: nowIso13,
    });
    resolvePending13([{ clinicalEpisodeId: 'ep-shared', dates: ['2026-09-30'] }]);
    await waitFor(() => expect(hook13.current.data?.policyVersion).toBe(2));
    expect(hook13.current.data?.officialSnapshot?.version).toBe('v2-race-13');
    expect(hook13.current.data?.localPendingApplied).not.toBe(true);

    // R6-16: Official September (2026-09-30) + open October (2026-10-01) with local pending on BOTH -> Sep 30 stays registrado/complete!
    cache.clear();
    mocks.readProjection.mockReset();
    vi.spyOn(cudyrReportLoaderPorts, 'readPending').mockResolvedValueOnce([
      { clinicalEpisodeId: 'ep-shared', dates: ['2026-09-30', '2026-10-01'] },
    ]);
    mocks.readProjection
      .mockResolvedValueOnce(mkMonth('2026-09', 8, true, false, false))
      .mockResolvedValueOnce(mkMonth('2026-10', 2, false, false, false));
    const res16 = await loadCudyrReport('2026-09-30', '2026-10-01');
    const sep30Row = res16.rows.find(r => r.date === '2026-09-30');
    const oct01Row = res16.rows.find(r => r.date === '2026-10-01');
    expect(sep30Row?.cudyrStatus).toBe('registrado');
    expect(res16.dayStatuses?.['2026-09-30']?.archiveState).toBe('complete');
    expect(oct01Row?.cudyrStatus).toBe('guardado_pendiente');
    expect(res16.dayStatuses?.['2026-10-01']?.archiveState).toBe('pending');
  });

  it('catches audit failure during suspended readPending (R7-09), replaces withdrawn v2 in multi-month pending race (R7-10), keeps concurrency guards across requireVerification (R7-11), rejects out-of-order older v2 (R7-12), invalidates middle-month multi-month cache (R7-13), and skips readPending failure for fully official multi-month ranges (R7-14)', async () => {
    const mkMonth = (
      month: string,
      rev: number,
      official: boolean,
      readIncomplete: boolean,
      withEvidence: boolean,
      generatedAt = '2026-10-05T18:00:00Z'
    ) => {
      const lastDay = month === '2026-09' ? 30 : 31;
      const days: Record<string, unknown> = {};
      const changedDays: Array<Record<string, unknown>> = [];
      for (let i = 1; i <= lastDay; i += 1) {
        const d = `${month}-${String(i).padStart(2, '0')}`;
        days[d] = {
          date: d,
          revision: rev,
          fingerprint: `fp-${month}-${rev}-${i}`,
          state: 'conforme',
          archiveState: 'complete',
          censusAccepted: true,
          approvable: true,
          needsEloisa: false,
          eligible: 1,
          categorized: 1,
          review: 0,
          excluded: 0,
        };
        changedDays.push({
          date: d,
          revision: rev,
          fingerprint: `fp-${month}-${rev}-${i}`,
          rows: [
            {
              key: `${d}:ep-r7:cama`,
              date: d,
              bedId: 'R1',
              bedName: 'R1',
              patientName: 'Paciente R7',
              rut: '11.111.111-1',
              clinicalEpisodeId: 'ep-r7',
              modality: 'hospitalizacion',
              group: 'media',
              eligibility: 'elegible',
              eligibilityReason: 'OK',
              cudyrStatus: 'registrado',
              evaluation: { category: 'C2', source: 'gestion_camas' },
              evaluationCount: 1,
              captureId: 'c1',
              captureActor: 'Enf',
              sourceRunId: 'r1',
              lastCaptureAt: '',
              lastPersistedAt: '',
              dailyCudyrSavedAt: '',
              dailyCudyrSavedBy: '',
              movements: [],
              warnings: [],
            },
          ],
          coverage: {
            date: d,
            state: 'disponible',
            lastSyncedAt: '',
            runId: '',
            ...(official
              ? {
                  reconstructionApproval: {
                    approvedAt: generatedAt,
                    approvedBy: 'Admin',
                    reason: 'OK',
                  },
                }
              : {}),
          },
          archive: { date: d, state: 'complete', reason: 'OK' },
          exclusions: [],
          issues: [],
        });
      }
      return {
        policyVersion: 3 as const,
        state: 'ready' as const,
        month,
        revision: rev,
        reviewRevision: official ? 1 : 2,
        generatedAt,
        days,
        changedDays,
        removedDates: [],
        monthIssues: readIncomplete ? ['Evidencia incompleta'] : [],
        ...(official ? { official: { version: `off-v${rev}`, savedAt: generatedAt } } : {}),
        ...(withEvidence
          ? { evidence: { observations: [], captures: [], corrections: [], dischargeAudit: [] } }
          : {}),
        readIncomplete,
      };
    };

    const mkV2Reply = (month: string, savedAt: string, sourceVersion: string) => {
      const lastDay = month === '2026-09' ? 30 : 31;
      const ds = {
        ...makeFullMonthV3Dataset(1),
        from: `${month}-01`,
        to: `${month}-${String(lastDay).padStart(2, '0')}`,
        policyVersion: undefined,
        monthRevision: undefined,
        generatedAt: savedAt,
        coverage: Array.from({ length: lastDay }, (_, i) => ({
          date: `${month}-${String(i + 1).padStart(2, '0')}`,
          state: 'disponible' as const,
          lastSyncedAt: '',
          runId: '',
          reconstructionApproval: { approvedAt: savedAt, approvedBy: 'Admin', reason: 'Oficial' },
        })),
      };
      const packed = gzipSync(Buffer.from(JSON.stringify(ds), 'utf8')).toString('base64');
      const version = createHash('sha256')
        .update(JSON.stringify([sourceVersion, JSON.parse(JSON.stringify(ds))]))
        .digest('hex');
      return {
        policyVersion: 2 as const,
        official: { state: 'ready' as const, sourceVersion, version, savedAt, report: packed },
      };
    };

    const cache = cudyrReportCache(loadCudyrReport, 'owner-guards:1', true);

    // R7-09: Suspend readPending after full r5 -> run another full r5 incomplete -> release first readPending -> MUST return fullEvidenceLoaded: false, readIncomplete: true!
    cache.clear();
    mocks.readProjection.mockReset();
    let resolvePending09!: (v: Array<{ clinicalEpisodeId: string; dates: string[] }>) => void;
    vi.spyOn(cudyrReportLoaderPorts, 'readPending')
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolvePending09 = resolve;
          })
      )
      .mockResolvedValueOnce([]);
    mocks.readProjection
      .mockResolvedValueOnce(mkMonth('2026-09', 5, false, false, true))
      .mockResolvedValueOnce(mkMonth('2026-09', 5, false, true, true));
    const pFirst09 = loadCudyrFullReport('2026-09-01', '2026-09-30');
    await waitFor(() => expect(resolvePending09).toBeTypeOf('function'));
    const failed09 = await loadCudyrFullReport('2026-09-01', '2026-09-30');
    expect(failed09.readIncomplete).toBe(true);
    resolvePending09([]);
    const first09 = await pFirst09;
    expect(first09.fullEvidenceLoaded).toBe(false);
    expect(first09.readIncomplete).toBe(true);

    // R7-10: Start 30/09..01/10 with Sep official v2 -> suspend pending -> Sep withdraws official & commits v3 r10 -> combined MUST replace Sep with v3 r10 and apply pending!
    cache.clear();
    mocks.readProjection.mockReset();
    let resolvePending10!: (v: Array<{ clinicalEpisodeId: string; dates: string[] }>) => void;
    vi.spyOn(cudyrReportLoaderPorts, 'readPending')
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolvePending10 = resolve;
          })
      )
      .mockResolvedValueOnce([]);
    mocks.readProjection
      .mockResolvedValueOnce(mkV2Reply('2026-09', '2026-10-04T18:00:00.000Z', 'sv-sep-10'))
      .mockResolvedValueOnce(mkMonth('2026-10', 1, false, false, false))
      .mockResolvedValueOnce(
        mkMonth('2026-09', 10, false, false, false, '2026-10-05T18:00:00.000Z')
      );
    const multi10 = loadCudyrReport('2026-09-30', '2026-10-01');
    await waitFor(() => expect(resolvePending10).toBeTypeOf('function'));
    cache.requireVerification();
    const sepV3 = await loadCudyrReport('2026-09-01', '2026-09-30');
    expect(sepV3.policyVersion).toBe(3);
    expect(sepV3.monthRevision).toBe(10);
    resolvePending10([{ clinicalEpisodeId: 'ep-r7', dates: ['2026-09-30'] }]);
    const res10 = await multi10;
    expect(res10.officialMonths).toBeUndefined();
    expect(res10.rows.find(r => r.date === '2026-09-30')?.cudyrStatus).toBe('guardado_pendiente');

    // R7-11 & R17-02: Concurrency guard MUST hold even if `requireVerification()` runs between v3
    // win and delayed v2 release — triggering a fresh authoritative read instead of promoting stale v3!
    cache.clear();
    mocks.readProjection.mockReset();
    let resolveOldV2!: (v: unknown) => void;
    mocks.readProjection
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveOldV2 = resolve;
          })
      )
      .mockResolvedValueOnce(
        mkMonth('2026-09', 10, false, false, false, '2026-10-05T18:00:00.000Z')
      )
      .mockResolvedValueOnce(
        mkMonth('2026-09', 10, false, false, false, '2026-10-05T18:00:00.000Z')
      );
    const pOldV2 = loadCudyrReport('2026-09-01', '2026-09-30');
    await waitFor(() => expect(resolveOldV2).toBeTypeOf('function'));
    await loadCudyrReport('2026-09-01', '2026-09-30');
    cache.requireVerification();
    resolveOldV2(mkV2Reply('2026-09', '2026-10-04T18:00:00.000Z', 'sv-old-11'));
    const res11 = await pOldV2;
    expect(res11.policyVersion).toBe(3);
    expect(cache.getFullMonth('2026-09')?.policyVersion).toBe(3);

    // R7-12: Out-of-order v2 official replies (05/11 first, then 03/11) MUST NOT regress to 03/11!
    cache.clear();
    mocks.readProjection.mockReset();
    const replyNov05 = mkV2Reply('2026-09', '2026-11-05T18:00:00.000Z', 'sv-nov05');
    const replyNov03 = mkV2Reply('2026-09', '2026-11-03T18:00:00.000Z', 'sv-nov03');
    mocks.readProjection.mockResolvedValueOnce(replyNov05).mockResolvedValueOnce(replyNov03);
    const first12 = await loadCudyrReport('2026-09-01', '2026-09-30');
    const second12 = await loadCudyrReport('2026-09-01', '2026-09-30');
    expect(first12.officialSnapshot?.savedAt).toBe('2026-11-05T18:00:00.000Z');
    expect(second12.officialSnapshot?.savedAt).toBe('2026-11-05T18:00:00.000Z');
    expect(cache.getFullMonth('2026-09')?.officialSnapshot?.savedAt).toBe(
      '2026-11-05T18:00:00.000Z'
    );

    // R7-13: Middle month audit failure invalidates cached 3-month range 2026-08-31..2026-10-01 (even after sessionStorage reload)!
    sessionStorage.clear();
    const owner13a = {};
    const owner13b = {};
    const cache13a = cudyrReportCache(owner13a, 'owner-guards:1', true);
    cache13a.put({
      ...makeFullMonthV3Dataset(1),
      from: '2026-08-31',
      to: '2026-10-01',
      fullEvidenceLoaded: true,
      coverage: [
        { date: '2026-08-31', state: 'disponible', lastSyncedAt: '', runId: '' },
        { date: '2026-09-15', state: 'disponible', lastSyncedAt: '', runId: '' },
        { date: '2026-10-01', state: 'disponible', lastSyncedAt: '', runId: '' },
      ],
    });
    cache13a.invalidateFullEvidence('2026-09');
    expect(cache13a.get('2026-08-31', '2026-10-01')?.fullEvidenceLoaded).toBe(false);
    const cache13b = cudyrReportCache(owner13b, 'owner-guards:1', true);
    expect(cache13b.get('2026-08-31', '2026-10-01')?.fullEvidenceLoaded).toBe(false);

    // R7-14: Two completely official months combined MUST NOT fail when `readPending()` throws!
    cache.clear();
    mocks.readProjection.mockReset();
    vi.spyOn(cudyrReportLoaderPorts, 'readPending').mockRejectedValueOnce(new Error('IDB down'));
    mocks.readProjection
      .mockResolvedValueOnce(mkMonth('2026-09', 8, true, false, false))
      .mockResolvedValueOnce(mkMonth('2026-10', 8, true, false, false));
    const res14 = await loadCudyrReport('2026-09-30', '2026-10-01');
    expect(res14.readIncomplete).toBe(false);
    expect(res14.issues).toEqual([]);

    // R8-07: Cached v2 official -> requireVerification() -> server responds v3 r10 readIncomplete: true!
    // MUST evict stale v2, return v3 readIncomplete: true, and keep real useCudyrReport unverified!
    cache.clear();
    mocks.readProjection.mockReset();
    const v2Reply07 = mkV2Reply('2026-09', '2026-10-04T18:00:00.000Z', 'sv-r807');
    const v3Inc07 = mkMonth('2026-09', 10, false, true, false, '2026-10-05T18:00:00.000Z');
    mocks.readProjection.mockResolvedValueOnce(v2Reply07).mockResolvedValueOnce(v3Inc07);
    const { result: hook07 } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrReport));
    await waitFor(() => expect(hook07.current.data?.policyVersion).toBe(2));
    cache.requireVerification();
    await act(async () => {
      await hook07.current.load('2026-09-01', '2026-09-30');
    });
    await waitFor(() => expect(hook07.current.busy).toBe(false));
    await waitFor(() => expect(hook07.current.data?.policyVersion).toBe(3));
    expect(hook07.current.data?.readIncomplete).toBe(true);
    expect(hook07.current.error).toBeTruthy();
    expect(
      cudyrReportIsVerified(hook07.current.data, hook07.current.busy, hook07.current.error)
    ).toBe(false);

    // R8-08: Suspend readPending after full v3 r5 in Hook 1 -> Hook 2 hits `functions/data-loss` ->
    // release Hook 1's readPending -> Hook 1 MUST downgrade to fullEvidenceLoaded: false, unverified, with error!
    const fullCache08 = cudyrReportCache(loadCudyrFullReport, 'owner-guards:1', true);
    fullCache08.clear();
    mocks.readProjection.mockReset();
    let resolvePending08!: (v: Array<{ clinicalEpisodeId: string; dates: string[] }>) => void;
    vi.spyOn(cudyrReportLoaderPorts, 'readPending')
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolvePending08 = resolve;
          })
      )
      .mockResolvedValue([]);
    mocks.readProjection
      .mockResolvedValueOnce(mkMonth('2026-09', 5, false, false, true))
      .mockRejectedValueOnce(
        Object.assign(new Error('Corrupt conforme day'), { code: 'functions/data-loss' })
      );
    const { result: hook08a } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
    await waitFor(() => expect(resolvePending08).toBeTypeOf('function'));
    const { result: hook08b } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
    await waitFor(() => expect(hook08b.current.error).toBeTruthy());
    resolvePending08([]);
    await waitFor(() => expect(hook08a.current.busy).toBe(false));
    expect(hook08a.current.data?.fullEvidenceLoaded).toBe(false);
    expect(hook08a.current.data?.readIncomplete).toBe(true);
    expect(hook08a.current.error).toBeTruthy();
    expect(
      cudyrReportIsVerified(hook08a.current.data, hook08a.current.busy, hook08a.current.error)
    ).toBe(false);

    // R8-09a: useCudyrReport + loadCudyrFullReport MUST load valid Policy v2 official without self-rejection!
    fullCache08.clear();
    mocks.readProjection.mockReset();
    mocks.readProjection.mockResolvedValueOnce(
      mkV2Reply('2026-09', '2026-10-04T18:00:00.000Z', 'sv-r809a')
    );
    const { result: hook09a } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
    await waitFor(() => expect(hook09a.current.busy).toBe(false));
    expect(hook09a.current.error).toBe('');
    expect(hook09a.current.data?.policyVersion).toBe(2);
    expect(
      cudyrReportIsVerified(hook09a.current.data, hook09a.current.busy, hook09a.current.error)
    ).toBe(true);

    // R8-09b: useCudyrReport + loadCudyrFullReport querying 30/09..01/10 with official Sep v3 MUST keep range & zero error!
    cache.clear();
    fullCache08.clear();
    mocks.readProjection.mockReset();
    mocks.readProjection.mockImplementation(async (params: { month: string }) =>
      params.month === '2026-09'
        ? mkMonth('2026-09', 8, true, false, true)
        : mkMonth('2026-10', 2, false, false, true)
    );
    const { result: hook09b } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
    await waitFor(() => expect(hook09b.current.busy).toBe(false));
    await act(async () => {
      await hook09b.current.load('2026-09-30', '2026-10-01');
    });
    await waitFor(() => expect(hook09b.current.busy).toBe(false));
    expect(hook09b.current.error).toBe('');
    expect(hook09b.current.data?.from).toBe('2026-09-30');
    expect(hook09b.current.data?.to).toBe('2026-10-01');
    expect(
      cudyrReportIsVerified(hook09b.current.data, hook09b.current.busy, hook09b.current.error)
    ).toBe(true);

    // R8-10a: Simultaneous v2 reads resolving 03/11 FIRST then 05/11 SECOND MUST converge to 05/11!
    cache.clear();
    mocks.readProjection.mockReset();
    let resolveV2First!: (v: unknown) => void;
    let resolveV2Second!: (v: unknown) => void;
    mocks.readProjection
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveV2First = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveV2Second = resolve;
          })
      );
    const p10a1 = loadCudyrReport('2026-09-01', '2026-09-30');
    const p10a2 = loadCudyrReport('2026-09-01', '2026-09-30');
    await waitFor(() => expect(resolveV2First).toBeTypeOf('function'));
    await waitFor(() => expect(resolveV2Second).toBeTypeOf('function'));
    resolveV2First(mkV2Reply('2026-09', '2026-11-03T18:00:00.000Z', 'sv-r810-03'));
    const r10a1 = await p10a1;
    expect(r10a1.officialSnapshot?.savedAt).toBe('2026-11-03T18:00:00.000Z');
    resolveV2Second(mkV2Reply('2026-09', '2026-11-05T18:00:00.000Z', 'sv-r810-05'));
    const r10a2 = await p10a2;
    expect(r10a2.officialSnapshot?.savedAt).toBe('2026-11-05T18:00:00.000Z');
    expect(cache.getFullMonth('2026-09')?.officialSnapshot?.savedAt).toBe(
      '2026-11-05T18:00:00.000Z'
    );

    // R8-10b: Stored v2 05/11 -> requireVerification() -> receive 03/11 MUST NOT regress to 03/11!
    cache.requireVerification();
    mocks.readProjection.mockReset();
    mocks.readProjection.mockResolvedValueOnce(
      mkV2Reply('2026-09', '2026-11-03T18:00:00.000Z', 'sv-r810-03b')
    );
    const r10b = await loadCudyrReport('2026-09-01', '2026-09-30');
    expect(r10b.officialSnapshot?.savedAt).toBe('2026-11-05T18:00:00.000Z');
    expect(cache.getFullMonth('2026-09')?.officialSnapshot?.savedAt).toBe(
      '2026-11-05T18:00:00.000Z'
    );

    // R9-11: Suspended delayed v2 MUST NOT resurrect withdrawn v2 after concurrent v3 incomplete evicted v2!
    cache.clear();
    mocks.readProjection.mockReset();
    let resolveDelayedV2!: (v: unknown) => void;
    const v2Reply11 = mkV2Reply('2026-09', '2026-10-04T18:00:00.000Z', 'sv-r911');
    const v3Inc11 = mkMonth('2026-09', 10, false, true, false, '2026-10-05T18:00:00.000Z');
    mocks.readProjection
      .mockResolvedValueOnce(v2Reply11)
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveDelayedV2 = resolve;
          })
      )
      .mockResolvedValueOnce(v3Inc11)
      .mockResolvedValueOnce(v3Inc11);
    const { result: hook11 } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrReport));
    await waitFor(() => expect(hook11.current.data?.policyVersion).toBe(2));
    cache.requireVerification();
    let pHook11Reload!: Promise<void>;
    act(() => {
      pHook11Reload = hook11.current.load('2026-09-01', '2026-09-30');
    });
    await waitFor(() => expect(resolveDelayedV2).toBeTypeOf('function'));
    // Concurrent reader hits v3 r10 incomplete -> evicts v2 & sets tombstone!
    const inc11 = await loadCudyrReport('2026-09-01', '2026-09-30');
    expect(inc11.policyVersion).toBe(3);
    expect(inc11.readIncomplete).toBe(true);
    // Release delayed v2 reply!
    await act(async () => {
      resolveDelayedV2(v2Reply11);
      await pHook11Reload;
    });
    await waitFor(() => expect(hook11.current.busy).toBe(false));
    expect(hook11.current.data?.policyVersion).toBe(3);
    expect(
      cudyrReportIsVerified(hook11.current.data, hook11.current.busy, hook11.current.error)
    ).toBe(false);

    // R9-12: Already-settled full hook MUST immediately lose fullEvidenceLoaded & verification when sibling hits data-loss!
    fullCache08.clear();
    mocks.readProjection.mockReset();
    const fullWithObs = {
      ...mkMonth('2026-09', 5, false, false, true),
      evidence: {
        observations: [
          { id: 'obs-r912', censusDate: '2026-09-01', evaluation: { category: 'C2' } },
        ],
        captures: [],
        corrections: [],
        dischargeAudit: [],
      },
    };
    mocks.readProjection
      .mockResolvedValueOnce(fullWithObs)
      .mockRejectedValueOnce(
        Object.assign(new Error('Corrupt conforme'), { code: 'functions/data-loss' })
      );
    const { result: hook12a } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
    await waitFor(() => expect(hook12a.current.busy).toBe(false));
    expect(hook12a.current.data?.fullEvidenceLoaded).toBe(true);
    expect(hook12a.current.data?.observations).toHaveLength(1);
    expect(
      cudyrReportIsVerified(hook12a.current.data, hook12a.current.busy, hook12a.current.error)
    ).toBe(true);
    // Sibling hook hits `functions/data-loss` AFTER hook12a already settled!
    const { result: hook12b } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
    await waitFor(() => expect(hook12b.current.error).toBeTruthy());
    await waitFor(() => expect(hook12a.current.data?.fullEvidenceLoaded).toBe(false));
    expect(hook12a.current.data?.observations).toHaveLength(0);
    expect(hook12a.current.error).toBeTruthy();
    expect(
      cudyrReportIsVerified(hook12a.current.data, hook12a.current.busy, hook12a.current.error)
    ).toBe(false);

    // R9-13: Truncating `rows: []` in `hhr_cudyr_report_cache_v11` MUST be rejected on rehydration AND block approval!
    sessionStorage.clear();
    const fullV3r5 = await (async () => {
      mocks.readProjection.mockReset();
      mocks.readProjection.mockResolvedValueOnce(mkMonth('2026-09', 5, false, false, true));
      return loadCudyrFullReport('2026-09-01', '2026-09-30');
    })();
    expect(fullV3r5.rows).toHaveLength(30);
    const rawSaved13 = JSON.parse(sessionStorage.getItem('hhr_cudyr_report_cache_v11') || '{}');
    expect(Array.isArray(rawSaved13.reports)).toBe(true);
    rawSaved13.reports[0].rows = [];
    sessionStorage.setItem('hhr_cudyr_report_cache_v11', JSON.stringify(rawSaved13));
    const rehydrated13 = cudyrReportCache({}, 'owner-guards:1', true);
    expect(rehydrated13.getFullMonth('2026-09')).toBeUndefined();
    // Defense-in-depth: even if a caller passes a truncated v3 dataset to prepareCudyrCensusApproval, it throws!
    await expect(prepareCudyrCensusApproval({ ...fullV3r5, rows: [] })).rejects.toThrow();

    // R9-15: Multi-month fallback (30/09..01/10 with Sep v2 official + Oct v3) reloaded with Sep v3 incomplete
    // MUST NOT keep Sep in `officialMonths` nor retain stale Sep v2 rows!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readProjection
      .mockResolvedValueOnce(mkV2Reply('2026-09', '2026-10-04T18:00:00.000Z', 'sv-r915'))
      .mockResolvedValueOnce(mkV2Reply('2026-09', '2026-10-04T18:00:00.000Z', 'sv-r915'))
      .mockResolvedValueOnce(mkMonth('2026-10', 2, false, false, false))
      .mockResolvedValueOnce(mkMonth('2026-09', 10, false, true, false, '2026-10-05T18:00:00.000Z'))
      .mockResolvedValueOnce(mkMonth('2026-10', 2, false, false, false));
    const { result: hook15 } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrReport));
    await waitFor(() => expect(hook15.current.busy).toBe(false));
    await act(async () => {
      await hook15.current.load('2026-09-30', '2026-10-01');
    });
    await waitFor(() => expect(hook15.current.busy).toBe(false));
    expect(hook15.current.data?.officialMonths).toContain('2026-09');
    cache.requireVerification();
    await act(async () => {
      await hook15.current.load('2026-09-30', '2026-10-01');
    });
    await waitFor(() => expect(hook15.current.busy).toBe(false));
    expect(hook15.current.data?.officialMonths || []).not.toContain('2026-09');
    expect(hook15.current.data?.readIncomplete).toBe(true);
    expect(hook15.current.error).toBeTruthy();

    // R10-11: Loading a VALID non-official Sep v3 r10 MUST immediately evict stale combined cache
    // AND notify mounted Sep v2 + combined 30/09..01/10 hooks!
    cache.clear();
    mocks.readProjection.mockReset();
    const v2R1011 = mkV2Reply('2026-09', '2026-10-04T18:00:00.000Z', 'sv-r1011');
    const v3R1011 = mkMonth('2026-09', 10, false, false, false, '2026-10-05T18:00:00.000Z');
    const octR1011 = mkMonth('2026-10', 2, false, false, false);
    let sepSwitchedToV3 = false;
    mocks.readProjection.mockImplementation(async ({ month }: { month: string }) =>
      month === '2026-09' ? (sepSwitchedToV3 ? v3R1011 : v2R1011) : octR1011
    );
    const { result: hook11a } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrReport));
    await waitFor(() => expect(hook11a.current.data?.policyVersion).toBe(2));
    await waitFor(() => expect(hook11a.current.busy).toBe(false));
    const { result: hook11b } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrReport));
    await waitFor(() => expect(hook11b.current.busy).toBe(false));
    await act(async () => {
      await hook11b.current.load('2026-09-30', '2026-10-01');
    });
    await waitFor(() => expect(hook11b.current.busy).toBe(false));
    expect(hook11b.current.data?.officialMonths).toContain('2026-09');
    // Third reader loads valid non-official Sep v3 r10!
    sepSwitchedToV3 = true;
    cache.requireVerification();
    await act(async () => {
      await loadCudyrReport('2026-09-01', '2026-09-30');
    });
    await waitFor(() =>
      expect(
        cudyrReportIsVerified(hook11a.current.data, hook11a.current.busy, hook11a.current.error)
      ).toBe(false)
    );
    expect(
      cudyrReportIsVerified(hook11b.current.data, hook11b.current.busy, hook11b.current.error)
    ).toBe(false);
    expect(cache.get('2026-09-30', '2026-10-01')).toBeUndefined();

    // R10-12: Hook B receiving `functions/data-loss` MUST NOT restore stale verified `lastGood`!
    cache.clear();
    fullCache08.clear();
    mocks.readProjection.mockReset();
    mocks.readProjection
      .mockResolvedValueOnce(fullWithObs)
      .mockRejectedValueOnce(Object.assign(new Error('Corrupt'), { code: 'functions/data-loss' }));
    const { result: hook1012 } = renderHook(() =>
      useCudyrReport('2026-09-30', loadCudyrFullReport)
    );
    await waitFor(() => expect(hook1012.current.data?.fullEvidenceLoaded).toBe(true));
    await act(async () => {
      await hook1012.current.load('2026-09-01', '2026-09-30');
    });
    expect(hook1012.current.data?.fullEvidenceLoaded).toBe(false);
    expect(hook1012.current.data?.observations).toHaveLength(0);
    expect(hook1012.current.data?.readIncomplete).toBe(true);

    // R10-13: Extra injected `no_elegible` row with `excluded:0` rejected; legitimate `applicationPending:true` accepted!
    sessionStorage.clear();
    mocks.readProjection.mockReset();
    mocks.readProjection.mockResolvedValueOnce(mkMonth('2026-09', 5, false, false, true));
    const v3Base13 = await loadCudyrFullReport('2026-09-01', '2026-09-30');
    const saved13 = JSON.parse(sessionStorage.getItem('hhr_cudyr_report_cache_v11') || '{}');
    const extraNoElig = {
      ...v3Base13.rows[0]!,
      key: '2026-09-01:extra:no_elig',
      eligibility: 'no_elegible' as const,
    };
    saved13.reports[0].rows.push(extraNoElig);
    sessionStorage.setItem('hhr_cudyr_report_cache_v11', JSON.stringify(saved13));
    expect(cudyrReportCache({}, 'owner-guards:1', true).getFullMonth('2026-09')).toBeUndefined();
    await expect(
      prepareCudyrCensusApproval({ ...v3Base13, rows: [...v3Base13.rows, extraNoElig] })
    ).rejects.toThrow();
    // Legitimate `applicationPending: true` row (skipped by cudyrReportTotals -> 0/0) MUST rehydrate cleanly!
    const pendingDs13 = {
      ...makeFullMonthV3Dataset(1),
      rows: [
        {
          ...v3Base13.rows[0]!,
          date: '2026-09-01',
          applicationPending: true,
        },
      ],
    };
    const cache13Pending = cudyrReportCache({}, 'owner-guards:1', true);
    cache13Pending.clear();
    cache13Pending.put(pendingDs13);
    expect(cudyrReportCache({}, 'owner-guards:1', true).getFullMonth('2026-09')?.rows).toHaveLength(
      1
    );

    // R10-14: `v2EvictedSeq` MUST survive reduced sessionStorage serialization (>2.3 MB)!
    sessionStorage.clear();
    const cache14 = cudyrReportCache({}, 'owner-guards:1', true);
    cache14.evictPolicyV2('2026-09');
    cache14.put({
      ...makeFullMonthV3Dataset(1),
      issues: ['x'.repeat(2_400_000)],
      readIncomplete: false,
    });
    const rehydrated14 = cudyrReportCache({}, 'owner-guards:1', true);
    expect(rehydrated14.v2EvictedSince('2026-09', 0)).toBe(true);

    // R10-15: Delayed v3 incomplete (03/11) MUST NOT evict a newer concurrent Policy v2 (05/11)!
    cache.clear();
    mocks.readProjection.mockReset();
    let resolveDelayedV3Inc!: (v: unknown) => void;
    const v3IncOld15 = mkMonth('2026-09', 3, false, true, false, '2026-11-03T18:00:00.000Z');
    const v2New15 = mkV2Reply('2026-09', '2026-11-05T18:00:00.000Z', 'sv-r1015');
    mocks.readProjection
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveDelayedV3Inc = resolve;
          })
      )
      .mockResolvedValueOnce(v2New15);
    const pDelayedV3 = loadCudyrReport('2026-09-01', '2026-09-30');
    await waitFor(() => expect(resolveDelayedV3Inc).toBeTypeOf('function'));
    const freshV2 = await loadCudyrReport('2026-09-01', '2026-09-30');
    expect(freshV2.policyVersion).toBe(2);
    resolveDelayedV3Inc(v3IncOld15);
    const afterDelayedV3 = await pDelayedV3;
    expect(afterDelayedV3.policyVersion).toBe(2);
    expect(cache.getFullMonth('2026-09')?.policyVersion).toBe(2);
  });

  it('closes all Round 11 client cache, integrity & hook invariants (R11-09, R11-10, R11-11, R11-16, R11-17, R11-18)', async () => {
    const cache = cudyrReportCache(loadCudyrReport, 'owner-guards:1', true);

    const makeRow = (date: string, category = 'C2') => ({
      key: `${date}:episode:ep-1`,
      date,
      clinicalEpisodeId: 'ep-1',
      authorityDate: date,
      patientName: 'Paciente R11',
      firstName: 'Paciente',
      lastName: 'R11',
      secondLastName: '',
      rut: '11.111.111-1',
      documentType: 'RUT',
      diagnosis: 'Dx',
      diagnosisCode: '',
      identitySource: 'Censo HHR',
      identitySourceDate: date,
      admissionDate: '2026-08-25',
      admissionTime: '08:00',
      bedId: 'R1',
      bedName: 'R1',
      service: 'Med',
      specialty: 'Med',
      group: 'intermedia' as const,
      modality: 'hospitalizacion' as const,
      eligibility: 'elegible' as const,
      eligibilityReason: 'OK',
      contextSource: 'hhr_daily_census',
      referenceAt: `${date}T06:00:00Z`,
      cudyrStatus: 'registrado' as const,
      evaluation: {
        category,
        source: 'Eloísa · Gestión de Camas',
        recordedAt: `${date}T22:00:00-05:00`,
        sourceEvaluationId: `s-${date}`,
        author: 'Enf',
        authorId: 'e1',
        authorRole: 'Enfermera',
      },
      evaluationCount: 1,
      lastCaptureAt: '',
      lastPersistedAt: '',
      captureActor: '',
      captureId: '',
      sourceRunId: '',
      dailyCudyrSavedAt: '',
      dailyCudyrSavedBy: '',
      medicalEpicrisisStatus: '',
      nursingEpicrisisStatus: '',
      epicrisisRegisteredAt: '',
      movements: [],
      warnings: [],
    });

    const mkV3Reply = async (
      month: string,
      rev: number,
      opts: {
        official?: boolean;
        incomplete?: boolean;
        fullEvidence?: boolean;
        category?: string;
        emptyFirstDayRows?: boolean;
        generatedAt?: string;
      } = {}
    ) => {
      const days: Record<string, Record<string, unknown>> = {};
      const changedDays: Array<Record<string, unknown>> = [];
      for (let d = 1; d <= 30; d += 1) {
        const date = `${month}-${String(d).padStart(2, '0')}`;
        const row = makeRow(date, opts.category || 'C2');
        const cov = { date, state: 'disponible' as const, lastSyncedAt: '', runId: '' };
        const arch = { date, state: 'complete' as const, reason: 'OK' };
        const contentDigest = await cudyrDayClientContentDigest({
          date,
          rows: [row],
          coverage: cov,
          archive: arch,
          exclusions: [],
          issues: [],
        });
        days[date] = {
          date,
          revision: rev,
          fingerprint: String(rev).padStart(2, '0').repeat(32),
          contentDigest,
          state: 'conforme',
          archiveState: 'complete',
          censusAccepted: true,
          approvable: true,
          needsEloisa: false,
          eligible: 1,
          categorized: 1,
          review: 0,
          excluded: 0,
        };
        changedDays.push({
          date,
          revision: rev,
          fingerprint: String(rev).padStart(2, '0').repeat(32),
          rows: opts.emptyFirstDayRows && d === 1 ? [] : [row],
          coverage: cov,
          archive: arch,
          exclusions: [],
          issues: [],
        });
      }
      return {
        policyVersion: 3 as const,
        state: 'ready' as const,
        month,
        revision: rev,
        reviewRevision: rev,
        generatedAt: opts.generatedAt || '2026-11-05T18:00:00.000Z',
        days,
        changedDays,
        removedDates: [],
        monthIssues: opts.incomplete ? ['Lectura incompleta R11.'] : [],
        ...(opts.official
          ? { official: { version: `off-v3-${rev}`, savedAt: '2026-11-05T17:00:00.000Z' } }
          : {}),
        ...(opts.fullEvidence
          ? { evidence: { observations: [], captures: [], corrections: [], dischargeAudit: [] } }
          : {}),
        readIncomplete: Boolean(opts.incomplete),
      };
    };

    const mkV2Reply = (month: string, savedAt: string, versionTag: string) => {
      const ds = {
        ...makeFullMonthV3Dataset(1),
        from: `${month}-01`,
        to: `${month}-30`,
        policyVersion: undefined,
        monthRevision: undefined,
        dayStatuses: undefined,
        generatedAt: savedAt,
        coverage: Array.from({ length: 30 }, (_, i) => ({
          date: `${month}-${String(i + 1).padStart(2, '0')}`,
          state: 'disponible' as const,
          lastSyncedAt: '',
          runId: '',
          reconstructionApproval: { approvedAt: savedAt, approvedBy: 'Admin', reason: 'Oficial' },
        })),
      };
      const packed = gzipSync(Buffer.from(JSON.stringify(ds), 'utf8')).toString('base64');
      const version = createHash('sha256')
        .update(JSON.stringify([versionTag, JSON.parse(JSON.stringify(ds))]))
        .digest('hex');
      return {
        policyVersion: 2 as const,
        official: {
          state: 'ready' as const,
          sourceVersion: versionTag,
          version,
          savedAt,
          report: packed,
        },
      };
    };

    // R11-09a: Mounted Explorer holds v3 official r11; sibling reader loads v3 provisional r12 ->
    // Explorer immediately drops officialSnapshot & becomes unverified (`cudyrReportIsVerified === false`)!
    cache.clear();
    mocks.readProjection.mockReset();
    const v3Off11 = await mkV3Reply('2026-09', 11, { official: true, fullEvidence: true });
    const v3Prov12 = await mkV3Reply('2026-09', 12, { official: false, fullEvidence: false });
    mocks.readProjection.mockResolvedValueOnce(v3Off11).mockResolvedValueOnce(v3Prov12);
    const { result: exp09a } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
    await waitFor(() => expect(exp09a.current.data?.officialSnapshot?.version).toBe('off-v3-11'));
    expect(
      cudyrReportIsVerified(exp09a.current.data, exp09a.current.busy, exp09a.current.error)
    ).toBe(true);
    await act(async () => {
      await loadCudyrReport('2026-09-01', '2026-09-30');
    });
    await waitFor(() =>
      expect(
        cudyrReportIsVerified(exp09a.current.data, exp09a.current.busy, exp09a.current.error)
      ).toBe(false)
    );
    expect(exp09a.current.data?.officialSnapshot).toBeUndefined();

    // R11-09b: Mounted hook holds v2 official; sibling reader loads v3 official -> v2 hook invalidated!
    cache.clear();
    mocks.readProjection.mockReset();
    const v2Old09 = mkV2Reply('2026-09', '2026-11-01T10:00:00.000Z', 'sv-r1109');
    const v3OffNew09 = await mkV3Reply('2026-09', 15, { official: true, fullEvidence: false });
    mocks.readProjection.mockResolvedValueOnce(v2Old09).mockResolvedValueOnce(v3OffNew09);
    const { result: hook09b } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrReport));
    await waitFor(() => expect(hook09b.current.data?.policyVersion).toBe(2));
    cache.requireVerification();
    await act(async () => {
      await loadCudyrReport('2026-09-01', '2026-09-30');
    });
    await waitFor(() =>
      expect(
        cudyrReportIsVerified(hook09b.current.data, hook09b.current.busy, hook09b.current.error)
      ).toBe(false)
    );
    expect(hook09b.current.data?.officialSnapshot).toBeUndefined();

    // R11-10: Changing C2 -> B1 in `sessionStorage` (preserving totals 1/1!) MUST be rejected on
    // rehydration AND block `prepareCudyrCensusApproval` even if mutated in memory!
    sessionStorage.clear();
    cache.clear();
    mocks.readProjection.mockReset();
    const cleanC2 = await mkV3Reply('2026-09', 5, { fullEvidence: true, category: 'C2' });
    mocks.readProjection.mockResolvedValueOnce(cleanC2);
    const loaded10 = await loadCudyrFullReport('2026-09-01', '2026-09-30');
    const rawSs10 = JSON.parse(sessionStorage.getItem('hhr_cudyr_report_cache_v11') || '{}');
    rawSs10.reports[0].rows[0].evaluation.category = 'B1';
    sessionStorage.setItem('hhr_cudyr_report_cache_v11', JSON.stringify(rawSs10));
    expect(cudyrReportCache({}, 'owner-guards:1', true).getFullMonth('2026-09')).toBeUndefined();
    const tamperedInMem = {
      ...loaded10,
      rows: loaded10.rows.map((r, i) =>
        i === 0 ? { ...r, evaluation: { ...r.evaluation!, category: 'B1' } } : r
      ),
    };
    await expect(prepareCudyrCensusApproval(tamperedInMem)).rejects.toThrow();

    // R11-11: Server `full` response claiming 30 categorized days with `changedDays[0].rows = []`
    // MUST fail closed (`readIncomplete: true`, `cudyrReportIsVerified === false`)!
    cache.clear();
    mocks.readProjection.mockReset();
    const broken11 = await mkV3Reply('2026-09', 6, { fullEvidence: true, emptyFirstDayRows: true });
    mocks.readProjection.mockResolvedValueOnce(broken11).mockResolvedValueOnce(broken11);
    const res11 = await loadCudyrFullReport('2026-09-01', '2026-09-30');
    expect(res11.readIncomplete).toBe(true);
    expect(cudyrReportIsVerified(res11, false, '')).toBe(false);

    // R11-16: Same Explorer reloading from v2 -> valid provisional v3 MUST NOT leave an active error!
    cache.clear();
    mocks.readProjection.mockReset();
    const v2Before16 = mkV2Reply('2026-09', '2026-11-01T10:00:00.000Z', 'sv-r1116');
    const v3Valid16 = await mkV3Reply('2026-09', 7, { official: false, fullEvidence: true });
    mocks.readProjection.mockResolvedValueOnce(v2Before16).mockResolvedValueOnce(v3Valid16);
    const { result: hook16 } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
    await waitFor(() => expect(hook16.current.data?.policyVersion).toBe(2));
    await act(async () => {
      await hook16.current.load('2026-09-01', '2026-09-30');
    });
    expect(hook16.current.data?.policyVersion).toBe(3);
    expect(hook16.current.error).toBe('');
    expect(
      cudyrReportIsVerified(hook16.current.data, hook16.current.busy, hook16.current.error)
    ).toBe(true);

    // R11-17: Suspend reload A, trigger `data-loss` on B, fail A with `unavailable` ->
    // A MUST NOT restore stale `fullEvidenceLoaded: true`!
    cache.clear();
    mocks.readProjection.mockReset();
    const validFull17 = await mkV3Reply('2026-09', 8, { fullEvidence: true });
    let rejectReloadA!: (err: unknown) => void;
    mocks.readProjection
      .mockResolvedValueOnce(validFull17)
      .mockImplementationOnce(
        () =>
          new Promise((_res, rej) => {
            rejectReloadA = rej;
          })
      )
      .mockRejectedValueOnce(Object.assign(new Error('Corrupt'), { code: 'functions/data-loss' }));
    const { result: hook17 } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
    await waitFor(() => expect(hook17.current.data?.fullEvidenceLoaded).toBe(true));
    let loadAPromise!: Promise<void>;
    act(() => {
      loadAPromise = hook17.current.load('2026-09-01', '2026-09-30');
    });
    await waitFor(() => expect(rejectReloadA).toBeTypeOf('function'));
    await expect(loadCudyrFullReport('2026-09-01', '2026-09-30')).rejects.toThrow();
    await act(async () => {
      rejectReloadA(Object.assign(new Error('Offline'), { code: 'functions/unavailable' }));
      await loadAPromise;
    });
    expect(hook17.current.data?.fullEvidenceLoaded).toBe(false);
    expect(hook17.current.data?.readIncomplete).toBe(true);
    expect(
      cudyrReportIsVerified(hook17.current.data, hook17.current.busy, hook17.current.error)
    ).toBe(false);

    // R11-18: Delayed old v2 -> evicted by v3 incomplete -> retry suspended -> newer v2 official arrives ->
    // suspended retry finishes with old v3 incomplete -> MUST NOT evict the newer v2 official!
    cache.clear();
    mocks.readProjection.mockReset();
    const v2Old18 = mkV2Reply('2026-09', '2026-11-01T10:00:00.000Z', 'sv-old-18');
    const v3IncEvict18 = await mkV3Reply('2026-09', 3, {
      incomplete: true,
      generatedAt: '2026-11-02T10:00:00.000Z',
    });
    const v3IncRetry18 = await mkV3Reply('2026-09', 3, {
      incomplete: true,
      generatedAt: '2026-11-02T10:01:00.000Z',
    });
    const v2New18 = mkV2Reply('2026-09', '2026-11-05T10:00:00.000Z', 'sv-new-18');
    let resolveDelayedV2!: (v: unknown) => void;
    let resolveSuspendedRetry!: (v: unknown) => void;
    mocks.readProjection
      .mockImplementationOnce(
        () =>
          new Promise(res => {
            resolveDelayedV2 = res;
          })
      )
      .mockResolvedValueOnce(v3IncEvict18)
      .mockImplementationOnce(
        () =>
          new Promise(res => {
            resolveSuspendedRetry = res;
          })
      )
      .mockResolvedValueOnce(v2New18);
    const pDelayedV2 = loadCudyrReport('2026-09-01', '2026-09-30');
    await waitFor(() => expect(resolveDelayedV2).toBeTypeOf('function'));
    await loadCudyrReport('2026-09-01', '2026-09-30'); // v3 incomplete evicts v2 tombstone
    resolveDelayedV2(v2Old18); // triggers retry because evictedV2!
    await waitFor(() => expect(resolveSuspendedRetry).toBeTypeOf('function'));
    const freshV2New = await loadCudyrReport('2026-09-01', '2026-09-30');
    expect(freshV2New.policyVersion).toBe(2);
    expect(freshV2New.officialSnapshot?.version).toBe(v2New18.official.version);
    resolveSuspendedRetry(v3IncRetry18);
    const afterRetry18 = await pDelayedV2;
    expect(afterRetry18.policyVersion).toBe(2);
    expect(afterRetry18.officialSnapshot?.version).toBe(v2New18.official.version);
    expect(cache.getFullMonth('2026-09')?.officialSnapshot?.version).toBe(v2New18.official.version);
  });

  it('closes all Round 12 client integrity, session, multi-month & concurrency invariants (R12-09..R12-14, R12-18, R12-20)', async () => {
    const cache = cudyrReportCache(loadCudyrReport, 'owner-guards:1', true);

    const makeRow = (date: string, category = 'C2') => ({
      key: `${date}:episode:ep-1`,
      date,
      clinicalEpisodeId: 'ep-1',
      authorityDate: date,
      patientName: 'Paciente R12',
      firstName: 'Paciente',
      lastName: 'R12',
      secondLastName: '',
      rut: '11.111.111-1',
      documentType: 'RUT',
      diagnosis: 'Dx',
      diagnosisCode: '',
      identitySource: 'Censo HHR',
      identitySourceDate: date,
      admissionDate: '2026-08-25',
      admissionTime: '08:00',
      bedId: 'R1',
      bedName: 'R1',
      service: 'Med',
      specialty: 'Med',
      group: 'intermedia' as const,
      modality: 'hospitalizacion' as const,
      eligibility: 'elegible' as const,
      eligibilityReason: 'OK',
      contextSource: 'hhr_daily_census',
      referenceAt: `${date}T06:00:00Z`,
      cudyrStatus: 'registrado' as const,
      evaluation: {
        category,
        source: 'Eloísa · Gestión de Camas',
        recordedAt: `${date}T22:00:00-05:00`,
        sourceEvaluationId: `s-${date}`,
        author: 'Enf',
        authorId: 'e1',
        authorRole: 'Enfermera',
      },
      evaluationCount: 1,
      lastCaptureAt: '',
      lastPersistedAt: '',
      captureActor: '',
      captureId: '',
      sourceRunId: '',
      dailyCudyrSavedAt: '',
      dailyCudyrSavedBy: '',
      medicalEpicrisisStatus: '',
      nursingEpicrisisStatus: '',
      epicrisisRegisteredAt: '',
      movements: [],
      warnings: [],
    });

    const mkV3 = (
      month: string,
      rev: number,
      opts: {
        official?: boolean;
        officialVersion?: string;
        incomplete?: boolean;
        fullEvidence?: boolean;
        omitDay?: number;
        omitDigest?: boolean;
        extraRowDate?: string;
        generatedAt?: string;
      } = {}
    ) => {
      const [y = 2026, m = 9] = month.split('-').map(Number);
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const days: Record<string, Record<string, unknown>> = {};
      const changedDays: Array<Record<string, unknown>> = [];
      for (let d = 1; d <= lastDay; d += 1) {
        if (opts.omitDay === d) continue;
        const date = `${month}-${String(d).padStart(2, '0')}`;
        const row = makeRow(date);
        const rows = opts.extraRowDate && d === 1 ? [row, makeRow(opts.extraRowDate)] : [row];
        const cov = { date, state: 'disponible' as const, lastSyncedAt: '', runId: '' };
        const arch = { date, state: 'complete' as const, reason: 'OK' };
        days[date] = {
          date,
          revision: rev,
          fingerprint: String(rev).padStart(2, '0').repeat(32),
          ...(opts.omitDigest
            ? {}
            : {
                contentDigest: syncDayContentDigest({
                  date,
                  rows: [row],
                  coverage: cov,
                  archive: arch,
                }),
              }),
          state: 'conforme',
          archiveState: 'complete',
          censusAccepted: true,
          approvable: true,
          needsEloisa: false,
          eligible: 1,
          categorized: 1,
          review: 0,
          excluded: 0,
        };
        changedDays.push({
          date,
          revision: rev,
          fingerprint: String(rev).padStart(2, '0').repeat(32),
          rows,
          coverage: cov,
          archive: arch,
          exclusions: [],
          issues: [],
        });
      }
      return {
        policyVersion: 3 as const,
        state: 'ready' as const,
        month,
        revision: rev,
        reviewRevision: rev,
        generatedAt: opts.generatedAt || '2026-11-05T18:00:00.000Z',
        days,
        changedDays,
        removedDates: [],
        monthIssues: opts.incomplete ? ['Lectura incompleta R12.'] : [],
        ...(opts.official
          ? {
              official: {
                version: opts.officialVersion || `off-v3-${rev}`,
                savedAt: opts.generatedAt || '2026-11-05T17:00:00.000Z',
              },
            }
          : {}),
        ...(opts.fullEvidence
          ? {
              evidence: {
                observations: [
                  {
                    schemaVersion: 1,
                    id: `obs-${month}-01`,
                    censusDate: `${month}-01`,
                    captureCensusDate: `${month}-01`,
                    eventKey: `ev-${month}-01`,
                    captureContexts: [],
                    evaluation: {
                      clinicalEpisodeId: 'ep-1',
                      category: 'C2',
                      source: 'gestion_camas',
                    },
                  },
                ],
                captures: [],
                corrections: [],
                dischargeAudit: [],
              },
            }
          : {}),
        readIncomplete: Boolean(opts.incomplete),
        ...(opts.omitDigest ? { _omitContentDigest: true } : {}),
      };
    };

    const mkV2 = (month: string, savedAt: string, versionTag: string) => {
      const [y = 2026, m = 9] = month.split('-').map(Number);
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const ds = {
        ...makeFullMonthV3Dataset(1),
        from: `${month}-01`,
        to: `${month}-${String(lastDay).padStart(2, '0')}`,
        policyVersion: undefined,
        monthRevision: undefined,
        dayStatuses: undefined,
        generatedAt: savedAt,
        coverage: Array.from({ length: lastDay }, (_, i) => ({
          date: `${month}-${String(i + 1).padStart(2, '0')}`,
          state: 'disponible' as const,
          lastSyncedAt: '',
          runId: '',
          reconstructionApproval: { approvedAt: savedAt, approvedBy: 'Admin', reason: 'Oficial' },
        })),
      };
      const packed = gzipSync(Buffer.from(JSON.stringify(ds), 'utf8')).toString('base64');
      const version = createHash('sha256')
        .update(JSON.stringify([versionTag, JSON.parse(JSON.stringify(ds))]))
        .digest('hex');
      return {
        policyVersion: 2 as const,
        official: {
          state: 'ready' as const,
          sourceVersion: versionTag,
          version,
          savedAt,
          report: packed,
        },
      };
    };

    // R12-09: Missing `contentDigest` MUST fail load verification AND block `prepareCudyrCensusApproval`!
    cache.clear();
    mocks.readProjection.mockReset();
    const noDigest = mkV3('2026-09', 5, { fullEvidence: true, omitDigest: true });
    mocks.readProjection.mockResolvedValueOnce(noDigest).mockResolvedValueOnce(noDigest);
    const res09 = await loadCudyrFullReport('2026-09-01', '2026-09-30');
    expect(res09.readIncomplete).toBe(true);
    expect(cudyrReportIsVerified(res09, false, '')).toBe(false);
    const dsWithoutDigest = { ...makeFullMonthV3Dataset(1) };
    delete dsWithoutDigest.dayStatuses!['2026-09-01'].contentDigest;
    await expect(prepareCudyrCensusApproval(dsWithoutDigest)).rejects.toThrow();

    // R12-10: Omitting day 30 from BOTH `days` and `changedDays` on an official month OR injecting
    // an out-of-range row MUST fail closed (`readIncomplete: true`, `cudyrReportIsVerified === false`)!
    cache.clear();
    mocks.readProjection.mockReset();
    const partial29 = mkV3('2026-09', 6, { official: true, fullEvidence: true, omitDay: 30 });
    mocks.readProjection.mockResolvedValueOnce(partial29).mockResolvedValueOnce(partial29);
    const res10a = await loadCudyrFullReport('2026-09-01', '2026-09-30');
    expect(res10a.readIncomplete).toBe(true);
    expect(cudyrReportIsVerified(res10a, false, '')).toBe(false);

    cache.clear();
    mocks.readProjection.mockReset();
    const extraRowReply = mkV3('2026-09', 6, { fullEvidence: true, extraRowDate: '2026-10-01' });
    mocks.readProjection.mockResolvedValueOnce(extraRowReply).mockResolvedValueOnce(extraRowReply);
    const res10b = await loadCudyrFullReport('2026-09-01', '2026-09-30');
    expect(res10b.readIncomplete).toBe(true);

    // R12-11: Tampering an observation category inside `sessionStorage` MUST be rejected on restore!
    sessionStorage.clear();
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readProjection.mockResolvedValueOnce(mkV3('2026-09', 7, { fullEvidence: true }));
    await loadCudyrFullReport('2026-09-01', '2026-09-30');
    const saved11 = JSON.parse(sessionStorage.getItem('hhr_cudyr_report_cache_v11') || '{}');
    saved11.reports[0].observations[0].evaluation.category = 'A1';
    sessionStorage.setItem('hhr_cudyr_report_cache_v11', JSON.stringify(saved11));
    expect(cudyrReportCache({}, 'owner-guards:1', true).getFullMonth('2026-09')).toBeUndefined();

    // R12-12: Switching sessions while a digest/projection read is in flight MUST NEVER overwrite
    // the new session's `sessionStorage`!
    sessionStorage.clear();
    cache.clear();
    mocks.readProjection.mockReset();
    const oldSessionCache = cudyrReportCache({}, 'owner-guards:1', true);
    const v3OldSess = mkV3('2026-09', 8, { fullEvidence: true });
    mocks.readProjection.mockResolvedValueOnce(v3OldSess);
    await loadCudyrFullReport('2026-09-01', '2026-09-30');
    // Now switch session -> old cache handle MUST become a no-op and never write to sessionStorage!
    admitSyntheticSession('owner-new-session', '2');
    oldSessionCache.put(makeFullMonthV3Dataset(9));
    expect(sessionStorage.getItem('hhr_cudyr_report_cache_v11')).toBeNull();
    admitSyntheticSession('owner-guards', '1');

    // R12-13: Multi-month hook holding Sep(v2) + Oct(v3) MUST lose verification when Sep advances
    // via v2->v3 official AND combined cache entry must be evicted!
    const freshCache = cudyrReportCache(loadCudyrReport, 'owner-guards:1', true);
    freshCache.clear();
    mocks.readProjection.mockReset();
    const v2Sep13 = mkV2('2026-09', '2026-11-01T10:00:00.000Z', 'sv-r1213-sep');
    const v3Oct13 = mkV3('2026-10', 2, { fullEvidence: false });
    const v3SepOff13 = mkV3('2026-09', 15, { official: true, officialVersion: 'off-v3-15' });
    let sepStep13 = 0;
    mocks.readProjection.mockImplementation(async (params: { month: string }) => {
      if (params.month === '2026-09') {
        sepStep13 += 1;
        return sepStep13 <= 2 ? v2Sep13 : v3SepOff13;
      }
      return v3Oct13;
    });
    const { result: multi13 } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrReport));
    await waitFor(() => expect(multi13.current.data?.policyVersion).toBe(2));
    await act(async () => {
      await multi13.current.load('2026-09-30', '2026-10-01');
    });
    await waitFor(() => expect(multi13.current.data?.to).toBe('2026-10-01'));
    expect(
      cudyrReportIsVerified(multi13.current.data, multi13.current.busy, multi13.current.error)
    ).toBe(true);
    freshCache.requireVerification();
    await act(async () => {
      await loadCudyrReport('2026-09-01', '2026-09-30');
    });
    await waitFor(() =>
      expect(
        cudyrReportIsVerified(multi13.current.data, multi13.current.busy, multi13.current.error)
      ).toBe(false)
    );
    expect(freshCache.get('2026-09-30', '2026-10-01')).toBeUndefined();

    // R12-14: (a) `data-loss` during refetch after mismatch invalidates sibling mounted Explorer!
    // (b) Incomplete `control` response invalidates sibling mounted v3 hook too!
    freshCache.clear();
    mocks.readProjection.mockReset();
    const valid14 = mkV3('2026-09', 9, { fullEvidence: true });
    const badRow14 = mkV3('2026-09', 9, { fullEvidence: true, extraRowDate: '2026-10-01' });
    mocks.readProjection
      .mockResolvedValueOnce(valid14)
      .mockResolvedValueOnce(badRow14)
      .mockRejectedValueOnce(
        Object.assign(new Error('Data loss on refetch'), { code: 'functions/data-loss' })
      );
    const { result: exp14a } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
    await waitFor(() => expect(exp14a.current.data?.fullEvidenceLoaded).toBe(true));
    await expect(loadCudyrFullReport('2026-09-01', '2026-09-30')).rejects.toThrow();
    await waitFor(() => expect(exp14a.current.data?.fullEvidenceLoaded).toBe(false));
    expect(
      cudyrReportIsVerified(exp14a.current.data, exp14a.current.busy, exp14a.current.error)
    ).toBe(false);

    freshCache.clear();
    mocks.readProjection.mockReset();
    const validCtrl14 = mkV3('2026-09', 10, { official: true });
    const incCtrl14 = mkV3('2026-09', 10, { incomplete: true });
    mocks.readProjection.mockResolvedValueOnce(validCtrl14).mockResolvedValueOnce(incCtrl14);
    const { result: exp14b } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrReport));
    await waitFor(() => expect(exp14b.current.data?.officialSnapshot?.version).toBe('off-v3-10'));
    await act(async () => {
      await loadCudyrReport('2026-09-01', '2026-09-30');
    });
    await waitFor(() =>
      expect(
        cudyrReportIsVerified(exp14b.current.data, exp14b.current.busy, exp14b.current.error)
      ).toBe(false)
    );
    expect(exp14b.current.data?.officialSnapshot).toBeUndefined();

    // R12-18: Failed reload (`unavailable`) after concurrent v3 replacement MUST NOT restore withdrawn
    // official badge, AND 3-month range MUST NOT restore invalidated middle-month full evidence!
    freshCache.clear();
    mocks.readProjection.mockReset();
    const v3Off18 = mkV3('2026-09', 11, { official: true, fullEvidence: true });
    const v3Prov18 = mkV3('2026-09', 12, { official: false, fullEvidence: true });
    let reject18!: (err: unknown) => void;
    mocks.readProjection
      .mockResolvedValueOnce(v3Off18)
      .mockImplementationOnce(
        () =>
          new Promise((_res, rej) => {
            reject18 = rej;
          })
      )
      .mockResolvedValueOnce(v3Prov18);
    const { result: hook18 } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
    await waitFor(() => expect(hook18.current.data?.officialSnapshot?.version).toBe('off-v3-11'));
    let load18Promise!: Promise<void>;
    act(() => {
      load18Promise = hook18.current.load('2026-09-01', '2026-09-30');
    });
    await waitFor(() => expect(reject18).toBeTypeOf('function'));
    await loadCudyrFullReport('2026-09-01', '2026-09-30');
    await act(async () => {
      reject18(Object.assign(new Error('Offline'), { code: 'functions/unavailable' }));
      await load18Promise;
    });
    expect(hook18.current.data?.officialSnapshot).toBeUndefined();
    expect(hook18.current.data?.readIncomplete).toBe(true);

    // R12-20: Delayed v3 official reply at SAME `monthRevision` MUST NOT restore official withdrawn
    // by a concurrent newer same-revision reply!
    freshCache.clear();
    const seqBefore20 = freshCache.currentSeq();
    const withdrawn20 = {
      ...makeFullMonthV3Dataset(2),
      monthRevision: 12,
      officialSnapshot: undefined,
      generatedAt: '2026-11-05T18:05:00.000Z',
    };
    const delayedOfficial20 = {
      ...makeFullMonthV3Dataset(1),
      monthRevision: 12,
      officialSnapshot: { version: 'stale-off-r12', savedAt: '2026-11-05T17:00:00.000Z' },
      generatedAt: '2026-11-05T18:00:00.000Z',
    };
    expect(freshCache.put(withdrawn20, { startedAtSeq: seqBefore20 }).accepted).toBe(true);
    const putDelayed20 = freshCache.put(delayedOfficial20, { startedAtSeq: seqBefore20 });
    expect(putDelayed20.accepted).toBe(false);
    expect(freshCache.getFullMonth('2026-09')?.officialSnapshot).toBeUndefined();
  });

  it('closes all Round 13 client queue, incomplete generation, truncated provisional & UI badge invariants (R13-02, R13-03, R13-07, R13-08)', async () => {
    const cache = cudyrReportCache(loadCudyrReport, 'owner-guards:1', true);
    const fullCache = cudyrReportCache(loadCudyrFullReport, 'owner-guards:1', true);
    cache.clear();
    fullCache.clear();

    const makeRow = (date: string, episodeId = 'ep-r13') =>
      ({
        key: `${date}:episode:${episodeId}`,
        date,
        clinicalEpisodeId: episodeId,
        authorityDate: date,
        patientName: 'Paciente R13',
        firstName: 'Paciente',
        lastName: 'R13',
        secondLastName: '',
        rut: '11.111.111-1',
        documentType: 'RUT',
        diagnosis: 'Dx',
        diagnosisCode: '',
        identitySource: 'Censo HHR',
        identitySourceDate: date,
        admissionDate: '2026-08-25',
        admissionTime: '08:00',
        bedId: 'R1',
        bedName: 'R1',
        service: 'Med',
        specialty: 'Med',
        group: 'intermedia' as const,
        modality: 'hospitalizacion' as const,
        eligibility: 'elegible' as const,
        eligibilityReason: 'OK',
        contextSource: 'hhr_daily_census',
        referenceAt: `${date}T06:00:00Z`,
        cudyrStatus: 'registrado' as const,
        evaluation: {
          category: 'C2',
          source: 'Eloísa · Gestión de Camas',
          recordedAt: `${date}T22:00:00-05:00`,
          sourceEvaluationId: `s-${date}`,
          author: 'Enf',
        },
        medicalEpicrisisStatus: '',
        nursingEpicrisisStatus: '',
        epicrisisRegisteredAt: '',
        movements: [],
        warnings: [],
      }) as unknown as CudyrReportDataset['rows'][number];

    const mkMonthV3 = (
      month: string,
      rev: number,
      opts: {
        official?: boolean;
        incomplete?: boolean;
        fullEvidence?: boolean;
        omitDate?: string;
        generatedAt?: string;
      } = {}
    ) => {
      const [y, m] = month.split('-').map(Number);
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const days: Record<string, Record<string, unknown>> = {};
      const changedDays: Array<Record<string, unknown>> = [];
      for (let d = 1; d <= lastDay; d += 1) {
        const date = `${month}-${String(d).padStart(2, '0')}`;
        if (opts.omitDate === date) continue;
        const row = makeRow(date);
        const cov = {
          date,
          state: 'disponible' as const,
          lastSyncedAt: '',
          runId: '',
          ...(opts.official
            ? {
                reconstructionApproval: {
                  approvedAt: '2026-10-05T17:00:00Z',
                  approvedBy: 'Admin',
                  reason: 'Cierre oficial.',
                },
              }
            : {}),
        };
        const arch = { date, state: 'complete' as const, reason: 'OK' };
        days[date] = {
          date,
          revision: rev,
          fingerprint: String(rev).padStart(2, '0').repeat(32),
          contentDigest: syncDayContentDigest({
            date,
            rows: [row],
            coverage: cov,
            archive: arch,
            exclusions: [],
            issues: [],
          }),
          state: 'conforme',
          archiveState: 'complete',
          censusAccepted: true,
          approvable: true,
          needsEloisa: false,
          eligible: 1,
          categorized: 1,
          review: 0,
          excluded: 0,
          ...(opts.official
            ? {
                approved: {
                  approvedAt: '2026-10-05T17:00:00Z',
                  approvedBy: 'Admin',
                  reason: 'Cierre oficial.',
                },
              }
            : {}),
        };
        changedDays.push({
          date,
          revision: rev,
          fingerprint: String(rev).padStart(2, '0').repeat(32),
          rows: [row],
          coverage: cov,
          archive: arch,
          exclusions: [],
          issues: [],
        });
      }
      return {
        policyVersion: 3 as const,
        state: 'ready' as const,
        month,
        revision: rev,
        reviewRevision: rev,
        generatedAt: opts.generatedAt || '2026-10-05T18:00:00.000Z',
        days,
        changedDays,
        removedDates: [],
        monthIssues: opts.incomplete ? ['Evidencia de auditoría incompleta.'] : [],
        ...(opts.official
          ? { official: { version: `off-v3-${rev}`, savedAt: '2026-10-05T17:00:00.000Z' } }
          : {}),
        ...(opts.fullEvidence
          ? { evidence: { observations: [], captures: [], corrections: [], dischargeAudit: [] } }
          : {}),
        readIncomplete: Boolean(opts.incomplete),
      };
    };

    // R13-02: Retroactive movement capture range AND conservative fallback when context is absent!
    const range02 = collectEpisodeMovementAffectedRange(
      {
        date: '2026-09-02',
        beds: {},
        discharges: [
          {
            id: 'd1',
            clinicalEpisodeId: 'ep-retro-02',
            movementDate: '2026-08-31',
            admissionDate: '2026-08-29',
          },
        ],
        transfers: [],
        cma: [],
      } as unknown as Parameters<typeof collectEpisodeMovementAffectedRange>[0],
      'ep-retro-02',
      '2026-09-02'
    );
    expect(range02).toEqual({ from: '2026-08-29', to: '2026-09-02' });
    const augDataset = {
      ...makeFullMonthV3Dataset(1),
      from: '2026-08-01',
      to: '2026-08-31',
      rows: [makeRow('2026-08-31', 'ep-retro-02')],
      coverage: Array.from({ length: 31 }, (_, i) => ({
        date: `2026-08-${String(i + 1).padStart(2, '0')}`,
        state: 'disponible' as const,
        lastSyncedAt: '',
        runId: '',
      })),
      archivedCoverage: Array.from({ length: 31 }, (_, i) => ({
        date: `2026-08-${String(i + 1).padStart(2, '0')}`,
        state: 'complete' as const,
        reason: 'OK',
      })),
      dayStatuses: Object.fromEntries(
        Array.from({ length: 31 }, (_, i) => {
          const date = `2026-08-${String(i + 1).padStart(2, '0')}`;
          const rowsForDay = date === '2026-08-31' ? [makeRow('2026-08-31', 'ep-retro-02')] : [];
          return [
            date,
            {
              date,
              revision: 1,
              fingerprint: 'a'.repeat(64),
              contentDigest: syncDayContentDigest({
                date,
                rows: rowsForDay,
                coverage: { date, state: 'disponible', lastSyncedAt: '', runId: '' },
                archive: { date, state: 'complete', reason: 'OK' },
              }),
              state: 'conforme' as const,
              archiveState: 'complete' as const,
              censusAccepted: true,
              approvable: true,
              needsEloisa: false,
              eligible: rowsForDay.length,
              categorized: rowsForDay.length,
              review: 0,
              excluded: 0,
            },
          ];
        })
      ),
    };
    const unknownCtxPending = [
      {
        clinicalEpisodeId: 'ep-retro-02',
        dates: ['2026-09-02', '2026-09-01'],
        contextUnknownBefore: '2026-09-02',
      },
    ];
    const overlaid02 = applyLocalPendingCudyrOverlay(augDataset, unknownCtxPending);
    expect(overlaid02.dayStatuses?.['2026-08-31']?.approvable).toBe(false);
    expect(overlaid02.rows[0]?.cudyrStatus).toBe('guardado_pendiente');
    // And approval button refuses closing August when contextless Sep 2 pending item exists!
    mocks.readPending.mockResolvedValueOnce(unknownCtxPending);
    const { unmount: unmountBtn } = render(
      <CudyrCensusApprovalButton data={augDataset} onApproved={vi.fn()} />
    );
    fireEvent.click(screen.getByRole('button', { name: /Aprobar censo reconstruido/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirmar cierre oficial/i }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/guardados CUDYR pendientes/i)
    );
    expect(mocks.approve).not.toHaveBeenCalled();
    unmountBtn();

    // R13-03: Suspended official `full` reply MUST NEVER resurrect official status after a
    // concurrent `control` read detected `readIncomplete: true` (audit loss)!
    cache.clear();
    mocks.readProjection.mockReset();
    const offFull03 = mkMonthV3('2026-09', 2, { official: true, fullEvidence: true });
    const incCtrl03 = mkMonthV3('2026-09', 2, { official: false, incomplete: true });
    let resolveDelayedFull03!: (v: unknown) => void;
    mocks.readProjection
      .mockImplementationOnce(
        () =>
          new Promise(res => {
            resolveDelayedFull03 = res;
          })
      )
      .mockResolvedValueOnce(incCtrl03)
      .mockResolvedValueOnce(incCtrl03);
    const pSlowFull03 = loadCudyrFullReport('2026-09-01', '2026-09-30');
    await waitFor(() => expect(resolveDelayedFull03).toBeTypeOf('function'));
    const incRes03 = await loadCudyrReport('2026-09-01', '2026-09-30');
    expect(incRes03.readIncomplete).toBe(true);
    expect(incRes03.officialSnapshot).toBeUndefined();
    resolveDelayedFull03(offFull03);
    const settledFull03 = await pSlowFull03;
    expect(settledFull03.officialSnapshot).toBeUndefined();
    expect(settledFull03.fullEvidenceLoaded).toBe(false);
    expect(settledFull03.readIncomplete).toBe(true);
    expect(cudyrReportIsVerified(settledFull03, false, '')).toBe(false);

    // R13-07: Provisional month missing `2026-09-15` MUST fail `missingDatesInProjection`,
    // `cudyrReportIsVerified`, AND `prepareCudyrCensusApproval`!
    cache.clear();
    mocks.readProjection.mockReset();
    const trunc07 = mkMonthV3('2026-09', 3, { official: false, omitDate: '2026-09-15' });
    mocks.readProjection.mockResolvedValueOnce(trunc07).mockResolvedValueOnce(trunc07);
    const loadedTrunc07 = await loadCudyrReport('2026-09-01', '2026-09-30');
    expect(missingDatesInProjection(trunc07 as never, loadedTrunc07)).toContain('2026-09-15');
    expect(loadedTrunc07.readIncomplete).toBe(true);
    expect(cudyrReportIsVerified(loadedTrunc07, false, '')).toBe(false);
    await expect(
      prepareCudyrCensusApproval({ ...loadedTrunc07, readIncomplete: false, issues: [] })
    ).rejects.toThrow(/Complete las verificaciones/i);

    // R13-08: Mounted `useCudyrReport` on official v3 month MUST clear BOTH `officialSnapshot`
    // AND every day's `reconstructionApproval` + `isOfficialRepaired` even on back-to-back
    // synchronous `invalidateIncompleteMonth` + `invalidateFullEvidence`!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readProjection.mockResolvedValueOnce(
      mkMonthV3('2026-09', 4, { official: true, fullEvidence: true })
    );
    const { result: hook08 } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
    await waitFor(() => expect(hook08.current.data?.officialSnapshot?.version).toBe('off-v3-4'));
    const vmBefore08 = buildCudyrViewModel({
      data: hook08.current.data,
      date: '2026-09-30',
      filter: 'all',
      selectedRowKey: '',
      busy: hook08.current.busy,
      error: hook08.current.error,
    });
    expect(vmBefore08.isOfficialRepaired).toBe(true);
    act(() => {
      cache.invalidateIncompleteMonth('2026-09');
      cache.invalidateFullEvidence('2026-09');
    });
    expect(hook08.current.data?.officialSnapshot).toBeUndefined();
    expect(hook08.current.data?.fullEvidenceLoaded).toBe(false);
    expect(hook08.current.data?.readIncomplete).toBe(true);
    expect(hook08.current.data?.coverage.every(d => !d.reconstructionApproval)).toBe(true);
    const vmAfter08 = buildCudyrViewModel({
      data: hook08.current.data,
      date: '2026-09-30',
      filter: 'all',
      selectedRowKey: '',
      busy: hook08.current.busy,
      error: hook08.current.error,
    });
    expect(vmAfter08.isOfficialRepaired).toBe(false);

    // R14-02: Retroactive movement whose episode & admission live ONLY inside `originalData`
    // MUST be captured (ignoring `deletedAt` movements), and unknown episodes MUST NOT claim
    // `contextCaptured: true`!
    const record1402 = {
      date: '2026-09-02',
      beds: {},
      discharges: [
        {
          id: 'd-deleted',
          deletedAt: '2026-09-02T10:00:00Z',
          movementDate: '2026-08-15',
          originalData: { clinicalEpisodeId: 'ep-orig-1402', admissionDate: '2026-08-10' },
        },
        {
          id: 'd-active',
          movementDate: '2026-08-31',
          originalData: { clinicalEpisodeId: 'ep-orig-1402', admissionDate: '2026-08-29' },
        },
      ],
      transfers: [],
      cma: [],
    } as unknown as Parameters<typeof collectEpisodeArchiveLocalContext>[0];
    expect(collectEpisodeArchiveLocalContext(record1402, 'ep-orig-1402', '2026-09-02')).toEqual({
      contextCaptured: true,
      contextAffectedRange: { from: '2026-08-29', to: '2026-09-02' },
    });
    expect(
      collectEpisodeArchiveLocalContext(record1402, 'ep-absent-1402', '2026-09-02')
    ).toBeUndefined();

    // R14-03: After Explorer detects `data-loss`, Control MUST drop officiality immediately,
    // upgrade its next read to `detail: 'full'` WITHOUT `knownDays`/`knownRevision`, reject any
    // non-full `unchanged` reply, and ONLY restore officiality once a subsequent clean `full` succeeds!
    cache.clear();
    mocks.readProjection.mockReset();
    const offCtrl1403 = mkMonthV3('2026-09', 2, { official: true, fullEvidence: false });
    const offFull1403 = mkMonthV3('2026-09', 2, { official: true, fullEvidence: true });
    mocks.readProjection
      .mockResolvedValueOnce(offCtrl1403)
      .mockRejectedValueOnce(
        Object.assign(new Error('Missing rev'), { code: 'functions/data-loss' })
      )
      .mockResolvedValueOnce({
        ...offCtrl1403,
        state: 'unchanged' as const,
        changedDays: [],
      })
      .mockResolvedValueOnce(offFull1403);
    const { result: ctrlHook1403 } = renderHook(() =>
      useCudyrReport('2026-09-30', loadCudyrReport)
    );
    await waitFor(() =>
      expect(ctrlHook1403.current.data?.officialSnapshot?.version).toBe('off-v3-2')
    );
    // Explorer hits data-loss -> Control hook IMMEDIATELY drops officiality!
    await expect(loadCudyrFullReport('2026-09-01', '2026-09-30')).rejects.toThrow(/Missing rev/);
    await waitFor(() => expect(ctrlHook1403.current.data?.officialSnapshot).toBeUndefined());
    expect(ctrlHook1403.current.data?.coverage.every(d => !d.reconstructionApproval)).toBe(true);
    expect(
      buildCudyrViewModel({
        data: ctrlHook1403.current.data,
        date: '2026-09-30',
        filter: 'all',
        selectedRowKey: '',
        busy: ctrlHook1403.current.busy,
        error: ctrlHook1403.current.error,
      }).isOfficialRepaired
    ).toBe(false);
    // Returning to Control MUST request `detail: 'full'` with empty `knownDays` & NO `knownRevision`,
    // and if server/mock still returned `unchanged` without full evidence it stays unverified!
    const afterLossCtrl = await loadCudyrReport('2026-09-01', '2026-09-30');
    const thirdCallArg = mocks.readProjection.mock.calls[2]?.[0] as {
      detail?: string;
      knownDays?: Record<string, number>;
      knownRevision?: number;
    };
    expect(thirdCallArg.detail).toBe('full');
    expect(thirdCallArg.knownDays).toEqual({});
    expect(thirdCallArg.knownRevision).toBeUndefined();
    expect(afterLossCtrl.readIncomplete).toBe(true);
    expect(afterLossCtrl.officialSnapshot).toBeUndefined();
    expect(cudyrReportIsVerified(afterLossCtrl, false, '')).toBe(false);
    // Once a subsequent clean `full` reply succeeds, officiality recovers cleanly!
    const recoveredCtrl = await loadCudyrReport('2026-09-01', '2026-09-30');
    expect(recoveredCtrl.readIncomplete).toBe(false);
    expect(recoveredCtrl.officialSnapshot?.version).toBe('off-v3-2');
    expect(recoveredCtrl.fullEvidenceLoaded).toBe(true);

    // R15-01 & R15-05 (client): When Control itself receives `readIncomplete: true` (even if a
    // mock still carries `official` / `approved`), it MUST strip official & per-day approvals AND
    // lock `needsFullRevalidation`, upgrading the next Control read to `detail: 'full'`!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readProjection
      .mockResolvedValueOnce(mkMonthV3('2026-09', 2, { official: true, incomplete: true }))
      .mockResolvedValueOnce(mkMonthV3('2026-09', 2, { official: true, fullEvidence: true }));
    const incCtrl1501 = await loadCudyrReport('2026-09-01', '2026-09-30');
    expect(incCtrl1501.readIncomplete).toBe(true);
    expect(incCtrl1501.officialSnapshot).toBeUndefined();
    expect(incCtrl1501.coverage.every(d => !d.reconstructionApproval)).toBe(true);
    expect(cache.needsFullRevalidation('2026-09')).toBe(true);
    const nextCtrl1501 = await loadCudyrReport('2026-09-01', '2026-09-30');
    const secondCallArg1501 = mocks.readProjection.mock.calls[1]?.[0] as {
      detail?: string;
      knownDays?: Record<string, number>;
      knownRevision?: number;
    };
    expect(secondCallArg1501.detail).toBe('full');
    expect(secondCallArg1501.knownDays).toEqual({});
    expect(secondCallArg1501.knownRevision).toBeUndefined();
    expect(nextCtrl1501.fullEvidenceLoaded).toBe(true);
    expect(cache.needsFullRevalidation('2026-09')).toBe(false);

    // R15-04: `CudyrCensusApprovalButton` receiving `functions/data-loss` MUST propagate to
    // shared cache invalidation, stripping verification/export immediately on mounted hooks!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.approve.mockReset();
    mocks.readPending.mockResolvedValue([]);
    mocks.readProjection.mockResolvedValueOnce(
      mkMonthV3('2026-09', 5, { official: false, fullEvidence: false })
    );
    const { result: hook1504 } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrReport));
    await waitFor(() => expect(hook1504.current.data?.monthRevision).toBe(5));
    expect(
      cudyrReportIsVerified(hook1504.current.data, hook1504.current.busy, hook1504.current.error)
    ).toBe(true);
    mocks.approve.mockRejectedValueOnce(
      Object.assign(new Error('Evidencia faltante'), { code: 'functions/data-loss' })
    );
    const { unmount: unmount1504 } = render(
      <CudyrCensusApprovalButton data={hook1504.current.data!} onApproved={vi.fn()} />
    );
    fireEvent.click(screen.getByRole('button', { name: /Aprobar censo reconstruido/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirmar cierre oficial/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/Evidencia faltante/));
    expect(cache.needsFullRevalidation('2026-09')).toBe(true);
    await waitFor(() => expect(hook1504.current.data?.readIncomplete).toBe(true));
    expect(
      cudyrReportIsVerified(hook1504.current.data, hook1504.current.busy, hook1504.current.error)
    ).toBe(false);
    unmount1504();

    // R15-06: Reloading an official month inside `useCudyrReport` when THAT reload rejects with
    // `functions/data-loss` MUST strip `officialSnapshot` AND all 30 `reconstructionApproval`!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readProjection
      .mockResolvedValueOnce(mkMonthV3('2026-09', 6, { official: true, fullEvidence: true }))
      .mockRejectedValueOnce(
        Object.assign(new Error('Missing obs'), { code: 'functions/data-loss' })
      );
    const { result: hook1506 } = renderHook(() =>
      useCudyrReport('2026-09-30', loadCudyrFullReport)
    );
    await waitFor(() => expect(hook1506.current.data?.officialSnapshot?.version).toBe('off-v3-6'));
    await act(async () => {
      await hook1506.current.load('2026-09-01', '2026-09-30');
    });
    expect(hook1506.current.data?.officialSnapshot).toBeUndefined();
    expect(hook1506.current.data?.coverage.every(d => !d.reconstructionApproval)).toBe(true);
    expect(hook1506.current.data?.readIncomplete).toBe(true);

    // R16-01: Cache reuse (`load(..., true)`) MUST keep `busy: true` (locking Excel export)
    // until `readPendingCudyrEpisodes()` settles and applies any local pending overlay!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readPending.mockReset();
    mocks.readPending.mockResolvedValueOnce([]);
    mocks.readProjection.mockResolvedValueOnce(
      mkMonthV3('2026-09', 7, { official: false, fullEvidence: false })
    );
    const { result: hook1601 } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrReport));
    await waitFor(() =>
      expect(
        cudyrReportIsVerified(hook1601.current.data, hook1601.current.busy, hook1601.current.error)
      ).toBe(true)
    );
    let resolvePending1601!: (
      v: Array<{
        clinicalEpisodeId: string;
        dates: string[];
        updatedAt: string;
      }>
    ) => void;
    mocks.readPending.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolvePending1601 = resolve;
        })
    );
    act(() => {
      void hook1601.current.load('2026-09-01', '2026-09-30', true);
    });
    expect(hook1601.current.busy).toBe(true);
    expect(
      cudyrReportIsVerified(hook1601.current.data, hook1601.current.busy, hook1601.current.error)
    ).toBe(false);
    await act(async () => {
      resolvePending1601([
        {
          clinicalEpisodeId: 'ep-r1601-new',
          dates: ['2026-09-01'],
          updatedAt: '2026-10-05T12:00:00Z',
        },
      ]);
      await Promise.resolve();
    });
    await waitFor(() => expect(hook1601.current.busy).toBe(false));
    expect(hook1601.current.data?.localPendingApplied).toBe(true);
    expect(
      cudyrReportIsVerified(hook1601.current.data, hook1601.current.busy, hook1601.current.error)
    ).toBe(false);

    // R16-02: Unmounting `CudyrCensusApprovalButton` while approval is in flight MUST still
    // propagate `functions/data-loss` to shared cache invalidation within the same session scope!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.approve.mockReset();
    mocks.readPending.mockReset();
    mocks.readPending.mockResolvedValue([]);
    mocks.readProjection.mockResolvedValueOnce(
      mkMonthV3('2026-09', 8, { official: false, fullEvidence: false })
    );
    const { result: hook1602 } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrReport));
    await waitFor(() =>
      expect(
        cudyrReportIsVerified(hook1602.current.data, hook1602.current.busy, hook1602.current.error)
      ).toBe(true)
    );
    let rejectApprove1602!: (err: unknown) => void;
    mocks.approve.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectApprove1602 = reject;
        })
    );
    const { unmount: unmount1602 } = render(
      <CudyrCensusApprovalButton data={hook1602.current.data!} onApproved={vi.fn()} />
    );
    fireEvent.click(screen.getByRole('button', { name: /Aprobar censo reconstruido/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirmar cierre oficial/i }));
    await waitFor(() => expect(mocks.approve).toHaveBeenCalledTimes(1));
    // Simulate user navigating to Explorer (unmounting button -> controller.abort()) before rejection!
    unmount1602();
    await act(async () => {
      rejectApprove1602(
        Object.assign(new Error('Falta evidencia'), { code: 'functions/data-loss' })
      );
      await Promise.resolve();
    });
    expect(cache.needsFullRevalidation('2026-09')).toBe(true);
    await waitFor(() => expect(hook1602.current.data?.readIncomplete).toBe(true));
    expect(
      cudyrReportIsVerified(hook1602.current.data, hook1602.current.busy, hook1602.current.error)
    ).toBe(false);

    // R16-03: Concurrent higher v3 rev 3 cached by Read B MUST NOT be promoted over Read A's
    // incomplete rev 2 reply after Read A invalidates evidence (`needsFullRevalidation: true`)!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readPending.mockResolvedValue([]);
    let resolveReadA1603!: (v: unknown) => void;
    const rev2Incomplete1603 = await mkMonthV3('2026-09', 2, {
      official: false,
      incomplete: true,
    });
    const rev3Clean1603 = await mkMonthV3('2026-09', 3, {
      official: false,
      fullEvidence: false,
    });
    mocks.readProjection
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveReadA1603 = resolve;
          })
      )
      .mockResolvedValueOnce(rev3Clean1603);
    const readAPromise1603 = loadCudyrReport('2026-09-01', '2026-09-30');
    const readBResult1603 = await loadCudyrReport('2026-09-01', '2026-09-30');
    expect(readBResult1603.monthRevision).toBe(3);
    expect(readBResult1603.readIncomplete).toBe(false);
    resolveReadA1603(rev2Incomplete1603);
    const readAResult1603 = await readAPromise1603;
    expect(cache.needsFullRevalidation('2026-09')).toBe(true);
    expect(readAResult1603.readIncomplete).toBe(true);
    expect(cudyrReportIsVerified(readAResult1603, false, '')).toBe(false);

    // R17-01: Control holds official month -> Explorer starts `full` read -> Explorer unmounts
    // before RPC rejects with `functions/data-loss` -> Control MUST lose verified/export state!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readPending.mockReset();
    mocks.readPending.mockResolvedValue([]);
    let rejectExp1701!: (err: unknown) => void;
    mocks.readProjection
      .mockResolvedValueOnce(mkMonthV3('2026-09', 10, { official: true, fullEvidence: false }))
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectExp1701 = reject;
          })
      );
    const { result: ctrl1701 } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrReport));
    await waitFor(() => expect(ctrl1701.current.data?.officialSnapshot?.version).toBe('off-v3-10'));
    expect(
      cudyrReportIsVerified(ctrl1701.current.data, ctrl1701.current.busy, ctrl1701.current.error)
    ).toBe(true);
    const exp1701 = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
    await waitFor(() => expect(mocks.readProjection).toHaveBeenCalledTimes(2));
    exp1701.unmount();
    await act(async () => {
      rejectExp1701(Object.assign(new Error('Missing doc'), { code: 'functions/data-loss' }));
      await Promise.resolve();
    });
    expect(cache.needsFullRevalidation('2026-09')).toBe(true);
    await waitFor(() => expect(ctrl1701.current.data?.readIncomplete).toBe(true));
    expect(ctrl1701.current.data?.officialSnapshot).toBeUndefined();
    expect(
      cudyrReportIsVerified(ctrl1701.current.data, ctrl1701.current.busy, ctrl1701.current.error)
    ).toBe(false);

    // R17-02: Delayed Policy v2 reply encountering cached v3 rev 8 with `cacheVerificationRequired`
    // MUST NOT promote rev 8 or clear its verification lock without a fresh authoritative read!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readPending.mockResolvedValue([]);
    let resolveDelayedV2!: (v: unknown) => void;
    const rev8Clean1702 = await mkMonthV3('2026-09', 8, { official: false, fullEvidence: false });
    const rev9Fresh1702 = await mkMonthV3('2026-09', 9, { official: false, fullEvidence: false });
    mocks.readProjection
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveDelayedV2 = resolve;
          })
      )
      .mockResolvedValueOnce(rev8Clean1702)
      .mockResolvedValueOnce(rev9Fresh1702);
    const delayedV2Promise = loadCudyrReport('2026-09-01', '2026-09-30');
    await loadCudyrReport('2026-09-01', '2026-09-30');
    cache.requireVerification();
    expect(
      (cache.getFullMonth('2026-09') as { cacheVerificationRequired?: boolean })
        ?.cacheVerificationRequired
    ).toBe(true);
    const v2Body1702 = {
      schemaVersion: 1,
      policyVersion: 2,
      from: '2026-09-01',
      to: '2026-09-30',
      generatedAt: '2026-10-01T10:00:00Z',
      rows: [],
      coverage: Array.from({ length: 30 }, (_, idx) => ({
        date: `2026-09-${String(idx + 1).padStart(2, '0')}`,
        state: 'disponible',
        lastSyncedAt: '',
        runId: '',
        reconstructionApproval: {
          approvedAt: '2026-10-01T10:00:00Z',
          approvedBy: 'Admin',
          reason: 'OK',
        },
      })),
      observations: [],
      captures: [],
      corrections: [],
      dischargeAudit: [],
      issues: [],
    };
    const packedV2_1702 = gzipSync(Buffer.from(JSON.stringify(v2Body1702)));
    const v2Digest1702 = createHash('sha256')
      .update(JSON.stringify(['sv-r1702', v2Body1702]))
      .digest('hex');
    resolveDelayedV2({
      policyVersion: 2,
      official: {
        state: 'ready',
        month: '2026-09',
        sourceVersion: 'sv-r1702',
        version: v2Digest1702,
        savedAt: '2026-10-01T10:00:00Z',
        savedBy: { uid: 'u1', email: 'u1@hhr.cl', name: 'Admin' },
        encoding: 'gzip-base64',
        report: Buffer.from(packedV2_1702).toString('base64'),
      },
    });
    const resolved1702 = await delayedV2Promise;
    expect(mocks.readProjection).toHaveBeenCalledTimes(3);
    expect(resolved1702.monthRevision).toBe(9);

    // R17-03 & R18-08: Read A (`rev 2`) suspended on `readPending` while Read B stores `rev 3` and
    // `requireVerification()` marks `rev 3` unverified MUST NOT show displaced `rev 2` as verified
    // (providing all 4 valid responses so no mock TypeError masks the real protection)!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readPending.mockReset();
    let resolvePending1703!: (v: never[]) => void;
    const rev2Clean1703 = await mkMonthV3('2026-09', 2, { official: false, fullEvidence: false });
    const rev3Clean1703 = await mkMonthV3('2026-09', 3, { official: false, fullEvidence: false });
    mocks.readProjection
      .mockResolvedValueOnce(rev2Clean1703)
      .mockResolvedValueOnce(rev3Clean1703)
      .mockResolvedValueOnce(rev2Clean1703)
      .mockResolvedValueOnce(rev2Clean1703);
    mocks.readPending
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolvePending1703 = resolve;
          })
      )
      .mockResolvedValue([]);
    const { result: hook1703 } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrReport));
    await waitFor(() => expect(mocks.readProjection).toHaveBeenCalledTimes(1));
    await loadCudyrReport('2026-09-01', '2026-09-30');
    cache.requireVerification();
    await act(async () => {
      resolvePending1703([]);
      await Promise.resolve();
    });
    await waitFor(() => expect(hook1703.current.busy).toBe(false));
    expect(hook1703.current.error).not.toMatch(/TypeError/i);
    expect(
      cudyrReportIsVerified(hook1703.current.data, hook1703.current.busy, hook1703.current.error)
    ).toBe(false);

    // R17-04: Multi-month `2026-09-30..2026-10-01` throwing `functions/data-loss` ONLY for
    // October MUST keep September official & verified in Control!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readPending.mockResolvedValue([]);
    const sepOfficial1704 = await mkMonthV3('2026-09', 11, { official: true, fullEvidence: false });
    mocks.readProjection.mockImplementation(async (params: { month: string }) => {
      if (params.month === '2026-09') return sepOfficial1704;
      throw Object.assign(new Error('Oct corrupt'), { code: 'functions/data-loss' });
    });
    const { result: ctrl1704 } = renderHook(() => useCudyrReport('2026-09-30', loadCudyrReport));
    await waitFor(() => expect(ctrl1704.current.data?.officialSnapshot?.version).toBe('off-v3-11'));
    const { result: range1704 } = renderHook(() =>
      useCudyrReport('2026-09-30', loadCudyrFullReport)
    );
    await act(async () => {
      await range1704.current.load('2026-09-30', '2026-10-01');
    });
    expect(cache.needsFullRevalidation('2026-10')).toBe(true);
    expect(cache.needsFullRevalidation('2026-09')).toBe(false);
    expect(ctrl1704.current.data?.officialSnapshot?.version).toBe('off-v3-11');
    expect(ctrl1704.current.data?.readIncomplete).toBe(false);
    expect(
      cudyrReportIsVerified(ctrl1704.current.data, ctrl1704.current.busy, ctrl1704.current.error)
    ).toBe(true);

    // R18-04: Identical re-read of September official MUST NOT bump `supersededSeq`, so a combined
    // Sep-Oct fallback preserves September's approvals when October fails!
    const seqBeforeSamePut = cache.currentSeq();
    await loadCudyrReport('2026-09-01', '2026-09-30');
    expect(cache.supersededSince('2026-09', seqBeforeSamePut)).toBe(false);

    // R18-02 & R19-06: `recoverCudyrMonthlyReports` MUST pass `startedAtSeq` into `cache.put()` so
    // a recovery suspended on `ports.load` NEVER clears `needsFullRevalidation` or restores
    // `fullEvidenceLoaded: true` after concurrent `data-loss` (verified with valid `report.patients`)!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readPending.mockResolvedValue([]);
    const fullRev12_1802 = await mkMonthV3('2026-09', 12, { official: false, fullEvidence: true });
    (fullRev12_1802.days['2026-09-01'] as Record<string, unknown>).state = 'pending';
    (fullRev12_1802.days['2026-09-01'] as Record<string, unknown>).needsEloisa = true;
    (fullRev12_1802.days['2026-09-01'] as Record<string, unknown>).approvable = false;
    mocks.readProjection.mockResolvedValue(fullRev12_1802);
    let resolveLoad1802!: (v: unknown[]) => void;
    const recoveryPromise1802 = recoverCudyrMonthlyReports(
      '2026-09',
      new AbortController().signal,
      vi.fn(),
      {
        readCensus: loadCudyrReport,
        load: vi
          .fn()
          .mockImplementationOnce(
            () =>
              new Promise(resolve => {
                resolveLoad1802 = resolve;
              })
          )
          .mockResolvedValue([]),
        fetchReport: vi.fn().mockRejectedValue(new Error('No extension')),
        save: vi.fn(),
        readFile: vi.fn(),
        archive: vi.fn(),
      } as never,
      new Date('2026-10-05T18:00:00Z')
    );
    await waitFor(() => expect(resolveLoad1802).toBeTypeOf('function'));
    cache.invalidateFullEvidence('2026-09');
    expect(cache.needsFullRevalidation('2026-09')).toBe(true);
    resolveLoad1802([
      {
        id: 'supp-2026-09',
        month: '2026-09',
        bytesVerified: true,
        importedAt: '2026-10-05T12:00:00Z',
        capture: {
          source: 'extension_monthly_report',
          observedAt: '2026-10-05T12:00:00Z',
          status: 'observed',
        },
        report: {
          month: '2026-09',
          patients: [],
        },
      },
    ]);
    const recoveryRes1802 = await recoveryPromise1802;
    // R19-06 proof: `verifyCudyrMonthlySources` succeeded and reached `remember()` (not `catch`)!
    expect(recoveryRes1802.verificationResult).toBeDefined();
    expect(cache.needsFullRevalidation('2026-09')).toBe(true);
    expect(cache.getFullMonth('2026-09')?.fullEvidenceLoaded).toBe(false);
    expect(recoveryRes1802.verificationError).toBeTruthy();

    // R19-04: Suspended recovery on rev 12 MUST converge to `remainingDays: []` when concurrent
    // rev 13 makes the month official (instead of returning stale pending days from rev 12)!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readPending.mockResolvedValue([]);
    const rev12Pending1904 = await mkMonthV3('2026-09', 12, {
      official: false,
      fullEvidence: false,
    });
    (rev12Pending1904.days['2026-09-01'] as Record<string, unknown>).state = 'pending';
    (rev12Pending1904.days['2026-09-01'] as Record<string, unknown>).needsEloisa = true;
    (rev12Pending1904.days['2026-09-01'] as Record<string, unknown>).approvable = false;
    const rev13Official1904 = await mkMonthV3('2026-09', 13, {
      official: true,
      fullEvidence: true,
    });
    mocks.readProjection
      .mockResolvedValueOnce(rev12Pending1904)
      .mockResolvedValueOnce(rev13Official1904);
    let resolveLoad1904!: (v: unknown[]) => void;
    const recoveryPromise1904 = recoverCudyrMonthlyReports(
      '2026-09',
      new AbortController().signal,
      vi.fn(),
      {
        readCensus: loadCudyrReport,
        load: vi
          .fn()
          .mockImplementationOnce(
            () =>
              new Promise(resolve => {
                resolveLoad1904 = resolve;
              })
          )
          .mockResolvedValue([]),
        fetchReport: vi.fn().mockRejectedValue(new Error('No extension')),
        save: vi.fn(),
        readFile: vi.fn(),
        archive: vi.fn(),
      } as never,
      new Date('2026-10-05T18:00:00Z')
    );
    await waitFor(() => expect(resolveLoad1904).toBeTypeOf('function'));
    await loadCudyrFullReport('2026-09-01', '2026-09-30');
    resolveLoad1904([
      {
        id: 'supp-2026-09-b',
        month: '2026-09',
        bytesVerified: true,
        importedAt: '2026-10-05T12:00:00Z',
        capture: {
          source: 'extension_monthly_report',
          observedAt: '2026-10-05T12:00:00Z',
          status: 'observed',
        },
        report: {
          month: '2026-09',
          patients: [],
        },
      },
    ]);
    const recoveryRes1904 = await recoveryPromise1904;
    expect(recoveryRes1904.verificationResult).toBeDefined();
    expect(recoveryRes1904.remainingDays).toEqual([]);
    expect(recoveryRes1904.verificationError).toBeUndefined();

    // R19-03: Combined Sep-Oct full view where October returns `readIncomplete: true` (while
    // September stays official v3) MUST preserve September's valid approvals in the fallback!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readPending.mockResolvedValue([]);
    const sepOff1903 = await mkMonthV3('2026-09', 15, { official: true, fullEvidence: true });
    const octClean1903 = await mkMonthV3('2026-10', 1, { official: false, fullEvidence: true });
    const octInc1903 = await mkMonthV3('2026-10', 1, {
      official: false,
      fullEvidence: false,
      incomplete: true,
    });
    let octCallCount1903 = 0;
    mocks.readProjection.mockImplementation(async (params: { month: string }) => {
      if (params.month === '2026-09') return sepOff1903;
      octCallCount1903 += 1;
      return octCallCount1903 === 1 ? octClean1903 : octInc1903;
    });
    const { result: comb1903 } = renderHook(() =>
      useCudyrReport('2026-09-30', loadCudyrFullReport)
    );
    await act(async () => {
      await comb1903.current.load('2026-09-30', '2026-10-01');
    });
    expect(comb1903.current.data?.officialMonths).toEqual(['2026-09']);
    await act(async () => {
      await comb1903.current.load('2026-09-30', '2026-10-01');
    });
    expect(comb1903.current.data?.readIncomplete).toBe(true);
    expect(comb1903.current.data?.officialMonths).toEqual(['2026-09']);
    expect(
      comb1903.current.data?.coverage.find(d => d.date === '2026-09-30')?.reconstructionApproval
    ).toBeDefined();

    // R20-04: Even when ONLY the combined Sep-Oct entry remains in cache (single-month Sep evicted
    // or absent), an identical re-read of September MUST NOT bump `supersededSeq['2026-09']`!
    cache.clear();
    const combinedOnly2004 = comb1903.current.data!;
    cache.put({
      ...combinedOnly2004,
      readIncomplete: false,
      issues: [],
      monthIssues: [],
      dayIssues: {},
    });
    const seq2004 = cache.currentSeq();
    const sepPut2004 = await loadCudyrReport('2026-09-01', '2026-09-30');
    expect(sepPut2004.officialSnapshot?.version).toBe('off-v3-15');
    expect(cache.supersededSince('2026-09', seq2004)).toBe(false);

    // R20-06: After `invalidateFullEvidence` + clean `full` revalidation of the SAME rev 12
    // (which clears `fullRevalidationSeq`), an obsolete pre-invalidation recovery finishing later
    // MUST NOT overwrite or degrade `fullEvidenceLoaded: true` / `cacheVerificationRequired: false`!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readPending.mockResolvedValue([]);
    const rev12Full2006 = await mkMonthV3('2026-09', 12, { official: false, fullEvidence: true });
    (rev12Full2006.days['2026-09-01'] as Record<string, unknown>).state = 'pending';
    (rev12Full2006.days['2026-09-01'] as Record<string, unknown>).needsEloisa = true;
    (rev12Full2006.days['2026-09-01'] as Record<string, unknown>).approvable = false;
    mocks.readProjection.mockResolvedValue(rev12Full2006);
    let resolveLoad2006!: (v: unknown[]) => void;
    const recoveryPromise2006 = recoverCudyrMonthlyReports(
      '2026-09',
      new AbortController().signal,
      vi.fn(),
      {
        readCensus: loadCudyrReport,
        load: vi
          .fn()
          .mockImplementationOnce(
            () =>
              new Promise(resolve => {
                resolveLoad2006 = resolve;
              })
          )
          .mockResolvedValue([]),
        fetchReport: vi.fn().mockRejectedValue(new Error('No extension')),
        save: vi.fn(),
        readFile: vi.fn(),
        archive: vi.fn(),
      } as never,
      new Date('2026-10-05T18:00:00Z')
    );
    await waitFor(() => expect(resolveLoad2006).toBeTypeOf('function'));
    // Invalidate AND then cleanly revalidate SAME rev 12 via `loadCudyrFullReport`!
    cache.invalidateFullEvidence('2026-09');
    expect(cache.needsFullRevalidation('2026-09')).toBe(true);
    const reval2006 = await loadCudyrFullReport('2026-09-01', '2026-09-30');
    expect(reval2006.fullEvidenceLoaded).toBe(true);
    expect(cache.needsFullRevalidation('2026-09')).toBe(false);
    // Now obsolete step-1 recovery completes — MUST NOT degrade the freshly revalidated cache!
    resolveLoad2006([
      {
        id: 'supp-2026-09-r2006',
        month: '2026-09',
        bytesVerified: true,
        importedAt: '2026-10-05T12:00:00Z',
        capture: {
          source: 'extension_monthly_report',
          observedAt: '2026-10-05T12:00:00Z',
          status: 'observed',
        },
        report: {
          month: '2026-09',
          patients: [],
        },
      },
    ]);
    await recoveryPromise2006;
    const cachedAfter2006 = cache.getFullMonth('2026-09') as
      (CudyrReportDataset & { cacheVerificationRequired?: boolean }) | undefined;
    expect(cachedAfter2006?.fullEvidenceLoaded).toBe(true);
    expect(cachedAfter2006?.cacheVerificationRequired).toBe(false);

    // R21-01: When ONLY a combined Sep-Oct entry remains (carrying Sep rev 15 with official
    // withdrawn, single-month Sep evicted), a delayed single-month Sep rev 14 official reply MUST
    // be rejected by `put()` (NEVER restoring obsolete rev 14 official)!
    cache.clear();
    const combinedRev15NoOff: CudyrReportDataset = {
      ...combinedOnly2004,
      officialSnapshot: undefined,
      officialMonths: undefined,
      officialMonthVersions: undefined,
      monthRevisions: { '2026-09': 15, '2026-10': 1 },
      readIncomplete: false,
      issues: [],
      monthIssues: [],
      dayIssues: {},
    };
    cache.put(combinedRev15NoOff);
    const staleRev14Off: CudyrReportDataset = {
      ...sepPut2004,
      monthRevision: 14,
      officialSnapshot: { version: 'off-v3-14', savedAt: '2026-10-04T18:00:00Z' },
    };
    const put2101 = cache.put(staleRev14Off);
    expect(put2101.accepted).toBe(false);
    expect(put2101.newerCached?.monthRevisions?.['2026-09']).toBe(15);
    expect(cache.getFullMonth('2026-09')).toBeUndefined();

    // R22-01: Combined multi-month range with Policy v2 (Sep) + Policy v3 (Oct) MUST NOT roll back
    // to an older v2 version after single-month entries are evicted by LRU (both `cache.put()` AND
    // `loadCudyrFullReport` resuming after a suspended `readPending`)!
    cache.clear();
    const mkV2Reply2201 = (sourceVersion: string, savedAt: string) => {
      const ds = {
        ...makeFullMonthV3Dataset(1),
        from: '2026-09-01',
        to: '2026-09-30',
        policyVersion: undefined,
        monthRevision: undefined,
        generatedAt: savedAt,
        coverage: Array.from({ length: 30 }, (_, i) => ({
          date: `2026-09-${String(i + 1).padStart(2, '0')}`,
          state: 'disponible' as const,
          lastSyncedAt: '',
          runId: '',
          reconstructionApproval: { approvedAt: savedAt, approvedBy: 'Admin', reason: 'Oficial' },
        })),
      };
      const packed = gzipSync(Buffer.from(JSON.stringify(ds), 'utf8')).toString('base64');
      const version = createHash('sha256')
        .update(JSON.stringify([sourceVersion, JSON.parse(JSON.stringify(ds))]))
        .digest('hex');
      return {
        version,
        reply: {
          policyVersion: 2 as const,
          official: { state: 'ready' as const, sourceVersion, version, savedAt, report: packed },
        },
      };
    };
    const v2Old2201 = mkV2Reply2201('sv-r2201-old', '2026-10-02T10:00:00.000Z');
    const v2New2201 = mkV2Reply2201('sv-r2201-new', '2026-10-03T10:00:00.000Z');
    const octArchive2201 = { date: '2026-10-01', state: 'pending' as const, reason: 'Pendiente' };
    const octCoverage2201 = {
      date: '2026-10-01',
      state: 'disponible' as const,
      lastSyncedAt: '2026-10-01T18:00:00.000Z',
      runId: 'r1',
    };
    const octFp2201 = 'b'.repeat(64);
    const octV32201 = {
      policyVersion: 3 as const,
      state: 'ready' as const,
      month: '2026-10',
      revision: 1,
      reviewRevision: 1,
      generatedAt: '2026-10-01T18:00:00.000Z',
      days: {
        '2026-10-01': {
          date: '2026-10-01',
          revision: 1,
          fingerprint: octFp2201,
          contentDigest: syncDayContentDigest({
            date: '2026-10-01',
            rows: [],
            coverage: octCoverage2201,
            archive: octArchive2201,
          }),
          state: 'pending' as const,
          archiveState: 'missing' as const,
          censusAccepted: true,
          approvable: false,
          needsEloisa: true,
          eligible: 0,
          categorized: 0,
          review: 0,
          excluded: 0,
        },
      },
      changedDays: [
        {
          date: '2026-10-01',
          revision: 1,
          fingerprint: octFp2201,
          rows: [],
          coverage: octCoverage2201,
          archive: octArchive2201,
          exclusions: [],
          issues: [],
        },
      ],
      removedDates: [],
      evidence: { observations: [], captures: [], corrections: [], dischargeAudit: [] },
      monthIssues: [],
      readIncomplete: false,
    };
    const startedSeq2201 = cache.currentSeq();
    let resolvePending2201!: (v: unknown[]) => void;
    mocks.readPending
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolvePending2201 = resolve;
          })
      )
      .mockResolvedValueOnce([]);
    mocks.readProjection.mockReset();
    mocks.readProjection.mockImplementation(async (params: { month: string }) => {
      if (params.month === '2026-10') return octV32201;
      const sepCalls = mocks.readProjection.mock.calls.filter(
        c => c[0]?.month === '2026-09'
      ).length;
      return sepCalls === 1 ? v2Old2201.reply : v2New2201.reply;
    });
    const firstQuery2201 = loadCudyrFullReport('2026-09-30', '2026-10-01');
    await waitFor(() => expect(resolvePending2201).toBeTypeOf('function'));
    // Second concurrent query completes with `v2-new` and stores combined Sep-Oct!
    const secondQuery2201 = await loadCudyrFullReport('2026-09-30', '2026-10-01');
    expect(secondQuery2201.officialMonthVersions?.['2026-09']).toBe(v2New2201.version);
    expect({
      readIncomplete: secondQuery2201.readIncomplete,
      issues: secondQuery2201.issues,
    }).toEqual({ readIncomplete: false, issues: [] });
    expect(cache.put(secondQuery2201)).toMatchObject({ accepted: true });
    // Evict single-month entries via 11 unrelated puts while retaining the newer combined entry.
    for (let k = 1; k <= 11; k += 1) {
      const m = `2025-${String(k).padStart(2, '0')}`;
      cache.put({
        schemaVersion: 1,
        policyVersion: 3,
        from: `${m}-01`,
        to: `${m}-28`,
        generatedAt: '2026-10-05T18:05:00.000Z',
        monthRevision: 1,
        rows: [],
        coverage: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      });
    }
    expect(cache.getFullMonth('2026-09')).toBeUndefined();
    // Direct `cache.put` of an older combined v2 with `startedSeq2201` MUST be rejected!
    const putStaleCombined2201 = cache.put(
      {
        ...secondQuery2201,
        officialMonthVersions: { '2026-09': v2Old2201.version },
      },
      { startedAtSeq: startedSeq2201 }
    );
    expect(putStaleCombined2201.accepted).toBe(false);
    // Now resume first query's suspended `readPending` — MUST refresh to `v2-new` (NEVER `v2-old` verified)!
    resolvePending2201([]);
    const resolvedFirst2201 = await firstQuery2201;
    expect(resolvedFirst2201.officialMonthVersions?.['2026-09']).toBe(v2New2201.version);
    expect(cudyrReportIsVerified(resolvedFirst2201, false, '')).toBe(true);

    // R22-05: A late `functions/data-loss` from a suspended `loadCudyrFullReport` MUST NOT
    // invalidate a strictly newer concurrent Policy v2 official installed in the shared cache!
    cache.clear();
    mocks.readProjection.mockReset();
    let rejectFull2205!: (err: unknown) => void;
    mocks.readProjection.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFull2205 = reject;
        })
    );
    const pendingFull2205 = loadCudyrFullReport('2026-09-01', '2026-09-30');
    await waitFor(() => expect(rejectFull2205).toBeTypeOf('function'));
    cache.put({
      schemaVersion: 1,
      policyVersion: 2,
      from: '2026-09-01',
      to: '2026-09-30',
      generatedAt: '2026-10-05T19:00:00.000Z',
      officialSnapshot: { version: 'v2-concurrent-2205', savedAt: '2026-10-05T19:00:00.000Z' },
      rows: [],
      coverage: [],
      observations: [],
      captures: [],
      corrections: [],
      dischargeAudit: [],
      issues: [],
    });
    rejectFull2205(Object.assign(new Error('Late data-loss'), { code: 'functions/data-loss' }));
    await expect(pendingFull2205).rejects.toThrow(/Late data-loss/);
    expect(cache.needsFullRevalidation('2026-09')).toBe(false);
    expect(cache.getFullMonth('2026-09')?.officialSnapshot?.version).toBe('v2-concurrent-2205');

    // R23-01: Even after 12 unrelated LRU inserts evict EVERY payload entry for `2026-09`
    // (single-month AND combined!), a suspended rev 5 official read MUST NOT roll back rev 6
    // non-official (via LRU-independent `monthWatermarks`)!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readPending.mockResolvedValue([]);
    const mkFullV32301 = (rev: number, official: boolean) => {
      const days: Record<string, Record<string, unknown>> = {};
      const changedDays = [];
      for (let d = 1; d <= 30; d += 1) {
        const date = `2026-09-${String(d).padStart(2, '0')}`;
        const cov = { date, state: 'disponible' as const, lastSyncedAt: '', runId: '' };
        const arch = { date, state: 'complete' as const, reason: 'OK' };
        days[date] = {
          date,
          revision: rev,
          fingerprint: 'c'.repeat(64),
          contentDigest: syncDayContentDigest({ date, rows: [], coverage: cov, archive: arch }),
          state: 'conforme',
          archiveState: 'complete',
          censusAccepted: true,
          approvable: true,
          needsEloisa: false,
          eligible: 0,
          categorized: 0,
          review: 0,
          excluded: 0,
          ...(official
            ? { approved: { approvedAt: '2026-10-05T18:00:00Z', approvedBy: 'Enf', reason: 'OK' } }
            : {}),
        };
        changedDays.push({
          date,
          revision: rev,
          fingerprint: 'c'.repeat(64),
          rows: [],
          coverage: cov,
          archive: arch,
          exclusions: [],
          issues: [],
        });
      }
      return {
        policyVersion: 3 as const,
        state: 'ready' as const,
        month: '2026-09',
        revision: rev,
        reviewRevision: official ? 1 : 2,
        generatedAt: '2026-10-05T18:00:00Z',
        days,
        changedDays,
        removedDates: [],
        monthIssues: [],
        evidence: { observations: [], captures: [], corrections: [], dischargeAudit: [] },
        ...(official
          ? { official: { version: `off-v3-${rev}`, savedAt: '2026-10-05T18:00:00Z' } }
          : {}),
        readIncomplete: false,
      };
    };
    const rev5Off2301 = mkFullV32301(5, true);
    const rev6NoOff2301 = mkFullV32301(6, false);
    let resolveRev52301!: (v: unknown) => void;
    mocks.readProjection
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveRev52301 = resolve;
          })
      )
      .mockResolvedValueOnce(rev6NoOff2301)
      .mockResolvedValueOnce(rev6NoOff2301);
    const suspendedRev5 = loadCudyrFullReport('2026-09-01', '2026-09-30');
    await waitFor(() => expect(resolveRev52301).toBeTypeOf('function'));
    const freshRev6 = await loadCudyrFullReport('2026-09-01', '2026-09-30');
    expect(freshRev6.monthRevision).toBe(6);
    expect(freshRev6.officialSnapshot).toBeUndefined();
    // Insert 12 other months -> evict ALL 2026-09 payload entries from the 12-slot LRU!
    for (let k = 1; k <= 12; k += 1) {
      const m = `2024-${String(k).padStart(2, '0')}`;
      cache.put({
        schemaVersion: 1,
        policyVersion: 3,
        from: `${m}-01`,
        to: `${m}-28`,
        generatedAt: '2026-10-05T18:10:00.000Z',
        monthRevision: 1,
        rows: [],
        coverage: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      });
    }
    expect(cache.getFullMonth('2026-09')).toBeUndefined();
    resolveRev52301(rev5Off2301);
    const settledRev5 = await suspendedRev5;
    expect(settledRev5.monthRevision).toBe(6);
    expect(settledRev5.officialSnapshot).toBeUndefined();
    expect(cudyrReportIsVerified(settledRev5, false, '')).toBe(true);
    expect(cache.getFullMonth('2026-09')?.monthRevision).toBe(6);

    // R23-05: `useCudyrReport` `catch` block MUST also respect `hasNewerPolicyV2Since` so a late
    // `functions/data-loss` from a suspended `loadCudyrFullReport` never strips a concurrent Policy v2!
    cache.clear();
    mocks.readProjection.mockReset();
    let rejectHook2305!: (err: unknown) => void;
    mocks.readProjection.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectHook2305 = reject;
        })
    );
    const hook2305 = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
    await waitFor(() => expect(rejectHook2305).toBeTypeOf('function'));
    cache.put({
      schemaVersion: 1,
      policyVersion: 2,
      from: '2026-09-01',
      to: '2026-09-30',
      generatedAt: '2026-10-05T20:00:00.000Z',
      officialSnapshot: { version: 'v2-hook-2305', savedAt: '2026-10-05T20:00:00.000Z' },
      rows: [],
      coverage: [],
      observations: [],
      captures: [],
      corrections: [],
      dischargeAudit: [],
      issues: [],
    });
    await act(async () => {
      rejectHook2305(
        Object.assign(new Error('Late hook data-loss'), { code: 'functions/data-loss' })
      );
    });
    await waitFor(() => expect(hook2305.result.current.busy).toBe(false));
    expect(cache.needsFullRevalidation('2026-09')).toBe(false);
    expect(cache.getFullMonth('2026-09')?.officialSnapshot?.version).toBe('v2-hook-2305');
    expect(hook2305.result.current.data?.officialSnapshot?.version).toBe('v2-hook-2305');
    // R24-08: When the valid newer concurrent Policy v2 covers the full desired range, the hook
    // MUST also clear the displaced old request's error so `cudyrReportIsVerified` returns `true`!
    expect(hook2305.result.current.error).toBe('');
    expect(
      cudyrReportIsVerified(
        hook2305.result.current.data,
        hook2305.result.current.busy,
        hook2305.result.current.error
      )
    ).toBe(true);
    hook2305.unmount();

    // R24-02: An unversioned legacy reconstruction MUST NEVER erase an authoritative v3 watermark,
    // AND `legacyFallbackAllowed` MUST refuse fallback on `functions/invalid-argument` when a v3
    // watermark already exists (even after 12 LRU inserts evicted the payload)!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readProjection.mockResolvedValueOnce(rev6NoOff2301);
    const v3Loaded2402 = await loadCudyrFullReport('2026-09-01', '2026-09-30');
    expect(v3Loaded2402.monthRevision).toBe(6);
    for (let k = 1; k <= 12; k += 1) {
      const m = `2023-${String(k).padStart(2, '0')}`;
      cache.put({
        schemaVersion: 1,
        policyVersion: 3,
        from: `${m}-01`,
        to: `${m}-28`,
        generatedAt: '2026-10-05T18:20:00.000Z',
        monthRevision: 1,
        rows: [],
        coverage: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      });
    }
    expect(cache.getFullMonth('2026-09')).toBeUndefined();
    expect(cache.hasAuthoritativeV3('2026-09')).toBe(true);
    // Direct put of unversioned legacy reconstruction MUST be rejected & leave rev 6 watermark intact!
    const putLegacy2402 = cache.put({
      schemaVersion: 1,
      from: '2026-09-01',
      to: '2026-09-30',
      generatedAt: '2026-10-05T18:25:00.000Z',
      rows: [],
      coverage: [],
      observations: [],
      captures: [],
      corrections: [],
      dischargeAudit: [],
      issues: [],
    });
    expect(putLegacy2402.accepted).toBe(false);
    expect(cache.getMonthWatermark('2026-09')?.monthRevision).toBe(6);
    // `functions/invalid-argument` MUST reject instead of falling back to legacy reconstruction!
    mocks.readProjection.mockRejectedValueOnce(
      Object.assign(new Error('Invalid argument'), { code: 'functions/invalid-argument' })
    );
    await expect(loadCudyrFullReport('2026-09-01', '2026-09-30')).rejects.toThrow(
      /Invalid argument/
    );

    // R24-05: Old v2 (`v2-old`) visible -> reload suspended -> `v2-new` installed then evicted by
    // 12 LRU inserts -> reload rejects with `data-loss` -> cache watermark stays protected AND
    // visible fallback MUST strip displaced `v2-old` `officialSnapshot` + `reconstructionApproval`!
    cache.clear();
    mocks.readProjection.mockReset();
    const v2Old2405: CudyrReportDataset = {
      schemaVersion: 1,
      policyVersion: 2,
      from: '2026-09-01',
      to: '2026-09-30',
      generatedAt: '2026-10-02T10:00:00.000Z',
      officialSnapshot: { version: 'v2-old-2405', savedAt: '2026-10-02T10:00:00.000Z' },
      rows: [],
      coverage: [
        {
          date: '2026-09-01',
          state: 'disponible',
          lastSyncedAt: '',
          runId: '',
          reconstructionApproval: {
            approvedAt: '2026-10-02T10:00:00.000Z',
            approvedBy: 'Admin',
            reason: 'Old v2',
          },
        },
      ],
      observations: [],
      captures: [],
      corrections: [],
      dischargeAudit: [],
      issues: [],
    };
    cache.put(v2Old2405);
    let reject2405!: (err: unknown) => void;
    mocks.readProjection.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          reject2405 = reject;
        })
    );
    const hook2405 = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
    await waitFor(() => expect(reject2405).toBeTypeOf('function'));
    cache.put({
      ...v2Old2405,
      generatedAt: '2026-10-03T10:00:00.000Z',
      officialSnapshot: { version: 'v2-new-2405', savedAt: '2026-10-03T10:00:00.000Z' },
    });
    for (let k = 1; k <= 12; k += 1) {
      const m = `2022-${String(k).padStart(2, '0')}`;
      cache.put({
        schemaVersion: 1,
        policyVersion: 3,
        from: `${m}-01`,
        to: `${m}-28`,
        generatedAt: '2026-10-05T18:30:00.000Z',
        monthRevision: 1,
        rows: [],
        coverage: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      });
    }
    await act(async () => {
      reject2405(Object.assign(new Error('Displaced data-loss'), { code: 'functions/data-loss' }));
    });
    await waitFor(() => expect(hook2405.result.current.busy).toBe(false));
    expect(cache.needsFullRevalidation('2026-09')).toBe(false);
    expect(hook2405.result.current.data?.officialSnapshot).toBeUndefined();
    expect(hook2405.result.current.data?.coverage[0]?.reconstructionApproval).toBeUndefined();
    hook2405.unmount();

    // R24-06: Multi-month `2026-09-30..2026-10-01`: Sep v3 official succeeds, Oct gets concurrent
    // v2 installed and Oct's suspended read rejects with `functions/data-loss` -> NEITHER Oct
    // (protected v2) NOR healthy sibling Sep (v3 official) may be invalidated!
    cache.clear();
    mocks.readProjection.mockReset();
    let rejectOct2406!: (err: unknown) => void;
    mocks.readProjection.mockImplementation((params: { month: string }) => {
      if (params.month === '2026-09') return Promise.resolve(rev5Off2301);
      return new Promise((_resolve, reject) => {
        rejectOct2406 = reject;
      });
    });
    const hook2406 = renderHook(() => useCudyrReport('2026-10-01', loadCudyrFullReport));
    await act(async () => {
      void hook2406.result.current.load('2026-09-30', '2026-10-01', false);
    });
    await waitFor(() => expect(rejectOct2406).toBeTypeOf('function'));
    await waitFor(() =>
      expect(cache.getFullMonth('2026-09')?.officialSnapshot?.version).toBe('off-v3-5')
    );
    cache.put({
      schemaVersion: 1,
      policyVersion: 2,
      from: '2026-10-01',
      to: '2026-10-31',
      generatedAt: '2026-10-05T20:00:00.000Z',
      officialSnapshot: { version: 'v2-oct-2406', savedAt: '2026-10-05T20:00:00.000Z' },
      rows: [],
      coverage: [],
      observations: [],
      captures: [],
      corrections: [],
      dischargeAudit: [],
      issues: [],
    });
    await act(async () => {
      rejectOct2406(Object.assign(new Error('Oct data-loss'), { code: 'functions/data-loss' }));
    });
    await waitFor(() => expect(hook2406.result.current.busy).toBe(false));
    expect(cache.needsFullRevalidation('2026-10')).toBe(false);
    expect(cache.needsFullRevalidation('2026-09')).toBe(false);
    expect(cache.getFullMonth('2026-09')?.officialSnapshot?.version).toBe('off-v3-5');
    hook2406.unmount();

    // R25-01: Part A — Navigating 30 -> 29 after indicator observed rev 6 MUST NOT reuse stale
    // rev 5 official as verified; Part B — Two consecutive stale rev 5 replies to `loadCudyrFullReport`
    // MUST fail closed instead of promoting resident rev 5!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readPending.mockResolvedValue([]);
    mocks.readProjection
      .mockResolvedValueOnce(rev5Off2301)
      .mockResolvedValueOnce(rev5Off2301)
      .mockResolvedValueOnce(rev5Off2301);
    const hook2501 = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
    await waitFor(() => expect(hook2501.result.current.data?.monthRevision).toBe(5));
    await waitFor(() => expect(hook2501.result.current.busy).toBe(false));
    act(() => {
      cache.observeAuthoritativeV3Revision('2026-09', 6, false);
    });
    // Navigating 30 -> 29 with reuse=true MUST NOT reuse stale rev 5 official as verified!
    await act(async () => {
      await hook2501.result.current.load('2026-09-01', '2026-09-29', true);
    });
    expect(hook2501.result.current.data?.officialSnapshot).toBeUndefined();
    expect(
      cudyrReportIsVerified(
        hook2501.result.current.data,
        hook2501.result.current.busy,
        hook2501.result.current.error
      )
    ).toBe(false);
    hook2501.unmount();

    // Part B: Direct `loadCudyrFullReport` receiving two consecutive stale rev 5 replies MUST fail closed!
    mocks.readProjection.mockReset();
    mocks.readProjection.mockResolvedValueOnce(rev5Off2301).mockResolvedValueOnce(rev5Off2301);
    const staleTwo2501 = await loadCudyrFullReport('2026-09-01', '2026-09-30');
    expect(staleTwo2501.officialSnapshot).toBeUndefined();
    expect(staleTwo2501.readIncomplete).toBe(true);
    expect(cudyrReportIsVerified(staleTwo2501, false, '')).toBe(false);

    // R25-04: Multi-month `2026-09-30..2026-10-01` where Sep is authoritative v3 and Oct throws
    // `functions/invalid-argument` MUST reject (NEVER falling back to legacy reconstruction across Sep)!
    cache.clear();
    mocks.readProjection.mockReset();
    mocks.readProjection.mockResolvedValueOnce(rev5Off2301);
    await loadCudyrFullReport('2026-09-01', '2026-09-30');
    expect(cache.hasAuthoritativeV3('2026-09')).toBe(true);
    mocks.readProjection.mockReset();
    mocks.readProjection.mockImplementation(async (params: { month: string }) => {
      if (params.month === '2026-09') return rev5Off2301;
      throw Object.assign(new Error('Invalid Oct'), { code: 'functions/invalid-argument' });
    });
    await expect(loadCudyrFullReport('2026-09-30', '2026-10-01')).rejects.toThrow(/Invalid Oct/);

    // R25-05: Combined all-v2 range (`2026-09-30..2026-10-01`, stored as `policyVersion: 3` with
    // `officialMonths: ['2026-09', '2026-10']` and no `monthRevisions`): when a concurrent load
    // finishes BOTH months as Policy v2 and the first suspended load hits Oct `data-loss`, the first
    // hook MUST adopt the combined all-v2, clear `error`, and report `cudyrReportIsVerified === true`!
    cache.clear();
    mocks.readProjection.mockReset();
    let rejectOct2505!: (err: unknown) => void;
    mocks.readProjection.mockImplementation((params: { month: string }) => {
      if (params.month === '2026-09') return Promise.resolve(v2New2201.reply);
      return new Promise((_resolve, reject) => {
        rejectOct2505 = reject;
      });
    });
    const hook2505 = renderHook(() => useCudyrReport('2026-10-01', loadCudyrFullReport));
    await act(async () => {
      void hook2505.result.current.load('2026-09-30', '2026-10-01', false);
    });
    await waitFor(() => expect(rejectOct2505).toBeTypeOf('function'));
    // Concurrent load installs Policy v2 for BOTH Sep & Oct + combined all-v2 entry in shared cache!
    cache.put({
      schemaVersion: 1,
      policyVersion: 2,
      from: '2026-09-01',
      to: '2026-09-30',
      generatedAt: '2026-10-06T10:00:00.000Z',
      officialSnapshot: { version: 'v2-sep-2505', savedAt: '2026-10-06T10:00:00.000Z' },
      rows: [],
      coverage: [],
      observations: [],
      captures: [],
      corrections: [],
      dischargeAudit: [],
      issues: [],
    });
    cache.put({
      schemaVersion: 1,
      policyVersion: 2,
      from: '2026-10-01',
      to: '2026-10-31',
      generatedAt: '2026-10-06T10:00:00.000Z',
      officialSnapshot: { version: 'v2-oct-2505', savedAt: '2026-10-06T10:00:00.000Z' },
      rows: [],
      coverage: [],
      observations: [],
      captures: [],
      corrections: [],
      dischargeAudit: [],
      issues: [],
    });
    cache.put({
      schemaVersion: 1,
      policyVersion: 3,
      from: '2026-09-30',
      to: '2026-10-01',
      generatedAt: '2026-10-06T10:00:00.000Z',
      officialMonths: ['2026-09', '2026-10'],
      officialMonthVersions: { '2026-09': 'v2-sep-2505', '2026-10': 'v2-oct-2505' },
      rows: [],
      coverage: [],
      observations: [],
      captures: [],
      corrections: [],
      dischargeAudit: [],
      issues: [],
    });
    await act(async () => {
      rejectOct2505(
        Object.assign(new Error('Oct late data-loss'), { code: 'functions/data-loss' })
      );
    });
    await waitFor(() => expect(hook2505.result.current.busy).toBe(false));
    expect(hook2505.result.current.error).toBe('');
    expect(hook2505.result.current.data?.officialMonthVersions).toEqual({
      '2026-09': 'v2-sep-2505',
      '2026-10': 'v2-oct-2505',
    });
    expect(
      cudyrReportIsVerified(
        hook2505.result.current.data,
        hook2505.result.current.busy,
        hook2505.result.current.error
      )
    ).toBe(true);
    hook2505.unmount();

    // R26-02: Unversioned legacy single-month report MUST lose verification IMMEDIATELY on both
    // the mounted React view AND subsequent cache navigation when an authoritative Policy v3
    // watermark is observed (never remaining `cudyrReportIsVerified === true`).
    cache.clear();
    mocks.readProjection.mockReset();
    const legacySep2602: CudyrReportDataset = {
      ...makeFullMonthV3Dataset(1),
      policyVersion: undefined,
      monthRevision: undefined,
      dayStatuses: undefined,
      officialSnapshot: undefined,
      fullEvidenceLoaded: false,
      readIncomplete: false,
    };
    const origReadRecordRange = cudyrReportLoaderPorts.readRecordRange;
    try {
      const legacyLoader2602 = vi.fn().mockResolvedValueOnce(legacySep2602);
      const legacyCache2602 = cudyrReportCache(legacyLoader2602, 'owner-guards:1', true);
      legacyCache2602.clear();
      const hook2602 = renderHook(() => useCudyrReport('2026-09-30', legacyLoader2602));
      await waitFor(() => expect(hook2602.result.current.data?.from).toBe('2026-09-01'));
      expect(
        cudyrReportIsVerified(
          hook2602.result.current.data,
          hook2602.result.current.busy,
          hook2602.result.current.error
        )
      ).toBe(true);
      // Authoritative Policy v3 rev 6 observed (e.g. from indicator) -> mounted view + cache invalidated!
      act(() => {
        legacyCache2602.observeAuthoritativeV3Revision('2026-09', 6, false);
      });
      await waitFor(() =>
        expect(
          cudyrReportIsVerified(
            hook2602.result.current.data,
            hook2602.result.current.busy,
            hook2602.result.current.error
          )
        ).toBe(false)
      );
      expect(legacyCache2602.get('2026-09-01', '2026-09-29')?.cacheVerificationRequired).toBe(true);
      // Navigating Sep 30 -> Sep 29 with reuse MUST trigger a fresh loader call (not silently reuse legacy)!
      legacyLoader2602.mockResolvedValueOnce({
        ...makeFullMonthV3Dataset(6),
        officialSnapshot: undefined,
      });
      await act(async () => {
        await hook2602.result.current.load('2026-09-01', '2026-09-29', true);
      });
      expect(legacyLoader2602).toHaveBeenCalledTimes(2);
      hook2602.unmount();

      // R26-05: Cold-cache multi-month race (`2026-09-30..2026-10-01`) where October rejects FIRST
      // with `functions/invalid-argument` and September resolves SECOND with Policy v3 MUST reject
      // with October's error and NEVER invoke legacy `readRecordRange` reconstruction!
      cache.clear();
      mocks.readProjection.mockReset();
      const spyReadRange2605 = vi.fn().mockResolvedValue({ records: [], unavailable: [] });
      cudyrReportLoaderPorts.readRecordRange = spyReadRange2605 as typeof origReadRecordRange;
      let resolveSep2605!: (value: unknown) => void;
      mocks.readProjection.mockImplementation((params: { month: string }) => {
        if (params.month === '2026-10') {
          return Promise.reject(
            Object.assign(new Error('Oct invalid cold race'), {
              code: 'functions/invalid-argument',
            })
          );
        }
        return new Promise(resolve => {
          resolveSep2605 = resolve;
        });
      });
      const pending2605 = loadCudyrFullReport('2026-09-30', '2026-10-01');
      await waitFor(() => expect(resolveSep2605).toBeTypeOf('function'));
      // Let October's rejection settle first while cache is still completely cold!
      await new Promise(r => setTimeout(r, 10));
      resolveSep2605(rev5Off2301);
      await expect(pending2605).rejects.toThrow(/Oct invalid cold race/);
      expect(spyReadRange2605).not.toHaveBeenCalled();

      // R27-01: When the indicator discovers a Policy v2 official closure (`observeAuthoritativeV2Official`)
      // while Control has a v3 read in flight (or a mounted unversioned legacy report), the delayed v3
      // response MUST fail closed (`cudyrReportIsVerified === false`) AND the mounted legacy view MUST
      // immediately lose verification!
      cache.clear();
      mocks.readProjection.mockReset();
      let resolveCtrl2701!: (v: unknown) => void;
      mocks.readProjection.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveCtrl2701 = resolve;
          })
      );
      const ctrl2701 = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
      await waitFor(() => expect(resolveCtrl2701).toBeTypeOf('function'));
      act(() => {
        cache.observeAuthoritativeV2Official('2026-09', 'v2-ind-2701');
      });
      await act(async () => {
        resolveCtrl2701(rev5Off2301);
      });
      await waitFor(() => expect(ctrl2701.result.current.busy).toBe(false));
      expect(
        cudyrReportIsVerified(
          ctrl2701.result.current.data,
          ctrl2701.result.current.busy,
          ctrl2701.result.current.error
        )
      ).toBe(false);
      ctrl2701.unmount();

      // Mounted legacy view immediately invalidated when indicator observes v2 official:
      const legacyLoader2701 = vi.fn().mockResolvedValueOnce(legacySep2602);
      const legacyCache2701 = cudyrReportCache(legacyLoader2701, 'owner-guards:1', true);
      legacyCache2701.clear();
      const legHook2701 = renderHook(() => useCudyrReport('2026-09-30', legacyLoader2701));
      await waitFor(() => expect(legHook2701.result.current.data?.from).toBe('2026-09-01'));
      expect(
        cudyrReportIsVerified(
          legHook2701.result.current.data,
          legHook2701.result.current.busy,
          legHook2701.result.current.error
        )
      ).toBe(true);
      act(() => {
        legacyCache2701.observeAuthoritativeV2Official('2026-09', 'v2-ind-2701');
      });
      await waitFor(() =>
        expect(
          cudyrReportIsVerified(
            legHook2701.result.current.data,
            legHook2701.result.current.busy,
            legHook2701.result.current.error
          )
        ).toBe(false)
      );
      legHook2701.unmount();

      // R27-04: Multi-month `2026-09-30..2026-10-01` where Sep resolves as Policy v2 official and
      // Oct rejects with `functions/invalid-argument` MUST reject with Oct's error and NEVER run
      // legacy `readRecordRange` reconstruction!
      cache.clear();
      mocks.readProjection.mockReset();
      spyReadRange2605.mockClear();
      mocks.readProjection.mockImplementation((params: { month: string }) => {
        if (params.month === '2026-09') return Promise.resolve(v2New2201.reply);
        return Promise.reject(
          Object.assign(new Error('Oct invalid with Sep v2'), {
            code: 'functions/invalid-argument',
          })
        );
      });
      await expect(loadCudyrFullReport('2026-09-30', '2026-10-01')).rejects.toThrow(
        /Oct invalid with Sep v2/
      );
      expect(spyReadRange2605).not.toHaveBeenCalled();

      // R27-05: A `functions/data-loss` error whose message mentions "Firebase" MUST NEVER trigger
      // legacy `readRecordRange` fallback!
      cache.clear();
      mocks.readProjection.mockReset();
      spyReadRange2605.mockClear();
      mocks.readProjection.mockRejectedValueOnce(
        Object.assign(new Error('Índice corrupto en Firebase'), { code: 'functions/data-loss' })
      );
      await expect(loadCudyrFullReport('2026-09-01', '2026-09-30')).rejects.toMatchObject({
        code: 'functions/data-loss',
      });
      expect(spyReadRange2605).not.toHaveBeenCalled();

      // R28-01: Reconfirming the SAME Policy v2 official version A via `observeAuthoritativeV2Official`
      // MUST advance watermark `seq` (and resident v2 `storedSeq`) so a delayed older v3 rev 5 official
      // response arriving afterwards CANNOT verify or displace Policy v2 A (while emitting zero
      // redundant `'superseded'` notifications to preserve R18-04)!
      cache.clear();
      mocks.readProjection.mockReset();
      cache.put({
        schemaVersion: 1,
        policyVersion: 2,
        from: '2026-09-01',
        to: '2026-09-30',
        generatedAt: '2026-10-05T10:00:00.000Z',
        officialSnapshot: { version: 'v2-same-A-2801', savedAt: '2026-10-05T10:00:00.000Z' },
        rows: [],
        coverage: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      });
      const seqBefore2801 = cache.currentSeq();
      let resolveExp2801!: (v: unknown) => void;
      mocks.readProjection.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveExp2801 = resolve;
          })
      );
      const exp2801 = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
      await act(async () => {
        void exp2801.result.current.load('2026-09-01', '2026-09-30', false);
      });
      await waitFor(() => expect(resolveExp2801).toBeTypeOf('function'));
      const supersededSpy2801 = vi.fn();
      const unsub2801 = cache.subscribeInvalidation(supersededSpy2801);
      act(() => {
        cache.observeAuthoritativeV2Official('2026-09', 'v2-same-A-2801', seqBefore2801);
      });
      unsub2801();
      expect(supersededSpy2801).not.toHaveBeenCalled();
      expect(cache.getMonthWatermark('2026-09')?.seq).toBeGreaterThan(seqBefore2801);
      // Direct mutation-proof check that resident v2 `storedSeq` also advanced on reconfirmation:
      expect(
        (cache.get('2026-09-01', '2026-09-30') as { storedSeq?: number } | undefined)?.storedSeq
      ).toBeGreaterThan(seqBefore2801);
      await act(async () => {
        resolveExp2801(rev5Off2301);
      });
      await waitFor(() => expect(exp2801.result.current.busy).toBe(false));
      expect(cache.getMonthWatermark('2026-09')).toMatchObject({
        policyVersion: 2,
        hasOfficial: true,
        officialVersion: 'v2-same-A-2801',
      });
      expect(exp2801.result.current.data?.policyVersion).not.toBe(3);
      expect(exp2801.result.current.data?.officialSnapshot?.version).not.toBe('off-v3-5');
      exp2801.unmount();

      // R29-03: Explicit `evictPolicyV2` while a Policy v3 official read is in flight MUST reject
      // the delayed v3 reply in `cache.put()` AND leave the Explorer unverified (`cudyrReportIsVerified === false`)!
      cache.clear();
      mocks.readProjection.mockReset();
      let resolveExp2903!: (v: unknown) => void;
      mocks.readProjection.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveExp2903 = resolve;
          })
      );
      const exp2903 = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
      await waitFor(() => expect(resolveExp2903).toBeTypeOf('function'));
      act(() => {
        cache.evictPolicyV2('2026-09');
      });
      await act(async () => {
        resolveExp2903(rev5Off2301);
      });
      await waitFor(() => expect(exp2903.result.current.busy).toBe(false));
      expect(
        cudyrReportIsVerified(
          exp2903.result.current.data,
          exp2903.result.current.busy,
          exp2903.result.current.error
        )
      ).toBe(false);
      expect(exp2903.result.current.data?.officialSnapshot).toBeUndefined();
      expect(cache.getFullMonth('2026-09')).toBeUndefined();
      exp2903.unmount();

      // R30-02: Explicit `evictPolicyV2('2026-09')` during suspended `readPending` MUST strip
      // `fullEvidenceLoaded` and verification on BOTH `loadCudyrFullReport` AND `useCudyrReport` cache reuse!
      cache.clear();
      mocks.readProjection.mockReset();
      mocks.readPending.mockReset();
      const provRev5_3002 = {
        ...rev5Off2301,
        official: undefined,
        days: Object.fromEntries(
          Object.entries(rev5Off2301.days).map(([d, st]) => [d, { ...st, approved: undefined }])
        ),
      };
      // Part A: Persisted range loader with suspended `readPending` + `evictPolicyV2`:
      let resolvePendingLoader3002!: (v: unknown[]) => void;
      mocks.readProjection.mockResolvedValueOnce(provRev5_3002);
      mocks.readPending.mockImplementationOnce(
        () =>
          new Promise<unknown[]>(resolve => {
            resolvePendingLoader3002 = resolve;
          })
      );
      const loaderPromise3002 = loadCudyrFullReport('2026-09-01', '2026-09-30');
      await waitFor(() => expect(resolvePendingLoader3002).toBeTypeOf('function'));
      cache.evictPolicyV2('2026-09');
      resolvePendingLoader3002([]);
      const loaderRes3002 = await loaderPromise3002;
      expect(loaderRes3002.fullEvidenceLoaded).toBe(false);
      expect(cudyrReportIsVerified(loaderRes3002, false, '')).toBe(false);

      // Part B: `useCudyrReport` cache-reuse path with suspended `readPending` + `evictPolicyV2`:
      cache.clear();
      mocks.readProjection.mockReset();
      mocks.readPending.mockReset();
      mocks.readProjection.mockResolvedValueOnce(provRev5_3002);
      mocks.readPending.mockResolvedValueOnce([]);
      const hook3002 = renderHook(() => useCudyrReport('2026-09-30', loadCudyrFullReport));
      await waitFor(() => expect(hook3002.result.current.data?.fullEvidenceLoaded).toBe(true));
      let resolvePendingHook3002!: (v: unknown[]) => void;
      mocks.readPending.mockImplementationOnce(
        () =>
          new Promise<unknown[]>(resolve => {
            resolvePendingHook3002 = resolve;
          })
      );
      await act(async () => {
        void hook3002.result.current.load('2026-09-01', '2026-09-29', true);
      });
      await waitFor(() => expect(resolvePendingHook3002).toBeTypeOf('function'));
      act(() => {
        cache.evictPolicyV2('2026-09');
      });
      await act(async () => {
        resolvePendingHook3002([]);
      });
      await waitFor(() => expect(hook3002.result.current.busy).toBe(false));
      expect(hook3002.result.current.data?.fullEvidenceLoaded).toBe(false);
      expect(
        cudyrReportIsVerified(
          hook3002.result.current.data,
          hook3002.result.current.busy,
          hook3002.result.current.error
        )
      ).toBe(false);
      hook3002.unmount();

      // R30-03: Policy v3 full loader receiving `official.version` as `undefined`, `''`, or `'   '`
      // MUST fail closed (`readIncomplete: true`, `cudyrReportIsVerified === false`, no watermark write)!
      for (const badOfficialVersion of [undefined, '', '   '] as Array<string | undefined>) {
        cache.clear();
        mocks.readProjection.mockReset();
        mocks.readPending.mockReset();
        mocks.readPending.mockResolvedValue([]);
        const badOffReply = {
          ...rev5Off2301,
          official: {
            version: badOfficialVersion as string,
            savedAt: '2026-10-05T10:00:00.000Z',
          },
        };
        mocks.readProjection.mockResolvedValueOnce(badOffReply);
        const badOffRes = await loadCudyrFullReport('2026-09-01', '2026-09-30');
        expect(badOffRes.readIncomplete).toBe(true);
        expect(badOffRes.officialSnapshot).toBeUndefined();
        expect(cudyrReportIsVerified(badOffRes, false, '')).toBe(false);
        expect(cache.getMonthWatermark('2026-09')).toBeUndefined();
      }

      // R31-02: Multi-month cache reuse (`2026-09-30..2026-10-01`) with suspended `readPending` +
      // `evictPolicyV2('2026-09')` MUST strip `fullEvidenceLoaded` & verification!
      cache.clear();
      mocks.readProjection.mockReset();
      mocks.readPending.mockReset();
      const octDays3102 = Object.fromEntries(
        Array.from({ length: 31 }, (_, i) => {
          const d = `2026-10-${String(i + 1).padStart(2, '0')}`;
          return [
            d,
            {
              date: d,
              revision: 5,
              fingerprint: '05'.repeat(32),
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
          ];
        })
      );
      const provOct3102 = {
        ...provRev5_3002,
        month: '2026-10',
        days: octDays3102,
        changedDays: Object.keys(octDays3102).map(d => ({
          date: d,
          revision: 5,
          fingerprint: '05'.repeat(32),
          rows: [],
          coverage: { date: d, state: 'disponible' as const, lastSyncedAt: '', runId: '' },
          archive: { date: d, state: 'complete' as const, reason: 'OK' },
          exclusions: [],
          issues: [],
        })),
      };
      mocks.readProjection.mockImplementation(async (params: { month: string }) =>
        params.month === '2026-09' ? provRev5_3002 : provOct3102
      );
      mocks.readPending.mockResolvedValue([]);
      const hook3102 = renderHook(() => useCudyrReport('2026-10-01', loadCudyrFullReport));
      await waitFor(() => expect(hook3102.result.current.busy).toBe(false));
      await act(async () => {
        await hook3102.result.current.load('2026-09-30', '2026-10-01', false);
      });
      await waitFor(() =>
        expect(hook3102.result.current.data).toMatchObject({
          from: '2026-09-30',
          to: '2026-10-01',
          fullEvidenceLoaded: true,
        })
      );
      let resolvePending3102!: (v: unknown[]) => void;
      mocks.readPending.mockImplementationOnce(
        () =>
          new Promise<unknown[]>(resolve => {
            resolvePending3102 = resolve;
          })
      );
      await act(async () => {
        void hook3102.result.current.load('2026-09-30', '2026-10-01', true);
      });
      await waitFor(() => expect(resolvePending3102).toBeTypeOf('function'));
      act(() => {
        cache.evictPolicyV2('2026-09');
      });
      await act(async () => {
        resolvePending3102([]);
      });
      await waitFor(() => expect(hook3102.result.current.busy).toBe(false));
      expect(hook3102.result.current.data?.fullEvidenceLoaded).toBe(false);
      expect(
        cudyrReportIsVerified(
          hook3102.result.current.data,
          hook3102.result.current.busy,
          hook3102.result.current.error
        )
      ).toBe(false);
      hook3102.unmount();

      // R31-03: Versionless combined report `cache.put()` MUST NOT erase an existing known
      // versioned official watermark!
      cache.clear();
      cache.observeAuthoritativeV3Revision('2026-09', 5, true, undefined, 'off-v3-5-r3103');
      const wmBefore3103 = cache.getMonthWatermark('2026-09');
      const combinedNoVer3103: CudyrReportDataset = {
        schemaVersion: 1,
        policyVersion: 3,
        monthRevisions: { '2026-09': 5, '2026-10': 1 },
        officialMonths: ['2026-09'],
        from: '2026-09-30',
        to: '2026-10-01',
        generatedAt: '2026-10-05T12:00:00.000Z',
        rows: [],
        coverage: [
          { date: '2026-09-30', state: 'disponible', lastSyncedAt: '', runId: '' },
          { date: '2026-10-01', state: 'disponible', lastSyncedAt: '', runId: '' },
        ],
        archivedCoverage: [],
        exclusions: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
        fullEvidenceLoaded: false,
        readIncomplete: false,
      };
      const putCombined3103 = cache.put(combinedNoVer3103);
      expect(putCombined3103.accepted).toBe(false);
      expect(cache.getMonthWatermark('2026-09')).toEqual(wmBefore3103);

      // R32-01 (reverse arrival order of R31-03): A previously cached versionless combined
      // September closure MUST lose `officialMonths` & verification on BOTH mounted hook AND
      // subsequent cache reads when a versioned official observation arrives at revision 5!
      cache.clear();
      const loaderRev3201 = vi.fn().mockResolvedValue(combinedNoVer3103);
      const cacheRev3201 = cudyrReportCache(loaderRev3201, 'owner-guards:1', true);
      cacheRev3201.clear();
      const hook3201 = renderHook(() => useCudyrReport('2026-10-01', loaderRev3201));
      await act(async () => {
        await hook3201.result.current.load('2026-09-30', '2026-10-01', false);
      });
      await waitFor(() =>
        expect(hook3201.result.current.data?.officialMonths).toContain('2026-09')
      );
      act(() => {
        cacheRev3201.observeAuthoritativeV3Revision(
          '2026-09',
          5,
          true,
          undefined,
          'off-v3-5-r3201'
        );
      });
      await waitFor(() =>
        expect(hook3201.result.current.data?.officialMonths || []).not.toContain('2026-09')
      );
      expect(
        cudyrReportIsVerified(
          hook3201.result.current.data,
          hook3201.result.current.busy,
          hook3201.result.current.error
        )
      ).toBe(false);
      const cachedAfter3201 = cacheRev3201.get('2026-09-30', '2026-10-01') as
        (CudyrReportDataset & { cacheVerificationRequired?: boolean }) | undefined;
      expect(cachedAfter3201?.cacheVerificationRequired).toBe(true);
      expect(cachedAfter3201?.officialMonths || []).not.toContain('2026-09');
      hook3201.unmount();

      // R31-04: Invalid official timestamps (`2026-09-31T10:00:00.000Z`, `'0'`) MUST fail closed
      // across BOTH full loader AND `unchanged` projection merge!
      for (const badSavedAt of ['2026-09-31T10:00:00.000Z', '0']) {
        cache.clear();
        mocks.readProjection.mockReset();
        mocks.readPending.mockReset();
        mocks.readPending.mockResolvedValue([]);
        mocks.readProjection.mockResolvedValueOnce({
          ...rev5Off2301,
          official: { version: 'off-v3-5', savedAt: badSavedAt },
        });
        const badDateRes = await loadCudyrFullReport('2026-09-01', '2026-09-30');
        expect(badDateRes.readIncomplete).toBe(true);
        expect(badDateRes.officialSnapshot).toBeUndefined();
        expect(cudyrReportIsVerified(badDateRes, false, '')).toBe(false);
        // Also verify `unchanged` merge branch directly:
        const validPrev3104 = mergeCudyrMonthProjection(
          '2026-09',
          rev5Off2301 as unknown as Parameters<typeof mergeCudyrMonthProjection>[1]
        );
        const unchangedBadDate = mergeCudyrMonthProjection(
          '2026-09',
          {
            ...rev5Off2301,
            state: 'unchanged',
            changedDays: [],
            official: { version: 'off-v3-5', savedAt: badSavedAt },
          } as unknown as Parameters<typeof mergeCudyrMonthProjection>[1],
          validPrev3104
        );
        expect(unchangedBadDate.readIncomplete).toBe(true);
        expect(unchangedBadDate.fullEvidenceLoaded).toBe(false);
        expect(unchangedBadDate.officialSnapshot).toBeUndefined();
      }
    } finally {
      cudyrReportLoaderPorts.readRecordRange = origReadRecordRange;
    }
  });
});
