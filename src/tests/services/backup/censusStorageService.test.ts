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
  checkCensusExistsDetailed,
  deleteCensusFile,
  uploadCensus,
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

    await expect(checkCensusExistsDetailed('2026-02-19')).resolves.toEqual({
      exists: true,
      status: 'available',
    });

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

  it('returns invalid_date status for invalid input date without crashing', async () => {
    await expect(checkCensusExistsDetailed('19-02-2026')).resolves.toEqual({
      exists: false,
      status: 'invalid_date',
    });
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('ignores delete requests with invalid date format and rethrows permission errors', async () => {
    await expect(deleteCensusFile('19-02-2026')).resolves.toBeUndefined();
    expect(deleteObject).not.toHaveBeenCalled();

    vi.mocked(deleteObject).mockRejectedValueOnce({ code: 'storage/unauthorized' });
    await expect(deleteCensusFile('2026-03-15')).rejects.toEqual({
      code: 'storage/unauthorized',
    });
  });

  it('uploads daily census backups with private no-store cacheControl without calling getDownloadURL', async () => {
    vi.mocked(uploadBytes).mockResolvedValueOnce({} as never);

    const path = await uploadCensus(new Blob(['xlsx']), '2026-02-19');

    expect(path).toBe('censo-diario/2026/02/19-02-2026 - Censo Diario.xlsx');
    expect(getDownloadURL).not.toHaveBeenCalled();
    expect(uploadBytes).toHaveBeenCalledWith(
      expect.objectContaining({ fullPath: 'censo-diario/2026/02/19-02-2026 - Censo Diario.xlsx' }),
      expect.any(Blob),
      expect.objectContaining({
        cacheControl: 'private, no-store',
      })
    );
  });
});
