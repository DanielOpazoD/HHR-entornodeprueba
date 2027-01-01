import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getExportPasswordsPath } from '@/constants/firestorePaths';
import {
  getStoredPasswords,
  type ExportPasswordRecord,
} from '@/features/admin/services/exportPasswordService';

const firestoreMocks = vi.hoisted(() => ({
  collection: vi.fn(),
  query: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  getDocs: vi.fn(),
  getDb: vi.fn(() => 'db'),
}));

const loggerMocks = vi.hoisted(() => ({
  error: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  collection: firestoreMocks.collection,
  query: firestoreMocks.query,
  orderBy: firestoreMocks.orderBy,
  limit: firestoreMocks.limit,
  getDocs: firestoreMocks.getDocs,
}));

vi.mock('@/services/storage/firestore/firestoreServiceRuntime', () => ({
  defaultFirestoreServiceRuntime: { getDb: firestoreMocks.getDb },
}));

vi.mock('@/features/admin/services/securityLoggers', () => ({
  exportPasswordLogger: loggerMocks,
}));

describe('exportPasswordService', () => {
  const exportPasswordsPath = getExportPasswordsPath();

  beforeEach(() => {
    vi.clearAllMocks();
    firestoreMocks.collection.mockReturnValue('collection-ref');
    firestoreMocks.orderBy.mockReturnValue('order-by');
    firestoreMocks.limit.mockReturnValue('limit');
    firestoreMocks.query.mockReturnValue('query-ref');
  });

  it('reads stored passwords from the historical collection', async () => {
    const records: ExportPasswordRecord[] = [
      {
        date: '2026-04-04',
        password: 'secret',
        createdAt: '2026-04-04T10:00:00.000Z',
        source: 'email',
      },
    ];

    firestoreMocks.getDocs.mockResolvedValue({
      docs: records.map(record => ({ data: () => record })),
    });

    await expect(getStoredPasswords(10)).resolves.toEqual(records);
    expect(firestoreMocks.collection).toHaveBeenCalledWith('db', exportPasswordsPath);
    expect(firestoreMocks.limit).toHaveBeenCalledWith(10);
    expect(firestoreMocks.query).toHaveBeenCalled();
    expect(loggerMocks.error).not.toHaveBeenCalled();
  });

  it('defaults to the most recent 30 historical keys', async () => {
    firestoreMocks.getDocs.mockResolvedValue({ docs: [] });
    await expect(getStoredPasswords()).resolves.toEqual([]);
    expect(firestoreMocks.orderBy).toHaveBeenCalledWith('date', 'desc');
    expect(firestoreMocks.limit).toHaveBeenCalledWith(30);
  });

  it('logs and returns an empty list when firestore read fails', async () => {
    firestoreMocks.getDocs.mockRejectedValue(new Error('read failed'));

    await expect(getStoredPasswords()).resolves.toEqual([]);
    expect(loggerMocks.error).toHaveBeenCalledWith(
      'Failed to get stored passwords',
      expect.any(Error)
    );
  });
});
