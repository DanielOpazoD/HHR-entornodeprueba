import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import * as discovery from '@/services/staff/eloisaStaffDiscovery';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ pages: vi.fn(), save: vi.fn(), local: vi.fn() }));
vi.mock('firebase/firestore', () => ({
  collection: vi.fn(),
  documentId: vi.fn(),
  query: vi.fn(),
  limit: vi.fn(),
  orderBy: vi.fn(),
  startAfter: vi.fn(),
  getDocsFromServer: mocks.pages,
}));
vi.mock('@/services/storage/firestore/firestoreServiceRuntime', () => ({
  defaultFirestoreServiceRuntime: { ready: Promise.resolve(), getDb: vi.fn() },
}));
vi.mock('@/services/storage/indexeddb/indexedDbRecordService', () => ({
  visitLocalRecords: async (visit: (record: unknown) => void) =>
    Object.values(await mocks.local()).forEach(visit),
}));
vi.mock('@/services/staff/eloisaStaffRegistry', () => ({ saveDiscoveredStaff: mocks.save }));
import { recoverCensusStaff } from '@/features/census/services/recoverCensusStaff';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';

// Remote sync on for this file through the real runtime switch, not a module double.
setFirestoreEnabled(true);
const page = (size: number, start = 0) => ({
  size,
  docs: Array.from({ length: size }, (_, index) => ({
    id: new Date(Date.UTC(2026, 0, 1 + start + index)).toISOString().slice(0, 10),
    data: () => ({ nursesDayShift: ['Ana Soto'], beds: {} }),
  })),
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.local.mockResolvedValue({ old: { date: '2020-01-01', tensDayShift: ['Berta Historica'] } });
  mocks.save.mockResolvedValue([]);
});
describe('historical census recovery', () => {
  it('paginates the server, includes local past records and publishes once after a complete read', async () => {
    mocks.pages.mockResolvedValueOnce(page(50)).mockResolvedValueOnce(page(0));
    const result = await recoverCensusStaff(vi.fn());
    expect(mocks.pages).toHaveBeenCalledTimes(2);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ nurseCount: 1, tensCount: 1 });
    expect(mocks.save.mock.calls[0][0].map((entry: { name: string }) => entry.name)).toEqual([
      'Ana Soto',
      'Berta Historica',
    ]);
  });
  it('consolidates repeated staff once per page and keeps the local professional', async () => {
    const merge = vi.spyOn(discovery, 'mergeEloisaStaff');
    mocks.pages
      .mockResolvedValueOnce(page(50))
      .mockResolvedValueOnce(page(50, 50))
      .mockResolvedValueOnce(page(20, 100));
    try {
      const result = await recoverCensusStaff(vi.fn());
      expect(result).toMatchObject({ censuses: 121, nurseCount: 1, tensCount: 1 });
      expect(merge).toHaveBeenCalledTimes(4);
    } finally {
      merge.mockRestore();
    }
  });

  it('does not publish a partial scan when a later page fails', async () => {
    mocks.pages.mockResolvedValueOnce(page(50)).mockRejectedValueOnce(new Error('offline'));
    await expect(recoverCensusStaff(vi.fn())).rejects.toThrow('offline');
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('does not publish under a different user when a page returns after logout', async () => {
    setSessionGeneration('session-a');
    try {
      mocks.pages.mockImplementationOnce(async () => {
        setSessionGeneration('session-b');
        return page(1);
      });
      await expect(recoverCensusStaff(vi.fn())).rejects.toThrow('La sesión cambió.');
      expect(mocks.save).not.toHaveBeenCalled();
    } finally {
      setSessionGeneration(null);
    }
  });
  it('allows cancellation before any shared write', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(recoverCensusStaff(vi.fn(), controller.signal)).rejects.toThrow();
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
