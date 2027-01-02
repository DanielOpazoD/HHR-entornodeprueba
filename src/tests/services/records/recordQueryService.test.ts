import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  remoteLoaded: vi.fn(),
  range: vi.fn(),
  month: vi.fn(),
  localRange: vi.fn(),
  dates: vi.fn(),
  save: vi.fn(),
}));
vi.mock('@/services/storage/indexeddb/indexedDbRecordService', () => ({
  getRecordsForMonth: mocks.month,
  visitRecordsForMonth: async (year: number, month: number, visit: (record: unknown) => void) => {
    const records = await mocks.month(year, month);
    records.forEach(visit);
  },
  getRecordsRange: mocks.localRange,
  getRecordsForDates: mocks.dates,
}));
vi.mock('@/services/repositories/dailyRecordLocalCachePersistence', () => ({
  admitRemoteDailyRecords: mocks.save,
}));
vi.mock('@/services/storage/firestore', () => {
  mocks.remoteLoaded();
  return {
    getRecordsRangeFromFirestore: mocks.range,
    UnconfirmedDailyRecordRangeError: class extends Error {},
  };
});
vi.mock('@/services/storage/firestore/firestoreRecordQueries', () => {
  mocks.remoteLoaded();
  return {
    getRecordsRangeFromFirestore: mocks.range,
    UnconfirmedDailyRecordRangeError: class extends Error {},
  };
});

const day = (date: string, name = '') => ({ date, beds: { R1: { patientName: name } } });

describe('record query local/remote boundary', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.resetAllMocks();
    mocks.save.mockImplementation(async candidates =>
      candidates.map(({ record, remoteRecord }: { record: unknown; remoteRecord: unknown }) => ({
        record,
        remoteRecord,
        status: 'admitted',
      }))
    );
  });
  afterEach(() => vi.restoreAllMocks());

  it('reads local calendar and history without loading remote storage', async () => {
    const service = await import('@/services/repositories/recordQueryService');
    const records = [day('2026-04-02', 'Synthetic'), day('2026-04-03', '   ')];
    mocks.month.mockResolvedValue(records);
    mocks.localRange.mockResolvedValue([...records]);
    expect(await service.fetchExistingDaysInMonth(2026, 4)).toEqual([2]);
    expect(await service.fetchRecordsRangeSorted('2026-04-01', '2026-04-30')).toEqual([
      records[1],
      records[0],
    ]);
    expect(mocks.month).toHaveBeenCalledWith(2026, 4);
    expect(mocks.remoteLoaded).not.toHaveBeenCalled();
    expect(mocks.range).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('loads remote range reads on explicit synchronization and preserves the saved result', async () => {
    const service = await import('@/services/repositories/recordQueryService');
    const records = [day('2026-04-02', 'Synthetic')];
    mocks.range.mockResolvedValue(records);
    expect(mocks.remoteLoaded).not.toHaveBeenCalled();
    expect(await service.syncRecordsRange('2026-04-01', '2026-04-30')).toEqual(records);
    expect(mocks.remoteLoaded).toHaveBeenCalledTimes(1);
    expect(mocks.range).toHaveBeenCalledWith('2026-04-01', '2026-04-30');
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith(
      records.map(record => ({ record, remoteRecord: record }))
    );
  });

  it('does not pass cached or pending snapshots off as a manual server refresh', async () => {
    const service = await import('@/services/repositories/recordQueryService');
    const { UnconfirmedDailyRecordRangeError } =
      await import('@/services/storage/firestore/firestoreRecordQueries');
    mocks.range.mockRejectedValue(new UnconfirmedDailyRecordRangeError('unconfirmed'));
    mocks.localRange.mockResolvedValue([day('2026-04-02')]);
    await expect(
      service.syncRecordsRange('2026-04-01', '2026-04-30', { requireServer: true })
    ).rejects.toThrow('unconfirmed');
    expect(mocks.range).toHaveBeenCalledWith('2026-04-01', '2026-04-30', { requireServer: true });
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.localRange).not.toHaveBeenCalled();
  });

  it('does not persist an empty or failed remote response', async () => {
    const service = await import('@/services/repositories/recordQueryService');
    mocks.range.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('network unavailable'));
    expect(await service.syncRecordsRange('2026-04-01', '2026-04-30')).toEqual([]);
    await expect(service.syncRecordsRange('2026-04-01', '2026-04-30')).rejects.toThrow(
      'network unavailable'
    );
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('propagates a local persistence failure instead of reporting synchronization success', async () => {
    const service = await import('@/services/repositories/recordQueryService');
    mocks.range.mockResolvedValue([day('2026-04-02')]);
    mocks.save.mockRejectedValue(new Error('local storage unavailable'));
    await expect(service.syncRecordsRange('2026-04-01', '2026-04-30')).rejects.toThrow(
      'local storage unavailable'
    );
  });

  it('checks only distinct saved days and still rejects missing or empty records', async () => {
    const { doStoredDaysHavePatientData } =
      await import('@/services/repositories/recordQueryService');
    const first = day('2026-04-07', 'Synthetic');
    const last = day('2026-04-14', 'Synthetic');
    mocks.dates
      .mockResolvedValueOnce([first, last])
      .mockResolvedValueOnce([last, day('2026-04-10', '   ')])
      .mockResolvedValueOnce([]);
    expect(await doStoredDaysHavePatientData([last.date, first.date, last.date])).toBe(true);
    expect(mocks.dates).toHaveBeenCalledWith([last.date, first.date]);
    expect(await doStoredDaysHavePatientData([last.date, '2026-04-10'])).toBe(false);
    expect(await doStoredDaysHavePatientData(['2026-04-21'])).toBe(false);
    expect(mocks.dates).toHaveBeenCalledTimes(3);
    expect(mocks.localRange).not.toHaveBeenCalled();
    expect(mocks.month).not.toHaveBeenCalled();
    expect(mocks.remoteLoaded).not.toHaveBeenCalled();
  });

  it('does not read anything for an empty list of days', async () => {
    const service = await import('@/services/repositories/recordQueryService');
    expect(await service.doStoredDaysHavePatientData([])).toBe(true);
    expect(mocks.dates).not.toHaveBeenCalled();
    expect(mocks.localRange).not.toHaveBeenCalled();
  });
});
