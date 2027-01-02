import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { DataFactory } from '@/tests/factories/DataFactory';
import {
  createDailyRecordQueryResult,
  createDailyRecordReadResult,
  type DailyRecordQueryResult,
  type DailyRecordQueryRuntime,
} from '@/services/repositories/contracts/dailyRecordQueries';
import { createServerDailyRecordSubscriptionResult } from '@/tests/factories/dailyRecordSubscriptionResult';
import {
  createDailyRecordSubscription,
  createDailyRecordQueryOptions,
  getDailyRecordQueryKey,
} from '@/hooks/controllers/dailyRecordQueryController';
import {
  createPointReadPublication,
  publishDailyRecordQueryData,
} from '@/hooks/controllers/dailyRecordPointReadPublication';
import { resetDailyRecordFreshnessGateForTests } from '@/hooks/controllers/dailyRecordFreshnessGateController';
import {
  applyPendingExplicitCensusPatch,
  clearPendingDailyRecordPatchesForTests,
  registerPendingDailyRecordPatch,
} from '@/hooks/controllers/dailyRecordPendingPatchController';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';

const date = '2026-10-29';
const queryKey = getDailyRecordQueryKey(date);
type Subscriber = Parameters<typeof createDailyRecordSubscription>[0]['subscribeDetailed'];
type Deliver = Parameters<Subscriber>[1];

describe('point read publication at the QueryClient boundary', () => {
  let client: QueryClient;
  let stop = () => {};

  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    resetDailyRecordFreshnessGateForTests();
    clearPendingDailyRecordPatchesForTests();
  });

  afterEach(() => {
    stop();
    client.clear();
    resetDailyRecordFreshnessGateForTests();
    clearPendingDailyRecordPatchesForTests();
  });

  it.each([false, true])(
    'publishes the read unless a subscription commits before framework setData: concurrent %s',
    async concurrent => {
      const recordA = DataFactory.createMockDailyRecord(date, {
        lastUpdated: '2026-10-29T12:00:00.000Z',
        nursesDayShift: ['ENFERMERA SINTETICA A'],
      });
      const recordB = { ...recordA, nursesDayShift: ['ENFERMERA SINTETICA B'] };
      const reader = {
        getForDateWithMeta: vi.fn(async () =>
          createDailyRecordReadResult(date, recordA, 'firestore', { serverConfirmed: true })
        ),
      };
      let deliver: Deliver = () => {
        throw new Error('The subscription must be installed before delivering B.');
      };
      stop = createDailyRecordSubscription(
        {
          ...reader,
          subscribeDetailed: (_requestedDate, callback) => {
            deliver = callback;
            return () => {};
          },
        },
        date,
        client
      );
      const options = createDailyRecordQueryOptions(reader, date, client);
      const reconciledQuery = options.queryFn;
      let deliveredB = false;
      await client.fetchQuery({
        ...options,
        staleTime: 0,
        queryFn: context => {
          const result = reconciledQuery(context);
          if (concurrent) {
            void result.then(() => {
              deliver(createServerDailyRecordSubscriptionResult(date, recordB));
              deliveredB = true;
            });
          }
          return result;
        },
      });

      expect(deliveredB).toBe(concurrent);
      expect(client.getQueryData<DailyRecordQueryResult>(queryKey)?.record?.nursesDayShift).toEqual(
        concurrent ? recordB.nursesDayShift : recordA.nursesDayShift
      );
      expect(client.getQueryData<DailyRecordQueryResult>(queryKey)?.runtime.serverConfirmed).toBe(
        true
      );
    }
  );
});

describe('point read publication session guard and pending patch release', () => {
  const publicationDate = '2026-10-24';
  const runtime: DailyRecordQueryRuntime = {
    date: publicationDate,
    serverConfirmed: true,
    availabilityState: 'resolved',
    consistencyState: 'remote_authoritative',
    sourceOfTruth: 'remote',
    retryability: 'not_applicable',
    recoveryAction: 'none',
    conflictSummary: null,
    observabilityTags: [],
    repairApplied: false,
  };

  afterEach(() => {
    clearPendingDailyRecordPatchesForTests();
    localStorage.clear();
    setSessionGeneration(null);
  });

  it.each(['owner', 'epoch'])('cancels publication after a changed session %s', kind => {
    localStorage.setItem('hhr_session_owner_v1', 'user:synthetic-first');
    setSessionGeneration('synthetic-first');
    const result = createDailyRecordQueryResult(
      DataFactory.createMockDailyRecord(publicationDate),
      runtime
    );
    const confirm = vi.fn();
    const incoming = createPointReadPublication(result, undefined, () => undefined, confirm, true);
    if (kind === 'owner') localStorage.setItem('hhr_session_owner_v1', 'user:synthetic-next');
    else setSessionGeneration('synthetic-next');
    expect(() => publishDailyRecordQueryData(undefined, incoming)).toThrow();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('reapplies a patch only to publication and confirms the pure observation', async () => {
    const record = DataFactory.createMockDailyRecord(publicationDate, {
      beds: { R1: DataFactory.createMockPatient('R1', { clinicalEpisodeId: 'ep_synthetic' }) },
    });
    const result = createDailyRecordQueryResult(record, runtime);
    const original = structuredClone(record);
    registerPendingDailyRecordPatch(publicationDate, {
      'beds.R1.pathology': 'Synthetic pending edit',
    });
    const confirm = vi.fn();
    const incoming = createPointReadPublication(result, result, () => result, confirm, true);
    const rows = await hospitalDB.dailyRecords.toArray();
    const tasks = await hospitalDB.syncQueue.toArray();
    const published = publishDailyRecordQueryData(result, incoming);
    expect(published).toMatchObject({
      record: { beds: { R1: { pathology: 'Synthetic pending edit' } } },
    });
    expect(await hospitalDB.dailyRecords.toArray()).toEqual(rows);
    expect(await hospitalDB.syncQueue.toArray()).toEqual(tasks);
    expect(record).toEqual(original);
    expect(confirm).toHaveBeenCalledWith(result);
  });

  it.each([true, false])(
    'a server-confirmed read that holds a pending edit releases it (confirmed %s)',
    serverConfirmed => {
      const base = DataFactory.createMockDailyRecord(publicationDate, {
        beds: { R1: DataFactory.createMockPatient('R1', { clinicalEpisodeId: 'ep_synthetic' }) },
      });
      const server = structuredClone(base);
      server.beds.R1.pathology = 'Synthetic saved edit';
      registerPendingDailyRecordPatch(publicationDate, {
        'beds.R1.pathology': 'Synthetic saved edit',
      });
      const previous = createDailyRecordQueryResult(base, { ...runtime, serverConfirmed: false });
      const result = createDailyRecordQueryResult(server, { ...runtime, serverConfirmed });
      const incoming = createPointReadPublication(result, previous, () => previous, vi.fn(), true);
      publishDailyRecordQueryData(previous, incoming);
      // A later copy without the edit only shows it again while the edit is still pending.
      expect(applyPendingExplicitCensusPatch(publicationDate, base, server).beds.R1.pathology).toBe(
        serverConfirmed ? base.beds.R1.pathology : 'Synthetic saved edit'
      );
    }
  );
});
