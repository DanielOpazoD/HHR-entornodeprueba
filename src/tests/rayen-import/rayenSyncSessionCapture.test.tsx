// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRayenSyncAudit } from '@/features/rayen-import/hooks/useRayenSyncAudit';
import { createRayenSyncPersistenceQueue } from '@/features/rayen-import/workflow/rayenSyncPersistenceQueue';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import { logger } from '@/services/utils/loggerService';
import type { DailyRecord } from '@/types/domain/dailyRecord';

/**
 * A shared computer: A's sync asks to file or close its run while the write queue is busy, and B
 * signs in before its turn. The audit must be written by A or not at all, so the session is
 * captured when the request enters the queue, not when the queue reaches it.
 */

const date = '2026-08-02';
const runId = 'synthetic-run';
const record = (): DailyRecord =>
  ({
    date,
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: `${date}T09:00:00.000Z`,
    activeExtraBeds: [],
  }) as DailyRecord;
const diff = {
  admissions: [],
  updates: [],
  moves: [],
  discharges: [],
  pendingAdministrativeDischarges: [],
  conflicts: [],
  unchangedCount: 1,
  summary: {
    admissions: 0,
    updates: 0,
    moves: 0,
    discharges: 0,
    pendingAdministrativeDischarges: 0,
    conflicts: 0,
    unchanged: 1,
  },
} as CensusImportDiff;

const admit = (owner: string, generation: string) => {
  localStorage.setItem(SESSION_OWNER_KEY, owner);
  setSessionGeneration(generation, owner);
};

const setup = () => {
  const live = { current: record() };
  const patchDailyRecord = vi
    .fn<Parameters<typeof useRayenSyncAudit>[0]['patchDailyRecord']>()
    .mockResolvedValue(undefined);
  const { result } = renderHook(() =>
    useRayenSyncAudit({
      currentRecordRef: live,
      patchDailyRecord,
      actor: 'owner-A',
      createId: () => runId,
    })
  );
  act(() => {
    result.current.startRun();
  });
  const queue = createRayenSyncPersistenceQueue();
  let release!: () => void;
  const busy = new Promise<void>(done => {
    release = done;
  });
  const blocker = queue.run(() => busy);
  const writtenBy = () =>
    patchDailyRecord.mock.calls.map(
      ([input]) =>
        `${input.options.authoringSession.ownerKey}/${input.options.authoringSession.generation}`
    );
  const drain = async () => {
    release();
    await blocker;
  };
  return { audit: result.current, live, queue, drain, writtenBy, patchDailyRecord };
};

beforeEach(() => admit('owner-A', 'first'));
afterEach(() => {
  localStorage.removeItem(SESSION_OWNER_KEY);
  setSessionGeneration(null);
  logger.clearEntries();
});

describe('the audit of a sync is written by whoever ran it', () => {
  it('files a failure that waited in the queue under the session that asked for it', async () => {
    const { audit, queue, drain, writtenBy } = setup();
    const filed = queue.runAuthored(author =>
      audit.failRun('apply_failed', runId, undefined, undefined, author)
    );
    await drain();
    await filed;
    expect(writtenBy()).toEqual(['owner-A/first']);
  });

  it.each([
    ['another person', 'owner-B'],
    ['a new session of the same person', 'owner-A'],
  ])('files no failure once %s holds the tab at its turn', async (_label, owner) => {
    const { audit, queue, drain, patchDailyRecord } = setup();
    const filed = queue.runAuthored(author =>
      audit.failRun('apply_failed', runId, undefined, undefined, author)
    );
    admit(owner, 'second');
    await drain();
    await filed;
    expect(patchDailyRecord).not.toHaveBeenCalled();
    // The run is not closed either: the same request in A's name would still file it.
    admit('owner-A', 'first');
    await audit.failRun('apply_failed', runId);
    expect(patchDailyRecord).toHaveBeenCalledOnce();
  });

  it('closes a run that waited in the queue under the session that asked for it', async () => {
    const { audit, live, queue, drain, writtenBy } = setup();
    const applied = audit.applyRunToRecord(live.current, diff).record;
    live.current = applied;
    const closed = queue.runAuthored(session =>
      audit.completeRun(applied, { total: 1, patched: 1, errors: [] }, null, runId, { session })
    );
    await drain();
    await act(async () => closed);
    expect(writtenBy()).toEqual(['owner-A/first']);
  });

  it('closes no run once another person holds the tab at its turn', async () => {
    const { audit, live, queue, drain, patchDailyRecord } = setup();
    const applied = audit.applyRunToRecord(live.current, diff).record;
    live.current = applied;
    const closed = queue.runAuthored(session =>
      audit.completeRun(applied, { total: 1, patched: 1, errors: [] }, null, runId, { session })
    );
    admit('owner-B', 'second');
    const outcome = expect(closed).rejects.toThrow('La sesión cambió.');
    await drain();
    await outcome;
    expect(patchDailyRecord).not.toHaveBeenCalled();
  });
});
