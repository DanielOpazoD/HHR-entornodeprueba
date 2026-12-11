import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  uploadCudyrExcel,
  uploadCudyrExcelWithResult,
  cudyrExistsDetailed,
  deleteCudyrFile,
} from '@/services/backup/cudyrStorageService';
import { uploadBytes, getDownloadURL, getMetadata, deleteObject } from 'firebase/storage';

// Mock firebaseConfig to resolve firebaseReady
vi.mock('@/services/firebase-runtime/firebaseConfig', () => ({
  storage: {},
  getStorageInstance: vi.fn().mockResolvedValue({}),
  auth: { currentUser: { email: 'test@example.com' } },
  firebaseReady: Promise.resolve(),
}));

// Mock firebase/storage
vi.mock('firebase/storage', () => ({
  ref: vi.fn(),
  uploadBytes: vi.fn(),
  getDownloadURL: vi.fn(),
  listAll: vi.fn(),
  deleteObject: vi.fn(),
  getMetadata: vi.fn(),
}));

// Mock storageListFactories helpers
vi.mock('@/services/backup/storageListFactories', () => ({
  createListYears: vi.fn(() => vi.fn()),
  createListMonths: vi.fn(() => vi.fn()),
  createListFilesInMonthWithReport: vi.fn(() => vi.fn()),
}));

describe('cudyrStorageService', () => {
  const mockDate = '2025-01-01';
  const mockBlob = new Blob(['content']);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('uploadCudyrExcel', () => {
    it('should upload CUDYR and attempt to delete legacy files without calling getDownloadURL', async () => {
      vi.mocked(uploadBytes).mockResolvedValue({} as Awaited<ReturnType<typeof uploadBytes>>);
      vi.mocked(getMetadata).mockResolvedValue({} as Awaited<ReturnType<typeof getMetadata>>);

      const path = await uploadCudyrExcel(mockBlob, mockDate);

      expect(path).toBe('cudyr-backup/2025/01/01-01-2025 - CUDYR.xlsx');
      expect(getDownloadURL).not.toHaveBeenCalled();
      expect(uploadBytes).toHaveBeenCalledWith(
        undefined,
        mockBlob,
        expect.objectContaining({
          cacheControl: 'private, no-store',
        })
      );
    });

    it('returns structured upload failures for restricted storage', async () => {
      vi.mocked(uploadBytes).mockRejectedValue({ code: 'storage/unauthorized' });

      const result = await uploadCudyrExcelWithResult(mockBlob, mockDate);

      expect(result.status).toBe('permission_denied');
    });
  });

  describe('cudyrExistsDetailed', () => {
    it('should return available if metadata is found', async () => {
      vi.mocked(getMetadata).mockResolvedValue({} as Awaited<ReturnType<typeof getMetadata>>);

      await expect(cudyrExistsDetailed(mockDate)).resolves.toEqual({
        exists: true,
        status: 'available',
      });
    });

    it('should return missing if object not found', async () => {
      vi.mocked(getMetadata).mockRejectedValue({ code: 'storage/object-not-found' });

      await expect(cudyrExistsDetailed(mockDate)).resolves.toEqual({
        exists: false,
        status: 'missing',
      });
    });

    it('returns restricted status for unauthorized/unauthenticated lookups', async () => {
      vi.mocked(getMetadata).mockRejectedValue({ code: 'storage/unauthorized' });
      await expect(cudyrExistsDetailed(mockDate)).resolves.toEqual({
        exists: false,
        status: 'restricted',
      });

      vi.mocked(getMetadata).mockRejectedValue({ code: 'storage/unauthenticated' });
      await expect(cudyrExistsDetailed(mockDate)).resolves.toEqual({
        exists: false,
        status: 'restricted',
      });
    });

    it('returns restricted when storage reports 403/404 through unknown error payload', async () => {
      vi.mocked(getMetadata).mockRejectedValue({
        code: 'storage/unknown',
        customData: { serverResponse: 'status=403 Forbidden' },
      });
      await expect(cudyrExistsDetailed(mockDate)).resolves.toEqual({
        exists: false,
        status: 'restricted',
      });
    });

    it('returns invalid_date for invalid date format without throwing', async () => {
      await expect(cudyrExistsDetailed('01-01-2025')).resolves.toEqual({
        exists: false,
        status: 'invalid_date',
      });
    });
  });

  describe('deleteCudyrFile', () => {
    it('swallows expected storage misses', async () => {
      vi.mocked(deleteObject).mockRejectedValue({ code: 'storage/object-not-found' });
      await expect(deleteCudyrFile(mockDate)).resolves.toBeUndefined();
    });

    it('rethrows unexpected errors', async () => {
      vi.mocked(deleteObject).mockRejectedValue(new Error('delete failed'));
      await expect(deleteCudyrFile(mockDate)).rejects.toThrow('delete failed');
    });

    it('ignores invalid dates during delete', async () => {
      await expect(deleteCudyrFile('01-01-2025')).resolves.toBeUndefined();
      expect(deleteObject).not.toHaveBeenCalled();
    });
  });
});
