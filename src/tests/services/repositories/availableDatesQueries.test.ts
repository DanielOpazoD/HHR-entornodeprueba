import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getAllDates: vi.fn(async () => ['2026-09-10']),
  localPrevious: vi.fn(async (_d: string) => null),
  remoteDates: vi.fn(async () => ['2026-09-11']),
  previousDate: vi.fn(async (_d: string): Promise<string | null> => '2026-09-10'),
}));

vi.mock('@/services/storage/indexeddb/indexedDbRecordService', async importOriginal => ({
  ...(await importOriginal<object>()),
  getAllDates: mocks.getAllDates,
  getPreviousDayRecord: mocks.localPrevious,
}));

vi.mock('@/services/storage/firestore/firestoreRecordQueries', async importOriginal => ({
  ...(await importOriginal<object>()),
  getAvailableDatesFromFirestore: mocks.remoteDates,
  getPreviousRecordDateFromFirestore: mocks.previousDate,
}));

const loadReadService = () => import('@/services/repositories/dailyRecordRepositoryReadService');

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
});

afterEach(() => vi.restoreAllMocks());

describe('available dates reading', () => {
  beforeEach(() => {
    mocks.getAllDates.mockResolvedValue(['2026-09-10']);
    mocks.remoteDates.mockResolvedValue(['2026-09-11']);
  });

  it('collapses concurrent callers into a single remote read', async () => {
    const { getAvailableDates } = await loadReadService();
    const [a, b] = await Promise.all([getAvailableDates(), getAvailableDates()]);
    expect(mocks.remoteDates).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
    expect(a).toEqual(expect.arrayContaining(['2026-09-11', '2026-09-10']));
  });

  it('does not cache a stale answer for later calls', async () => {
    const { getAvailableDates } = await loadReadService();
    await getAvailableDates();
    await getAvailableDates();
    expect(mocks.remoteDates).toHaveBeenCalledTimes(2);
  });

  it('lets a later call retry after a failed shared read', async () => {
    mocks.remoteDates.mockRejectedValueOnce(new Error('sin red'));
    const { getAvailableDates } = await loadReadService();
    await expect(getAvailableDates()).rejects.toMatchObject({
      status: 'partial',
      failed: 'remote',
    });
    await expect(getAvailableDates()).resolves.toEqual(
      expect.arrayContaining(['2026-09-11', '2026-09-10'])
    );
    expect(mocks.remoteDates).toHaveBeenCalledTimes(2);
  });
});

describe('bounded reads of census history', () => {
  beforeEach(() => {
    mocks.getAllDates.mockResolvedValue(['2026-09-01']);
    mocks.localPrevious.mockResolvedValue(null);
    mocks.remoteDates.mockResolvedValue(['2026-09-11']);
    mocks.previousDate.mockResolvedValue('2026-09-10');
  });

  it('still exposes the full history for migrations that need every date', async () => {
    const { getAvailableDates } = await loadReadService();
    await getAvailableDates();
    expect(mocks.remoteDates).toHaveBeenCalledTimes(1);
  });

  it('resolves the previous day with a targeted lookup instead of listing history', async () => {
    const { getPreviousDayWithMeta } = await loadReadService();
    await getPreviousDayWithMeta('2026-09-11');
    expect(mocks.previousDate).toHaveBeenCalledWith('2026-09-11');
    expect(mocks.remoteDates).not.toHaveBeenCalled();
  });

  it('reports no previous day instead of guessing when the lookup finds nothing', async () => {
    mocks.previousDate.mockResolvedValueOnce(null);
    const { getPreviousDayWithMeta } = await loadReadService();
    const result = await getPreviousDayWithMeta('2026-09-11');
    expect(result).toMatchObject({ record: null, source: 'not_found' });
  });

  it('rejects instead of reporting no previous day when the lookup fails', async () => {
    mocks.previousDate.mockRejectedValueOnce(new Error('sin red'));
    const { getPreviousDayWithMeta } = await loadReadService();
    await expect(getPreviousDayWithMeta('2026-09-11')).rejects.toThrow('sin red');
  });
});
