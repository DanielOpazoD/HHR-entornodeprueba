// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildPatient,
  firestoreMock,
  mockDate,
  mockRecord,
  Repository,
  resetDailyRecordRepositoryLifecycleState,
} from './DailyRecordRepository.lifecycle-support';
import * as idbCatalogService from '@/services/storage/indexeddb/indexedDbCatalogService';
import * as idbRecordService from '@/services/storage/indexeddb/indexedDbRecordService';
import * as firestoreService from '@/services/storage/firestore';

describe('DailyRecordRepository reads', () => {
  const { CatalogRepository } = Repository;
  beforeEach(resetDailyRecordRepositoryLifecycleState);

  it('returns from IndexedDB if available', async () => {
    vi.mocked(idbRecordService.getRecordForDateStrict).mockResolvedValue(mockRecord);
    const result = await Repository.getForDate(mockDate);
    expect(result).toMatchObject({
      ...mockRecord,
      beds: expect.any(Object),
    });
    expect(idbRecordService.getRecordForDateStrict).toHaveBeenCalledWith(mockDate);
  });

  it('falls back to Firestore if not in IndexedDB', async () => {
    vi.mocked(idbRecordService.getRecordForDateStrict).mockResolvedValue(null);
    vi.mocked(firestoreService.getRecordFromFirestore).mockResolvedValue(mockRecord);

    const result = await Repository.getForDate(mockDate);
    expect(result).toMatchObject({
      ...mockRecord,
      beds: expect.any(Object),
    });
    expect(idbRecordService.admitLocalRecords).toHaveBeenCalled();
  });

  it('returns source metadata via getForDateWithMeta', async () => {
    vi.mocked(idbRecordService.getRecordForDateStrict).mockResolvedValue(mockRecord);

    const result = await Repository.getForDateWithMeta(mockDate);

    expect(result.source).toBe('indexeddb');
    expect(result.compatibilityTier).toBe('local_runtime');
    expect(result.compatibilityIntensity).toBe('normalized_only');
    expect(result.record?.date).toBe(mockDate);
  });

  it('returns previous day metadata via getPreviousDayWithMeta', async () => {
    vi.mocked(idbRecordService.getPreviousDayRecord).mockResolvedValue({
      ...mockRecord,
      date: '2024-12-31',
    });

    const result = await Repository.getPreviousDayWithMeta(mockDate);

    expect(result.source).toBe('indexeddb');
    expect(result.compatibilityTier).toBe('local_runtime');
    expect(result.record?.date).toBe('2024-12-31');
  });

  it('prefers a newer remote previous day over a stale local IndexedDB day when online', async () => {
    vi.mocked(idbRecordService.getPreviousDayRecord).mockResolvedValue({
      ...mockRecord,
      date: '2024-12-28',
    });
    firestoreMock.getPreviousRecordDateFromFirestore.mockResolvedValueOnce('2024-12-31');
    vi.mocked(idbRecordService.getRecordForDateStrict).mockResolvedValueOnce(null);
    vi.mocked(firestoreService.getRecordFromFirestore).mockResolvedValueOnce({
      ...mockRecord,
      date: '2024-12-31',
    });

    const result = await Repository.getPreviousDayWithMeta(mockDate);

    expect(result.source).toBe('firestore');
    expect(result.record?.date).toBe('2024-12-31');
  });

  it('pulls from firestore and saves locally on a remote read', async () => {
    vi.mocked(firestoreService.getRecordFromFirestore).mockResolvedValueOnce(mockRecord);

    const result = await Repository.getForDate(mockDate);

    expect(result).toMatchObject({
      ...mockRecord,
      beds: expect.any(Object),
    });
    expect(idbRecordService.admitLocalRecords).toHaveBeenCalled();
  });

  it('returns null when remote Firestore record is missing', async () => {
    vi.mocked(firestoreService.getRecordFromFirestore).mockResolvedValueOnce(null);

    const result = await Repository.getForDate(mockDate);

    expect(result).toBeNull();
  });

  it('adopts the confirmed server record without a holder even when its clock is older', async () => {
    const newerLocalRecord = {
      ...mockRecord,
      lastUpdated: `${mockDate}T12:00:00.000Z`,
    };
    const olderRemoteRecord = {
      ...mockRecord,
      lastUpdated: `${mockDate}T08:00:00.000Z`,
    };

    vi.mocked(idbRecordService.getRecordForDateStrict).mockImplementation(
      async () => newerLocalRecord
    );
    vi.mocked(firestoreService.getRecordFromFirestore).mockResolvedValueOnce(olderRemoteRecord);

    const result = await Repository.getForDate(mockDate);

    expect(result?.lastUpdated).toBe(`${mockDate}T08:00:00.000Z`);
  });

  it('returns combined dates from local and remote', async () => {
    vi.mocked(idbRecordService.getAllDates).mockResolvedValue(['2025-01-01']);
    vi.mocked(firestoreService.getAvailableDatesFromFirestore).mockResolvedValueOnce([
      '2025-01-02',
    ]);
    const dates = await Repository.getAvailableDates();
    expect(dates).toEqual(expect.arrayContaining(['2025-01-01', '2025-01-02']));
  });

  it('saves nurses to local and remote', async () => {
    await CatalogRepository.saveNurses(['N1'], []);
    expect(idbCatalogService.cacheCatalogValues).toHaveBeenCalledWith('nurses', ['N1'], true);
    expect(firestoreService.saveNurseCatalogToFirestore).toHaveBeenCalledWith(
      ['N1'],
      expect.any(Array)
    );
  });

  it('saves TENS to local and remote', async () => {
    await CatalogRepository.saveTens(['T1'], []);
    expect(idbCatalogService.cacheCatalogValues).toHaveBeenCalledWith('tens', ['T1'], true);
    expect(firestoreService.saveTensCatalogToFirestore).toHaveBeenCalledWith(
      ['T1'],
      expect.any(Array)
    );
  });

  it('provides subscribe methods', () => {
    const cb = vi.fn();
    const unsub = CatalogRepository.subscribeNurses(cb);
    expect(firestoreService.subscribeToNurseCatalog).toHaveBeenCalled();
    expect(typeof unsub).toBe('function');
    unsub();
  });

  it('allows toggling firestore', () => {
    Repository.setFirestoreEnabled(false);
    expect(Repository.isFirestoreEnabled()).toBe(false);
    Repository.setFirestoreEnabled(true);
    expect(Repository.isFirestoreEnabled()).toBe(true);
  });

  it('rejects invalid date format on getForDate', async () => {
    await expect(Repository.getForDate('19-02-2026')).rejects.toThrow(/Invalid date format/);
  });

  it('rejects invalid date format on deleteDay', async () => {
    await expect(Repository.deleteDay('2026/02/19')).rejects.toThrow(/Invalid date format/);
  });

  it('keeps patient builders available for compatibility-heavy reads', () => {
    expect(buildPatient({ patientName: 'Paciente' }).patientName).toBe('Paciente');
  });
});
