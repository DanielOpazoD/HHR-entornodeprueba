import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getMetadata, getDownloadURL, deleteObject, uploadBytes } from 'firebase/storage';
import {
  deletePdf,
  pdfExistsDetailed,
  uploadPdfWithResult,
} from '@/services/backup/pdfStorageService';

vi.mock('@/services/firebase-runtime/firebaseConfig', () => ({
  storage: {},
  getStorageInstance: vi.fn().mockResolvedValue({}),
  auth: { currentUser: { email: 'test@example.com' } },
  firebaseReady: Promise.resolve(),
}));

vi.mock('firebase/storage', () => ({
  ref: vi.fn(),
  uploadBytes: vi.fn(),
  getDownloadURL: vi.fn(),
  listAll: vi.fn(),
  deleteObject: vi.fn(),
  getMetadata: vi.fn(),
}));

describe('pdfStorageService runtime resilience', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns invalid_date for invalid date formats without throwing', async () => {
    await expect(pdfExistsDetailed('19-02-2026', 'night')).resolves.toEqual({
      exists: false,
      status: 'invalid_date',
    });
  });

  it('returns detailed restricted status for unauthorized/unauthenticated checks', async () => {
    vi.mocked(getMetadata).mockRejectedValue({ code: 'storage/unauthorized' });
    await expect(pdfExistsDetailed('2026-02-19', 'day')).resolves.toEqual({
      exists: false,
      status: 'restricted',
    });

    vi.mocked(getMetadata).mockRejectedValue({ code: 'storage/unauthenticated' });
    await expect(pdfExistsDetailed('2026-02-19', 'night')).resolves.toEqual({
      exists: false,
      status: 'restricted',
    });
  });

  it('delete swallows expected miss errors and rethrows unexpected ones', async () => {
    vi.mocked(deleteObject).mockRejectedValueOnce({ code: 'storage/object-not-found' });
    await expect(deletePdf('2026-02-19', 'day')).resolves.toBeUndefined();

    vi.mocked(deleteObject).mockRejectedValueOnce(new Error('delete failed'));
    await expect(deletePdf('2026-02-19', 'night')).rejects.toThrow('delete failed');
  });

  it('delete ignores invalid date inputs', async () => {
    await expect(deletePdf('19-02-2026', 'day')).resolves.toBeUndefined();
    expect(deleteObject).not.toHaveBeenCalled();
  });

  it('returns structured upload failures instead of throwing', async () => {
    vi.mocked(uploadBytes).mockRejectedValue({ code: 'storage/unauthorized' });

    const result = await uploadPdfWithResult(new Blob(['pdf']), '2026-02-19', 'day');

    expect(result.status).toBe('permission_denied');
  });

  it('uploads PDF handoff backups with private no-store cacheControl without minting getDownloadURL', async () => {
    vi.mocked(uploadBytes).mockResolvedValueOnce({} as never);

    const result = await uploadPdfWithResult(new Blob(['pdf']), '2026-02-19', 'day');

    expect(result.status).toBe('success');
    expect(result.data).toBe('entregas-enfermeria/2026/02/19-02-2026 - Turno Largo.pdf');
    expect(getDownloadURL).not.toHaveBeenCalled();
    expect(uploadBytes).toHaveBeenCalledWith(
      undefined,
      expect.any(Blob),
      expect.objectContaining({
        contentType: 'application/pdf',
        cacheControl: 'private, no-store',
      })
    );
  });
});
