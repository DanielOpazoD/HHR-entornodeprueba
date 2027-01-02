import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createReminderImageService } from '@/features/reminders/services/ReminderImageService';
import { ReminderTabSchema } from '@/features/reminders/schemas/reminderSchemas';
import { createUserAvatarProfileService } from '@/services/user-profile/userAvatarProfileService';
import {
  normalizeStorageImage,
  resolveStorageImage,
  storageImageReference,
  readImage,
} from '@/services/storage/storageImageSource';

const bucket = 'hhr-pruebas.firebasestorage.app';
const path = 'reminders/hhr/uno/tab-id-foto.png';
const legacy =
  'https://firebasestorage.googleapis.com/v0/b/' +
  bucket +
  '/o/' +
  encodeURIComponent(path) +
  '?alt=media&token=obsolete&v=123';
const { ref, getBlob } = vi.hoisted(() => ({ ref: vi.fn(), getBlob: vi.fn() }));
vi.mock('firebase/storage', () => ({
  ref,
  getBlob,
  uploadBytes: vi.fn(),
  deleteObject: vi.fn(),
  getDownloadURL: vi.fn(),
}));
vi.mock('@/services/firebase-runtime/storageRuntime', () => ({
  defaultStorageRuntime: { getStorage: async () => ({}) },
}));
vi.mock('@/services/storage/firestore', () => ({ firestoreDb: {} }));
vi.mock('@/services/repositories/repositoryConfig', () => ({ isFirestoreEnabled: () => true }));

describe('imágenes de la pasarela de pruebas', () => {
  beforeEach(() => {
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_HHR_GATEWAY', 'true');
    vi.stubGlobal('location', { origin: 'https://example.test', protocol: 'https:' });
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('retira el token anterior, mantiene la versión y admite desactivar la pasarela', () => {
    const source = storageImageReference(bucket, path, '123');
    expect(normalizeStorageImage(legacy, 'reminders')).toBe(source);
    expect(
      normalizeStorageImage(
        legacy.replace(
          'https://firebasestorage.googleapis.com',
          'https://example.test/api/hhr-firebase/storage'
        ),
        'reminders'
      )
    ).toBe(source);
    expect(resolveStorageImage('/avatars/sol.svg', 'user-avatars')).toEqual({
      direct: '/avatars/sol.svg',
    });
    expect(resolveStorageImage('data:image/png;base64,AQ==', 'user-avatars')?.direct).toBeTruthy();
    vi.stubEnv('VITE_HHR_GATEWAY', 'false');
    expect(resolveStorageImage(source, 'reminders')).toEqual({ bucket, path, version: '123' });
  });

  it('rechaza referencias mal formadas, otros módulos, orígenes y buckets', () => {
    for (const source of [
      legacy.replace(bucket, 'other.appspot.com'),
      legacy.replace('googleapis.com', 'googleapis.com.example.test'),
      legacy.replace(encodeURIComponent(path), '%XX'),
      storageImageReference(bucket, 'clinical-attachments/file', '1'),
      storageImageReference(bucket, 'user-avatars/another/avatar', '1'),
    ])
      expect(resolveStorageImage(source, 'reminders')).toBeNull();
  });

  it('lee bytes autenticados del bucket configurado y rechaza contenido inesperado', async () => {
    ref.mockReturnValue({ bucket, fullPath: path });
    const image = new Blob(['png'], { type: 'image/png' });
    getBlob
      .mockResolvedValueOnce(image)
      .mockResolvedValueOnce(new Blob(['html'], { type: 'text/html' }));
    await expect(readImage(bucket, path)).resolves.toBe(image);
    await expect(readImage(bucket, path)).rejects.toThrow();
    await expect(readImage('other', path)).rejects.toThrow();
    expect(getBlob).toHaveBeenCalledTimes(2);
  });

  it('sube imágenes de pestañas válidas sin obtener un enlace público', async () => {
    const runtime = {
      getStorage: vi.fn().mockResolvedValue({}),
      ref: vi.fn().mockReturnValue({ bucket }),
      uploadBytes: vi.fn().mockResolvedValue({ metadata: { generation: '42' } }),
      getDownloadURL: vi.fn(),
      deleteObject: vi.fn(),
    };
    const result = await createReminderImageService({ runtime }).uploadImage(
      'uno',
      new File(['png'], 'tab-id-foto.png', { type: 'image/png' })
    );
    expect(result.imageUrl).toBe(storageImageReference(bucket, result.imagePath, '42'));
    expect(
      ReminderTabSchema.safeParse({ id: 't', title: 'Prueba', message: '', ...result }).success
    ).toBe(true);
    expect(runtime.getDownloadURL).not.toHaveBeenCalled();
  });

  it('guarda sólo la referencia del avatar y no copia bytes a Firestore tras una denegación', async () => {
    const repository = { getDoc: vi.fn(), setDoc: vi.fn() };
    const sdk = {
      ref: vi.fn().mockReturnValue({ bucket }),
      uploadBytes: vi.fn(),
      getDownloadURL: vi.fn(),
      deleteObject: vi.fn(),
    };
    const storageRuntime = {
      getStorage: vi.fn().mockResolvedValue({}),
      loadStorageModule: vi.fn().mockResolvedValue(sdk),
    };
    const service = createUserAvatarProfileService({ repository, storageRuntime, now: () => 'v1' });
    const input = { uid: 'owner', file: new File(['png'], 'foto.png', { type: 'image/png' }) };
    const profile = await service.uploadAvatar(input);
    expect(profile.photoURL).toBe(storageImageReference(bucket, 'user-avatars/owner/avatar', 'v1'));
    expect(sdk.getDownloadURL).not.toHaveBeenCalled();
    sdk.uploadBytes.mockRejectedValueOnce({ code: 'storage/unauthorized' });
    await expect(service.uploadAvatar(input)).rejects.toMatchObject({
      code: 'storage/unauthorized',
    });
    expect(repository.setDoc).toHaveBeenCalledTimes(1);
  });
});
