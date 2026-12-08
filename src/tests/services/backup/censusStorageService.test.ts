import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteObject, getDownloadURL, uploadBytes } from 'firebase/storage';

const { refMock, getMetadataMock, listAllMock } = vi.hoisted(() => ({
  refMock: vi.fn((_storage: unknown, path: string) => ({
    fullPath: path,
    name: path.split('/').pop(),
  })),
  getMetadataMock: vi.fn(),
  listAllMock: vi.fn(),
}));

vi.mock('firebase/storage', () => ({
  ref: refMock,
  uploadBytes: vi.fn(),
  getDownloadURL: vi.fn(),
  deleteObject: vi.fn(),
  getMetadata: getMetadataMock,
  listAll: listAllMock,
}));

vi.mock('@/services/firebase-runtime/firebaseConfig', () => ({
  storage: {} as Record<string, never>,
  getStorageInstance: vi.fn().mockResolvedValue({} as Record<string, never>),
  auth: { currentUser: null },
  firebaseReady: Promise.resolve(),
}));

import {
  checkCensusExists,
  checkCensusExistsDetailed,
  deleteCensusFile,
  uploadCensusWithResult,
} from '@/services/backup/censusStorageService';

describe('censusStorageService', () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

  afterAll(() => {
    warnSpy.mockRestore();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('queries just the exact daily file to confirm the backup exists', async () => {
    const filePath = 'censo-diario/2026/02/19-02-2026 - Censo Diario.xlsx';
    getMetadataMock.mockResolvedValue({ fullPath: filePath });

    await expect(checkCensusExists('2026-02-19')).resolves.toBe(true);

    expect(refMock).toHaveBeenCalledWith({}, filePath);
    expect(getMetadataMock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ fullPath: filePath })
    );
    expect(listAllMock).not.toHaveBeenCalled();
  });

  it('reports missing when the exact backup object does not exist', async () => {
    getMetadataMock.mockRejectedValue({ code: 'storage/object-not-found' });

    await expect(checkCensusExistsDetailed('2026-02-19')).resolves.toEqual({
      exists: false,
      status: 'missing',
    });
  });

  it('returns detailed restricted status on unauthorized lookup', async () => {
    getMetadataMock.mockRejectedValue({ code: 'storage/unauthorized' });

    await expect(checkCensusExistsDetailed('2026-02-19')).resolves.toEqual({
      exists: false,
      status: 'restricted',
    });
  });

  it('returns false for invalid input date without crashing', async () => {
    const exists = await checkCensusExists('19-02-2026');
    expect(exists).toBe(false);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('ignores delete requests with invalid date format', async () => {
    await expect(deleteCensusFile('19-02-2026')).resolves.toBeUndefined();
    expect(deleteObject).not.toHaveBeenCalled();
  });

  it('uploads daily census backups with private no-store cacheControl', async () => {
    vi.mocked(uploadBytes).mockResolvedValueOnce({} as never);
    vi.mocked(getDownloadURL).mockResolvedValueOnce('https://storage.test/census.xlsx');

    const result = await uploadCensusWithResult(new Blob(['xlsx']), '2026-02-19');

    expect(result.status).toBe('success');
    expect(uploadBytes).toHaveBeenCalledWith(
      expect.objectContaining({ fullPath: 'censo-diario/2026/02/19-02-2026 - Censo Diario.xlsx' }),
      expect.any(Blob),
      expect.objectContaining({
        cacheControl: 'private, no-store',
      })
    );
  });
});
