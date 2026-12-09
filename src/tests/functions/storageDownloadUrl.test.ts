import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const {
  resolveStorageDownloadUrl,
} = require('../../../functions/lib/runtime/storageDownloadUrl.js');

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('storageDownloadUrl', () => {
  it('uses the local Storage emulator host when FUNCTIONS_EMULATOR or FIREBASE_STORAGE_EMULATOR_HOST is set', async () => {
    vi.stubEnv('FIREBASE_STORAGE_EMULATOR_HOST', '127.0.0.1:9199');
    const storage = {
      bucket: () => ({
        name: 'hhr-test.appspot.com',
        file: () => ({
          getMetadata: vi.fn().mockResolvedValue([
            {
              metadata: { firebaseStorageDownloadTokens: 'tok-abc' },
            },
          ]),
        }),
      }),
    };

    const url = await resolveStorageDownloadUrl(storage, 'prescriptions/hhr/day/photo.jpg', {
      ensureEmulatorToken: true,
    });

    expect(url).toBe(
      'http://127.0.0.1:9199/v0/b/hhr-test.appspot.com/o/prescriptions%2Fhhr%2Fday%2Fphoto.jpg?alt=media&token=tok-abc'
    );
  });

  it('mints a short-lived signed URL in production when getSignedUrl is available', async () => {
    vi.stubEnv('FUNCTIONS_EMULATOR', '');
    vi.stubEnv('FIREBASE_STORAGE_EMULATOR_HOST', '');
    const getSignedUrl = vi.fn().mockResolvedValue(['https://signed.example/item']);
    const storage = {
      bucket: () => ({
        name: 'hhr-prod.appspot.com',
        file: () => ({ getSignedUrl }),
      }),
    };

    const url = await resolveStorageDownloadUrl(storage, 'prescriptions/hhr/day/photo.jpg');

    expect(url).toBe('https://signed.example/item');
    expect(getSignedUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'read',
        expires: expect.any(Number),
      })
    );
  });
});
