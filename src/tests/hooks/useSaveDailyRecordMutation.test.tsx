// @vitest-environment jsdom
import { captureAuthoringSession } from '@/services/session/authoringSession';
import { act, cleanup, renderHook } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSaveDailyRecordMutation } from '@/hooks/useDailyRecordQuery';
import {
  getDailyRecordQueryKey,
  setDailyRecordQueryData,
} from '@/hooks/controllers/dailyRecordQueryController';
import {
  getDailyRecordLastRemoteConfirmedAt,
  resetDailyRecordFreshnessGateForTests,
} from '@/hooks/controllers/dailyRecordFreshnessGateController';
import { RepositoryProvider, createRepositoryContainer } from '@/context/RepositoryContext';
import { type DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import type { DailyRecordQueryResult } from '@/services/repositories/contracts/dailyRecordQueries';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { DataFactory } from '@/tests/factories/DataFactory';
import { buildMockDailyRecordRepository } from '@/tests/factories/dailyRecordRepositoryMock';
import { createTestQueryClient } from '@/tests/utils/queryClientTestUtils';

const date = '2026-10-27';
const record = () =>
  DataFactory.createMockDailyRecord(date, {
    beds: {},
    lastUpdated: `${date}T10:00:00.000Z`,
    nursesDayShift: ['SYNTHETIC A'],
    tensDayShift: [],
  });
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => {
    resolve = complete;
  });
  return { promise, resolve };
};

const startSave = async () => {
  const client = createTestQueryClient();
  const repository = buildMockDailyRecordRepository();
  const entered = deferred<void>();
  const response = deferred<DailyRecordWriteResult>();
  vi.mocked(repository.save).mockImplementation(() => {
    entered.resolve();
    return response.promise;
  });
  const repositories = createRepositoryContainer({ dailyRecord: repository });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <RepositoryProvider value={repositories}>{children}</RepositoryProvider>
    </QueryClientProvider>
  );
  const { result } = renderHook(() => useSaveDailyRecordMutation(), { wrapper });
  let pending!: ReturnType<typeof result.current.mutateAsync>;
  await act(async () => {
    pending = result.current.mutateAsync({
      authoringSession: captureAuthoringSession(),
      record: record(),
      rayenStructuralWriteGuard: true,
    });
    await entered.promise;
  });
  const settle = async (result: DailyRecordWriteResult) => {
    await act(async () => {
      response.resolve(result);
      await pending;
    });
    return client.getQueryData<DailyRecordQueryResult>(getDailyRecordQueryKey(date));
  };
  const finish = (confirmedRecord: DailyRecord) =>
    settle({
      date,
      savedHere: true,
      state: 'confirmed',
      localCopy: 'current',
      confirmedRecord,
    });
  return { client, finish, settle, pending };
};

describe('full-save mutation acknowledgement', () => {
  beforeEach(() => resetDailyRecordFreshnessGateForTests());
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('preserves C published while the ACK is in flight', async () => {
    const { client, finish } = await startSave();
    const c = {
      ...record(),
      tensDayShift: [],
      tensNightShift: ['SYNTHETIC C'],
    };
    setDailyRecordQueryData(client, date, c);
    expect(await finish(record())).toMatchObject({
      record: c,
      runtime: { sourceOfTruth: 'local' },
    });
  });

  it('preserves same-millisecond C that arrives while cancelling an old query before ACK publication', async () => {
    const { client, finish } = await startSave();
    const c = { ...record(), tensNightShift: ['SYNTHETIC C'] };
    const cancel = client.cancelQueries.bind(client);
    vi.spyOn(client, 'cancelQueries').mockImplementationOnce(async filters => {
      await cancel(filters);
      setDailyRecordQueryData(client, date, c);
    });
    expect(await finish(record())).toMatchObject({
      record: c,
      runtime: { sourceOfTruth: 'local' },
    });
  });

  // The freshness gate trusts this mark to skip a server read before the next edit.
  it.each([
    [
      'is blocked without server confirmation',
      { savedHere: false, state: 'not_saved', reason: 'blocked' },
      false,
    ],
    ['is saved on this computer only', { savedHere: true, state: 'local', cause: 'stored' }, false],
    [
      'is confirmed by the server without its version',
      { savedHere: true, state: 'confirmed', localCopy: 'current' },
      true,
    ],
  ] as const)(
    'a whole-day save that %s counts as server-confirmed only if the server holds it',
    async (_label, write, marked) => {
      const { settle } = await startSave();
      await settle({ date, ...write });
      expect(getDailyRecordLastRemoteConfirmedAt(date) !== undefined).toBe(marked);
    }
  );

  it('rolls back the optimistic record when the server blocks a whole-day save', async () => {
    const { settle } = await startSave();
    expect(
      await settle({
        date,
        savedHere: false,
        state: 'not_saved',
        reason: 'blocked',
      })
    ).toMatchObject({ record: null });
    expect(getDailyRecordLastRemoteConfirmedAt(date)).toBeUndefined();
  });

  it('adopts normalized A when no intervening edit is pending', async () => {
    const { finish } = await startSave();
    const confirmed = { ...record(), nursesDayShift: ['NORMALIZED A'] };
    expect(await finish(confirmed)).toMatchObject({
      record: confirmed,
      runtime: { sourceOfTruth: 'remote', consistencyState: 'remote_authoritative' },
    });
  });
});
