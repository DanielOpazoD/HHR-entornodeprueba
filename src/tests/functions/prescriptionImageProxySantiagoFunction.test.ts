import { Readable } from 'node:stream';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const requireFromFunctions = createRequire(require.resolve('firebase-functions/v2/https'));
const express = requireFromFunctions('express');
const {
  createPrescriptionImageProxySantiagoFunction,
  detectPassthroughImageType,
  isAllowedPrescriptionImageSource,
  isAllowedPrescriptionStoragePath,
} = require('../../../functions/lib/prescriptions/prescriptionImageProxySantiagoFunction.js');

const ORIGIN = 'https://hhr-hospitalizados.app';
const VALID_STORAGE_URL =
  'https://firebasestorage.googleapis.com/v0/b/hhr-pruebas.firebasestorage.app/o/prescriptions%2Fhhr%2Frx-1%2Ffull.jpg?alt=media&token=abc';
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

const withFunction = async (
  deps: Record<string, unknown>,
  verify: (endpoint: string) => Promise<void>
) => {
  const app = express();
  app.use(
    express.json({
      verify: (req: { rawBody?: Buffer }, _res: unknown, buf: Buffer) => {
        req.rawBody = buf;
      },
    })
  );
  app.use(createPrescriptionImageProxySantiagoFunction(deps));
  const server = createServer(app);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected bound port');
    await verify(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
};

describe('prescriptionImageProxySantiago: optimized prescription image proxy in Santiago Gen 2', () => {
  beforeEach(() => {
    vi.stubEnv('GCLOUD_PROJECT', 'hhr-pruebas');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('declares a Santiago Gen 2 HTTP endpoint with public invoker and 512MiB memory', () => {
    expect(createPrescriptionImageProxySantiagoFunction({}).__endpoint).toMatchObject({
      platform: 'gcfv2',
      region: ['southamerica-west1'],
      serviceAccountEmail: 'hhr-pruebas@appspot.gserviceaccount.com',
      availableMemoryMb: 512,
      timeoutSeconds: 60,
      maxInstances: 10,
      minInstances: 0,
      httpsTrigger: { invoker: ['public'] },
    });
  });

  it('restricts remote sources to HHR Firebase Storage prescription paths with alt=media', () => {
    const env = { GCLOUD_PROJECT: 'hhr-pruebas' };
    expect(isAllowedPrescriptionImageSource(VALID_STORAGE_URL, env)).toBe(true);
    expect(
      isAllowedPrescriptionImageSource(
        'https://firebasestorage.googleapis.com/v0/b/other-bucket.appspot.com/o/prescriptions%2F1.jpg?alt=media',
        env
      )
    ).toBe(false);
    expect(
      isAllowedPrescriptionImageSource(
        'https://firebasestorage.googleapis.com/v0/b/hhr-pruebas.firebasestorage.app/o/patients%2F1.jpg?alt=media',
        env
      )
    ).toBe(false);
    expect(
      isAllowedPrescriptionImageSource(
        'https://firebasestorage.googleapis.com/v0/b/hhr-pruebas.firebasestorage.app/o/prescriptions%2F..%2Fsecret.jpg?alt=media',
        env
      )
    ).toBe(false);
    expect(isAllowedPrescriptionImageSource('http://127.0.0.1:9999/fixture.jpg', env)).toBe(false);
    expect(
      isAllowedPrescriptionImageSource('http://127.0.0.1:9999/fixture.jpg', {
        ...env,
        HHR_ALLOW_PRESCRIPTION_IMAGE_PROXY_FIXTURE: 'true',
      })
    ).toBe(true);
  });

  it('returns optimized binary JPEG with CORS exposed header and falls back safely on transform failure', async () => {
    const optimizedBytes = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 1, 2, 3]);
    const transformImage = vi.fn(async () => optimizedBytes);
    const fetchImpl = vi.fn(async () => new Response(JPEG_BYTES, { status: 200 }));

    await withFunction({ fetchImpl, transformImage }, async endpoint => {
      const preflight = await fetch(endpoint, {
        method: 'OPTIONS',
        headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'GET' },
      });
      expect(preflight.status).toBe(204);

      const badOrigin = await fetch(
        `${endpoint}?${new URLSearchParams({ url: VALID_STORAGE_URL })}`,
        { headers: { Origin: 'https://evil.example' } }
      );
      expect(badOrigin.status).toBe(403);

      const badSource = await fetch(`${endpoint}?url=https://evil.example/x.jpg`, {
        headers: { Origin: ORIGIN },
      });
      expect(badSource.status).toBe(400);

      const ok = await fetch(
        `${endpoint}?${new URLSearchParams({ url: VALID_STORAGE_URL, w: '980', q: '66' })}`,
        { headers: { Origin: ORIGIN } }
      );
      expect(ok.status).toBe(200);
      expect(ok.headers.get('content-type')).toBe('image/jpeg');
      expect(ok.headers.get('x-prescription-image-optimization')).toBe('optimized');
      expect(ok.headers.get('access-control-expose-headers')).toContain(
        'X-Prescription-Image-Optimization'
      );
      expect(ok.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
      expect(Buffer.from(await ok.arrayBuffer())).toEqual(optimizedBytes);
      expect(transformImage).toHaveBeenCalledWith(expect.any(Uint8Array), {
        width: 980,
        quality: 66,
      });
    });

    // Fallback path verifies magic bytes and rejects HTML/SVG spoofing with 415.
    const failingTransform = vi.fn(async () => {
      throw new Error('sharp failed');
    });
    await withFunction(
      {
        fetchImpl: vi.fn(async () => new Response(JPEG_BYTES, { status: 200 })),
        transformImage: failingTransform,
      },
      async endpoint => {
        const fallback = await fetch(
          `${endpoint}?${new URLSearchParams({ url: VALID_STORAGE_URL })}`,
          { headers: { Origin: ORIGIN } }
        );
        expect(fallback.status).toBe(200);
        expect(fallback.headers.get('x-prescription-image-optimization')).toBe('fallback');
      }
    );

    await withFunction(
      {
        fetchImpl: vi.fn(async () => new Response('<svg>xss</svg>', { status: 200 })),
        transformImage: failingTransform,
      },
      async endpoint => {
        const spoofed = await fetch(
          `${endpoint}?${new URLSearchParams({ url: VALID_STORAGE_URL })}`,
          { headers: { Origin: ORIGIN } }
        );
        expect(spoofed.status).toBe(415);
      }
    );

    expect(
      detectPassthroughImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    ).toBe('image/png');
  });

  it('enforces size limits (413) and rate limits (429)', async () => {
    await withFunction(
      {
        fetchImpl: vi.fn(
          async () =>
            new Response(JPEG_BYTES, {
              status: 200,
              headers: { 'Content-Length': '20000000' },
            })
        ),
        maxImageBytes: 1024,
      },
      async endpoint => {
        const res = await fetch(`${endpoint}?${new URLSearchParams({ url: VALID_STORAGE_URL })}`, {
          headers: { Origin: ORIGIN },
        });
        expect(res.status).toBe(413);
      }
    );

    await withFunction({ isRateLimited: vi.fn(() => true) }, async endpoint => {
      const res = await fetch(`${endpoint}?${new URLSearchParams({ url: VALID_STORAGE_URL })}`, {
        headers: { Origin: ORIGIN },
      });
      expect(res.status).toBe(429);
    });
  });

  it('validates prescription storage paths strictly for authenticated POST requests', () => {
    expect(isAllowedPrescriptionStoragePath('prescriptions/hanga_roa/rx-1/full.jpg')).toBe(true);
    expect(isAllowedPrescriptionStoragePath('prescriptions/hhr/rx_2/full.png')).toBe(true);
    expect(isAllowedPrescriptionStoragePath('patients/hanga_roa/rx-1/full.jpg')).toBe(false);
    expect(isAllowedPrescriptionStoragePath('prescriptions/hanga_roa/../secret/full.jpg')).toBe(
      false
    );
    expect(
      isAllowedPrescriptionStoragePath('prescriptions/hanga_roa/rx-1/full.jpg?alt=media')
    ).toBe(false);
    expect(isAllowedPrescriptionStoragePath('')).toBe(false);
  });

  it('supports authenticated POST via Admin SDK storagePath with role, path, size and 404 checks', async () => {
    const optimizedBytes = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 9, 8, 7]);
    const transformImage = vi.fn(async () => optimizedBytes);
    const verifyIdToken = vi.fn(async (token: string) => {
      if (token !== 'valid-token') throw new Error('bad token');
      return { uid: 'uid-nurse-1', email: 'nurse@hospital.cl' };
    });
    const resolveRoleForEmail = vi.fn(async () => 'nurse_hospital');
    const storageFile = (bytes: Buffer, size = bytes.length, missing = false) => ({
      getMetadata: vi.fn(async () => {
        if (missing) {
          const err = Object.assign(new Error('not found'), { code: 404 });
          throw err;
        }
        return [{ size }];
      }),
      createReadStream: vi.fn(() => Readable.from([bytes])),
    });

    let activeFile = storageFile(JPEG_BYTES);
    const getStorage = vi.fn(() => ({
      bucket: () => ({
        file: vi.fn(() => activeFile),
      }),
    }));

    await withFunction(
      { verifyIdToken, resolveRoleForEmail, getStorage, transformImage, maxImageBytes: 1024 },
      async endpoint => {
        const preflight = await fetch(endpoint, {
          method: 'OPTIONS',
          headers: {
            Origin: ORIGIN,
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'Authorization, Content-Type',
          },
        });
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get('access-control-allow-methods')).toContain('POST');
        expect(preflight.headers.get('access-control-allow-headers')).toContain('Authorization');

        const unauth = await fetch(endpoint, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ storagePath: 'prescriptions/hhr/rx-1/full.jpg' }),
        });
        expect(unauth.status).toBe(401);

        resolveRoleForEmail.mockResolvedValueOnce('unauthorized_role');
        const forbidden = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            Authorization: 'Bearer valid-token',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ storagePath: 'prescriptions/hhr/rx-1/full.jpg' }),
        });
        expect(forbidden.status).toBe(403);

        resolveRoleForEmail.mockResolvedValueOnce('doctor_specialist');
        const specialistOk = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            Authorization: 'Bearer valid-token',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ storagePath: 'prescriptions/hhr/rx-1/full.jpg' }),
        });
        expect(specialistOk.status).toBe(200);

        const badPath = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            Authorization: 'Bearer valid-token',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ storagePath: 'prescriptions/hhr/../secret/full.jpg' }),
        });
        expect(badPath.status).toBe(400);

        activeFile = storageFile(JPEG_BYTES, JPEG_BYTES.length, true);
        const notFound = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            Authorization: 'Bearer valid-token',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ storagePath: 'prescriptions/hhr/missing/full.jpg' }),
        });
        expect(notFound.status).toBe(404);

        activeFile = storageFile(JPEG_BYTES, 2048);
        const tooLarge = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            Authorization: 'Bearer valid-token',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ storagePath: 'prescriptions/hhr/huge/full.jpg' }),
        });
        expect(tooLarge.status).toBe(413);

        activeFile = storageFile(JPEG_BYTES);
        const ok = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            Authorization: 'Bearer valid-token',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            storagePath: 'prescriptions/hhr/rx-1/full.jpg',
            width: 980,
            quality: 66,
          }),
        });
        expect(ok.status).toBe(200);
        expect(ok.headers.get('content-type')).toBe('image/jpeg');
        expect(ok.headers.get('x-prescription-image-optimization')).toBe('optimized');
        expect(ok.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
        expect(Buffer.from(await ok.arrayBuffer())).toEqual(optimizedBytes);
        expect(transformImage).toHaveBeenCalledWith(expect.any(Uint8Array), {
          width: 980,
          quality: 66,
        });
      }
    );
  });
});
