// @vitest-environment jsdom
import * as downloadBlobModule from '@/utils/downloadBlob';
import 'fake-indexeddb/auto';
import { DataFactory } from '@/tests/factories/DataFactory';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as core from '@/services/storage/indexeddb/indexedDbCore';
import { asDexieDatabase } from '@/tests/helpers/dexieTestDatabase';
import { getRecordsForMonth } from '@/services/storage/indexeddb/indexedDbRecordService';
import { fetchExistingDaysInMonth } from '@/services/repositories/recordQueryService';
import { generateCensusMasterExcel } from '@/services/exporters/censusMasterExport';
import { useExistingDaysQuery } from '@/hooks/useExistingDaysQuery';
import { createQueryClientTestWrapper } from '@/tests/utils/queryClientTestUtils';
import {
  enterMemoryFallbackForTests,
  restoreIndexedDbAfterFallbackForTests,
} from '@/tests/support/indexedDbTestReset';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';

// Remote sync off for this file through the real runtime switch, not a module double.
setFirestoreEnabled(false);

const mocks = vi.hoisted(() => ({ saveAs: vi.fn() }));
vi.mock('@/services/storage/firestore', () => ({}));
let downloadBlobSpy: ReturnType<typeof vi.spyOn> | undefined;
beforeEach(() => {
  downloadBlobSpy = vi
    .spyOn(downloadBlobModule, 'downloadBlob')
    .mockImplementation(mocks.saveAs as typeof downloadBlobModule.downloadBlob);
});
afterEach(() => {
  downloadBlobSpy?.mockRestore();
});

const failRead = () =>
  vi.spyOn(core.hospitalDB.dailyRecords, 'where').mockImplementation(() => {
    throw new Error('synthetic IndexedDB read failure');
  });

describe('local monthly read failure reaches decisions', () => {
  beforeEach(async () => {
    await core.ensureDbReady();
    await core.hospitalDB.dailyRecords.clear();
    localStorage.clear();
    vi.clearAllMocks();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await restoreIndexedDbAfterFallbackForTests();
  });

  it('rejects a failed Dexie toArray instead of returning an empty month', async () => {
    vi.spyOn(asDexieDatabase(core.hospitalDB).Collection.prototype, 'toArray').mockRejectedValue(
      new Error('synthetic toArray failure')
    );
    await expect(getRecordsForMonth(2026, 4)).rejects.toThrow('synthetic toArray failure');
  });

  it('reads the selected day inclusively without crossing the month or year in Dexie', async () => {
    await core.hospitalDB.dailyRecords.bulkPut(
      ['2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-02-01'].map(date =>
        DataFactory.createMockDailyRecord(date)
      )
    );
    expect((await getRecordsForMonth(2027, 1, '2027-01-02')).map(r => r.date)).toEqual([
      '2027-01-02',
      '2027-01-01',
    ]);
    expect((await getRecordsForMonth(2027, 1)).map(r => r.date)).toEqual([
      '2027-01-03',
      '2027-01-02',
      '2027-01-01',
    ]);
  });

  it('keeps a successfully read empty month empty', async () => {
    expect(await getRecordsForMonth(2026, 4)).toEqual([]);
  });

  it('preserves memory fallback filtering and descending order', async () => {
    await enterMemoryFallbackForTests();
    expect(core.hospitalDB.dailyRecords.db).toBeUndefined();
    const day = (date: string) => ({
      date,
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '2026-04-01T12:00:00Z',
      nurses: [],
      activeExtraBeds: [],
    });
    await core.hospitalDB.dailyRecords.bulkPut([
      day('2026-04-02'),
      day('2026-04-07'),
      day('2026-05-01'),
    ]);
    expect((await getRecordsForMonth(2026, 4)).map(record => record.date)).toEqual([
      '2026-04-07',
      '2026-04-02',
    ]);
    expect((await getRecordsForMonth(2026, 4, '2026-04-02')).map(r => r.date)).toEqual([
      '2026-04-02',
    ]);
    expect(await getRecordsForMonth(2026, 6)).toEqual([]);
  });

  it('does not report missing calendar days or an empty monthly facade on failure', async () => {
    failRead();
    await expect(getRecordsForMonth(2026, 4)).rejects.toThrow('synthetic');
    await expect(fetchExistingDaysInMonth(2026, 4)).rejects.toThrow('synthetic');
  });

  it('returns the existing export failure outcome without downloading or claiming no data', async () => {
    failRead();
    expect(await generateCensusMasterExcel(2026, 3, 10)).toMatchObject({ outcome: 'failed' });
    expect(mocks.saveAs).not.toHaveBeenCalled();
  });

  it('preserves known calendar markers when a monthly refresh fails', async () => {
    const { queryClient, wrapper } = createQueryClientTestWrapper();
    queryClient.setQueryData(['existingDays', 2026, 3], [7, 14]);
    const { result, unmount } = renderHook(() => useExistingDaysQuery(2026, 3), { wrapper });
    failRead();
    await act(async () => {
      await result.current.refetch();
    });
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(queryClient.getQueryData(['existingDays', 2026, 3])).toEqual([7, 14]);
    unmount();
    queryClient.clear();
  });
});
