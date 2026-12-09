import { describe, expect, it, vi } from 'vitest';

import {
  buildAdminHarness,
  createListUploadReadonlyRecordsHandler,
  createSetPinHandler,
  createSubmitHandler,
  seedPin,
} from './prescriptionAccessFunctions.testSupport';

describe('submitPrescriptionPhoto', () => {
  const validJpegBase64 = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9,
  ]).toString('base64');

  const validPayload = (overrides: Record<string, unknown> = {}) => ({
    pin: '735192',
    prescriptionType: 'comun',
    bedId: 'H5C1',
    patientName: 'Paciente Test',
    patientRut: '11.111.111-1',
    fullImageBase64: validJpegBase64,
    thumbnailBase64: validJpegBase64,
    fullImageWidth: 1200,
    fullImageHeight: 900,
    uploaderDisplayName: 'Estación QR sala',
    ...overrides,
  });

  it('writes Storage blobs + Firestore record on the QR-PIN path', async () => {
    const { admin, accessConfig, writtenPrescriptions, storedBlobs } = buildAdminHarness();
    await seedPin(accessConfig, '735192');

    const handler = createSubmitHandler({
      firestore: admin.firestore(),
      storage: admin.storage(),
      resolveRoleForEmail: vi.fn(),
    });

    const result = await handler(validPayload(), undefined);

    expect(result).toMatchObject({ id: expect.stringMatching(/^rx_/) });
    const id = (result as { id: string }).id;

    const storageEntries = Object.keys(storedBlobs);
    expect(storageEntries).toHaveLength(2);
    expect(storageEntries.some(key => key.endsWith('/full.jpg'))).toBe(true);
    expect(storageEntries.some(key => key.endsWith('/thumb.jpg'))).toBe(true);

    const persisted = writtenPrescriptions[id];
    expect(persisted).toMatchObject({
      id,
      prescriptionType: 'comun',
      bedId: 'H5C1',
      patientName: 'Paciente Test',
      uploader: { source: 'qr_pin', displayName: 'Estación QR sala' },
      createdAt: '2026-05-04T12:00:00.000Z',
      expiresAt: '2026-06-03T12:00:00.000Z',
    });
    expect(persisted.image).toMatchObject({
      contentType: 'image/jpeg',
      width: 1200,
      height: 900,
    });
  });

  it('removes uploaded blobs and releases quota slot if the Firestore prescription write fails', async () => {
    const { admin, accessConfig, uploadQuota, storedBlobs } = buildAdminHarness({
      failPrescriptionWrite: true,
    });
    await seedPin(accessConfig, '735192');

    const handler = createSubmitHandler({
      firestore: admin.firestore(),
      storage: admin.storage(),
      resolveRoleForEmail: vi.fn(),
    });

    await expect(handler(validPayload(), undefined)).rejects.toThrow(
      'forced Firestore write failure'
    );
    expect(Object.keys(storedBlobs)).toHaveLength(0);
    expect(uploadQuota.data?.recentSlots).toEqual([]);
  });

  it('accepts an authenticated nurse_hospital caller without PIN', async () => {
    const { admin, writtenPrescriptions } = buildAdminHarness();
    const resolveRoleForEmail = vi.fn().mockResolvedValue('nurse_hospital');

    const handler = createSubmitHandler({
      firestore: admin.firestore(),
      storage: admin.storage(),
      resolveRoleForEmail,
    });
    const payload = validPayload();
    delete (payload as Record<string, unknown>).pin;

    const result = await handler(payload, {
      auth: { uid: 'nurse-1', token: { email: 'enf@h.cl' } },
    });

    const id = (result as { id: string }).id;
    expect(writtenPrescriptions[id].uploader).toMatchObject({
      source: 'authenticated',
      uid: 'nurse-1',
      email: 'enf@h.cl',
    });
  });

  it('rejects an authenticated caller without an allowed role and no PIN', async () => {
    const { admin } = buildAdminHarness();
    const resolveRoleForEmail = vi.fn().mockResolvedValue('viewer');

    const handler = createSubmitHandler({
      firestore: admin.firestore(),
      storage: admin.storage(),
      resolveRoleForEmail,
    });
    const payload = validPayload();
    delete (payload as Record<string, unknown>).pin;

    await expect(
      handler(payload, { auth: { uid: 'visit-1', token: { email: 'visit@h.cl' } } })
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('validates patient identity against today census when dailyRecords are present', async () => {
    const { admin, accessConfig, writtenPrescriptions, storedBlobs } = buildAdminHarness({
      dailyRecords: {
        '2026-05-04': {
          beds: {
            H5C1: {
              bedId: 'H5C1',
              patientName: 'Paciente Canónico',
              rut: '11.111.111-1',
            },
          },
        },
      },
    });
    await seedPin(accessConfig, '735192');

    const handler = createSubmitHandler({
      firestore: admin.firestore(),
      storage: admin.storage(),
      resolveRoleForEmail: vi.fn(),
    });

    await expect(
      handler(validPayload({ patientRut: '99.999.999-9' }), undefined)
    ).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(Object.keys(storedBlobs)).toHaveLength(0);

    const ok = (await handler(
      validPayload({ patientName: 'Nombre Cliente Alterado', patientRut: '11111111-1' }),
      undefined
    )) as { id: string };
    expect(writtenPrescriptions[ok.id]).toMatchObject({
      bedId: 'H5C1',
      patientName: 'Paciente Canónico',
      patientRut: '11.111.111-1',
    });
  });

  describe('when the role of a signed-in caller cannot be read', () => {
    const session = { auth: { uid: 'google-1', token: { email: 'google@h.cl' } } };
    const rolesReadError = new Error('Synthetic roles read unavailable');

    it('still accepts a valid PIN, as a QR upload', async () => {
      const { admin, accessConfig, writtenPrescriptions, storedBlobs } = buildAdminHarness();
      await seedPin(accessConfig, '735192');
      const handler = createSubmitHandler({
        firestore: admin.firestore(),
        storage: admin.storage(),
        resolveRoleForEmail: vi.fn().mockRejectedValue(rolesReadError),
      });

      const { id } = (await handler(validPayload(), session)) as { id: string };

      expect(writtenPrescriptions[id].uploader).toMatchObject({ source: 'qr_pin' });
      expect(Object.keys(storedBlobs)).toHaveLength(2);
    });

    it('still rejects a wrong PIN and stores nothing', async () => {
      const { admin, accessConfig, storedBlobs } = buildAdminHarness();
      await seedPin(accessConfig, '735192');
      const handler = createSubmitHandler({
        firestore: admin.firestore(),
        storage: admin.storage(),
        resolveRoleForEmail: vi.fn().mockRejectedValue(rolesReadError),
      });

      await expect(handler(validPayload({ pin: '000000' }), session)).rejects.toMatchObject({
        code: 'permission-denied',
      });
      expect(storedBlobs).toEqual({});
    });

    it('still lets a valid PIN open the readonly list', async () => {
      const { admin, accessConfig } = buildAdminHarness();
      await seedPin(accessConfig, '735192');
      const handler = createListUploadReadonlyRecordsHandler({
        firestore: admin.firestore(),
        storage: admin.storage(),
        resolveRoleForEmail: vi.fn().mockRejectedValue(rolesReadError),
      });

      await expect(handler({ pin: '735192', date: '2026-05-04' }, session)).resolves.toMatchObject({
        date: '2026-05-04',
      });
      await expect(handler({ date: '2026-05-04' }, session)).rejects.toBe(rolesReadError);
    });

    it('reports the failed read when there is no PIN to fall back on', async () => {
      const { admin, storedBlobs } = buildAdminHarness();
      const handler = createSubmitHandler({
        firestore: admin.firestore(),
        storage: admin.storage(),
        resolveRoleForEmail: vi.fn().mockRejectedValue(rolesReadError),
      });
      const payload = validPayload();
      delete (payload as Record<string, unknown>).pin;

      await expect(handler(payload, session)).rejects.toBe(rolesReadError);
      expect(storedBlobs).toEqual({});
    });
  });

  it('rejects an unsupported prescription type', async () => {
    const { admin, accessConfig } = buildAdminHarness();
    await seedPin(accessConfig, '735192');
    const handler = createSubmitHandler({
      firestore: admin.firestore(),
      storage: admin.storage(),
      resolveRoleForEmail: vi.fn(),
    });

    await expect(
      handler(validPayload({ prescriptionType: 'antibioticos' }), undefined)
    ).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('persists Stock de Hospitalizados as a non-patient assignment category', async () => {
    const { admin, accessConfig, writtenPrescriptions } = buildAdminHarness();
    await seedPin(accessConfig, '735192');
    const handler = createSubmitHandler({
      firestore: admin.firestore(),
      storage: admin.storage(),
      resolveRoleForEmail: vi.fn(),
    });

    const result = await handler(
      validPayload({
        assignmentScope: 'hospitalized_stock',
        bedId: undefined,
        patientName: undefined,
        patientRut: undefined,
      }),
      undefined
    );

    const id = (result as { id: string }).id;
    expect(writtenPrescriptions[id]).toMatchObject({
      assignmentScope: 'hospitalized_stock',
    });
    expect(writtenPrescriptions[id]).not.toHaveProperty('bedId');
    expect(writtenPrescriptions[id]).not.toHaveProperty('patientName');
    expect(writtenPrescriptions[id]).not.toHaveProperty('patientRut');
  });

  it('rejects oversized image payloads', async () => {
    const { admin, accessConfig } = buildAdminHarness();
    await seedPin(accessConfig, '735192');
    const handler = createSubmitHandler({
      firestore: admin.firestore(),
      storage: admin.storage(),
      resolveRoleForEmail: vi.fn(),
    });

    const tooBig = Buffer.alloc(5 * 1024 * 1024).toString('base64');
    await expect(
      handler(validPayload({ fullImageBase64: tooBig }), undefined)
    ).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('rejects non-JPEG bytes (HTML, SVG, PNG, text) and malformed base64 without storing blobs or consuming quota', async () => {
    const { admin, accessConfig, uploadQuota, storedBlobs } = buildAdminHarness();
    await seedPin(accessConfig, '735192');
    const handler = createSubmitHandler({
      firestore: admin.firestore(),
      storage: admin.storage(),
      resolveRoleForEmail: vi.fn(),
    });

    const invalidInputs = [
      Buffer.from('<html><script>alert(1)</script></html>').toString('base64'),
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64'),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64'),
      'not-valid-base64!!!',
    ];

    for (const badPayload of invalidInputs) {
      await expect(
        handler(validPayload({ fullImageBase64: badPayload }), undefined)
      ).rejects.toMatchObject({ code: 'invalid-argument' });
      await expect(
        handler(validPayload({ thumbnailBase64: badPayload }), undefined)
      ).rejects.toMatchObject({ code: 'invalid-argument' });
    }

    expect(storedBlobs).toEqual({});
    expect(uploadQuota.data).toBeNull();
  });

  it('enforces the hourly upload quota and prunes expired slots', async () => {
    const { admin, accessConfig, uploadQuota, storedBlobs } = buildAdminHarness();
    await seedPin(accessConfig, '735192');
    const nowMs = Date.now();
    uploadQuota.data = {
      recentSlots: Array.from({ length: 120 }, (_, index) => ({
        id: `slot-${index}`,
        at: nowMs - 10_000,
      })),
    };

    const handler = createSubmitHandler({
      firestore: admin.firestore(),
      storage: admin.storage(),
      resolveRoleForEmail: vi.fn(),
    });

    await expect(handler(validPayload(), undefined)).rejects.toMatchObject({
      code: 'resource-exhausted',
    });
    expect(storedBlobs).toEqual({});

    // Replace one slot with an expired entry (> 1h old) so the upload succeeds and prunes it.
    uploadQuota.data = {
      recentSlots: [
        { id: 'expired-slot', at: nowMs - 61 * 60 * 1000 },
        ...Array.from({ length: 119 }, (_, index) => ({
          id: `slot-${index}`,
          at: nowMs - 10_000,
        })),
      ],
    };

    await expect(handler(validPayload(), undefined)).resolves.toMatchObject({
      id: expect.stringMatching(/^rx_/),
    });
    expect(uploadQuota.data?.recentSlots).toHaveLength(120);
  });
});

describe('setPrescriptionAccessPin', () => {
  it('hashes and persists the new PIN for admin callers', async () => {
    const { admin, accessConfig } = buildAdminHarness();
    const resolveRoleForEmail = vi.fn().mockResolvedValue('admin');

    const handler = createSetPinHandler({
      firestore: admin.firestore(),
      resolveRoleForEmail,
    });
    await handler(
      { newPin: '835412' },
      {
        auth: { uid: 'a-1', token: { email: 'admin@h.cl' } },
      }
    );

    expect(accessConfig.data).toMatchObject({
      pinUpdatedBy: 'admin@h.cl',
      pinHash: expect.any(String),
      pinSalt: expect.any(String),
      pinHashAlgorithm: 'scrypt',
      pinPolicyVersion: 2,
      failedAttempts: 0,
      lockedUntil: null,
      globalFailedAttempts: 0,
      globalFailureWindowStartedAt: null,
      globalLockedUntil: null,
    });
  });

  it('rejects non-admin callers', async () => {
    const { admin } = buildAdminHarness();
    const resolveRoleForEmail = vi.fn().mockResolvedValue('nurse_hospital');

    const handler = createSetPinHandler({
      firestore: admin.firestore(),
      resolveRoleForEmail,
    });
    await expect(
      handler(
        { newPin: '835412' },
        {
          auth: { uid: 'n-1', token: { email: 'enf@h.cl' } },
        }
      )
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('rejects unauthenticated callers', async () => {
    const { admin } = buildAdminHarness();
    const handler = createSetPinHandler({
      firestore: admin.firestore(),
      resolveRoleForEmail: vi.fn(),
    });
    await expect(handler({ newPin: '835412' }, undefined)).rejects.toMatchObject({
      code: 'unauthenticated',
    });
  });

  it('rejects newly configured PINs shorter than 6 characters', async () => {
    const { admin } = buildAdminHarness();
    const handler = createSetPinHandler({
      firestore: admin.firestore(),
      resolveRoleForEmail: vi.fn().mockResolvedValue('admin'),
    });
    await expect(
      handler({ newPin: '1234' }, { auth: { uid: 'a-1', token: { email: 'admin@h.cl' } } })
    ).rejects.toMatchObject({ code: 'invalid-argument' });
  });
});
