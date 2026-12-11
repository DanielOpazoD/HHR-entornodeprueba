import { describe, expect, it, vi } from 'vitest';

import {
  buildAdminHarness,
  createValidatePinHandler,
  createListUploadPatientOptionsHandler,
  createListUploadReadonlyRecordsHandler,
  extractTrustedClientIp,
  seedPin,
  hashPin,
  hashPinLegacySha256,
  computeExpiresAt,
  resolveUploadPatientOptionForExactDate,
  MAX_GLOBAL_PIN_FAILED_ATTEMPTS,
} from './prescriptionAccessFunctions.testSupport';

describe('hashPin / computeExpiresAt', () => {
  it('produces stable hashes for the same pin + salt and different ones for different pins', async () => {
    const salt = 'abc123';
    expect(await hashPin('1234', salt)).toBe(await hashPin('1234', salt));
    expect(await hashPin('1234', salt)).not.toBe(await hashPin('5678', salt));
    expect(await hashPin('1234', salt)).not.toBe(hashPinLegacySha256('1234', salt));
  });

  it('computes the monthly backup review date 30 days after createdAt across month boundaries and legacy types', () => {
    for (const type of ['comun', 'psicotropicos', 'benzodiazepinas', 'legacy_type']) {
      expect(computeExpiresAt(type, '2026-05-04T12:00:00.000Z')).toBe('2026-06-03T12:00:00.000Z');
      expect(computeExpiresAt(type, '2026-01-31T23:30:00.000Z')).toBe('2026-03-02T23:30:00.000Z');
    }
  });
});

const buildPrescriptionRecord = (id: string, createdAt: string) => ({
  id,
  hospitalId: 'hhr',
  prescriptionType: 'comun',
  assignmentScope: 'patient',
  bedId: 'H5C1',
  patientName: `Paciente ${id}`,
  patientRut: '11.111.111-1',
  notes: 'Nota clínica privada',
  image: {
    storagePath: `prescriptions/hhr/${id}/full.jpg`,
    thumbnailStoragePath: `prescriptions/hhr/${id}/thumb.jpg`,
    byteSize: 120000,
    width: 1200,
    height: 900,
    contentType: 'image/jpeg',
  },
  uploader: {
    source: 'authenticated',
    uid: 'uid-nurse-1',
    email: 'enf@hospitalhangaroa.cl',
    displayName: 'Farmacia',
  },
  createdAt,
  expiresAt: '2026-06-03T12:00:00.000Z',
});

describe('validatePrescriptionAccessPin', () => {
  it('returns valid:true when the candidate PIN matches the configured hash', async () => {
    const { admin, accessConfig } = buildAdminHarness();
    await seedPin(accessConfig, '735192');

    const handler = createValidatePinHandler({ firestore: admin.firestore() });
    const result = await handler({ pin: '735192' }, undefined);

    expect(result).toEqual({ valid: true });
  });

  it('rejects when the PIN is wrong', async () => {
    const { admin, accessConfig } = buildAdminHarness();
    await seedPin(accessConfig, '735192');

    const handler = createValidatePinHandler({ firestore: admin.firestore() });
    await expect(handler({ pin: '000000' }, undefined)).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });

  it('rejects cleanly via timing-safe comparison when stored pinHash length differs', async () => {
    const { admin, accessConfig } = buildAdminHarness();
    await seedPin(accessConfig, '735192');
    accessConfig.data = {
      ...accessConfig.data,
      pinHash: 'short-corrupted-hash',
    };

    const handler = createValidatePinHandler({ firestore: admin.firestore() });
    await expect(handler({ pin: '735192' }, undefined)).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });

  it('rejects when no PIN is configured yet', async () => {
    const { admin } = buildAdminHarness();
    const handler = createValidatePinHandler({ firestore: admin.firestore() });
    await expect(handler({ pin: '735192' }, undefined)).rejects.toMatchObject({
      code: 'failed-precondition',
    });
  });

  it('rejects malformed PIN input (empty, shorter than 6 characters, too long)', async () => {
    const { admin, accessConfig } = buildAdminHarness();
    await seedPin(accessConfig, '735192');
    const handler = createValidatePinHandler({ firestore: admin.firestore() });

    await expect(handler({ pin: '' }, undefined)).rejects.toMatchObject({
      code: 'invalid-argument',
    });
    await expect(handler({ pin: '7351' }, undefined)).rejects.toMatchObject({
      code: 'invalid-argument',
    });
    await expect(handler({ pin: '1'.repeat(20) }, undefined)).rejects.toMatchObject({
      code: 'invalid-argument',
    });
  });

  it('forces rotation when stored PIN config uses legacy policy version or non-scrypt hash', async () => {
    const { admin, accessConfig } = buildAdminHarness();
    await seedPin(accessConfig, '735192');
    delete accessConfig.data?.pinPolicyVersion;

    const handler = createValidatePinHandler({ firestore: admin.firestore() });
    await expect(handler({ pin: '735192' }, undefined)).rejects.toMatchObject({
      code: 'failed-precondition',
      message: expect.stringMatching(/rotación/i),
    });

    accessConfig.data = {
      ...accessConfig.data,
      pinPolicyVersion: 2,
      pinHashAlgorithm: 'sha256',
    };
    await expect(handler({ pin: '735192' }, undefined)).rejects.toMatchObject({
      code: 'failed-precondition',
      message: expect.stringMatching(/rotación/i),
    });
  });

  it('derives trusted client IP from the rightmost valid X-Forwarded-For hop so leftmost spoofing cannot evade lockout', async () => {
    expect(
      extractTrustedClientIp({
        headers: { 'x-forwarded-for': '1.2.3.4, 198.51.100.99' },
        ip: '1.2.3.4',
      })
    ).toBe('198.51.100.99');
    expect(
      extractTrustedClientIp({
        headers: { 'x-forwarded-for': 'untrusted, ::ffff:203.0.113.5' },
        ip: '10.0.0.1',
      })
    ).toBe('203.0.113.5');
    expect(
      extractTrustedClientIp({
        headers: { 'x-forwarded-for': 'not-an-ip' },
        socket: { remoteAddress: '127.0.0.1' },
      })
    ).toBe('127.0.0.1');

    const { admin, accessConfig } = buildAdminHarness();
    await seedPin(accessConfig, '735192');
    const handler = createValidatePinHandler({ firestore: admin.firestore() });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const spoofedLeft = `192.0.2.${attempt + 1}`;
      await expect(
        handler(
          { pin: '000000' },
          {
            rawRequest: {
              ip: spoofedLeft,
              headers: { 'x-forwarded-for': `${spoofedLeft}, 203.0.113.70` },
            },
          }
        )
      ).rejects.toMatchObject({ code: 'permission-denied' });
    }

    // Even with a fresh spoofed leftmost IP, the real rightmost proxy hop is locked out.
    await expect(
      handler(
        { pin: '735192' },
        {
          rawRequest: {
            ip: '192.0.2.250',
            headers: { 'x-forwarded-for': '192.0.2.250, 203.0.113.70' },
          },
        }
      )
    ).rejects.toMatchObject({
      code: 'permission-denied',
      message: expect.stringMatching(/Demasiados intentos fallidos/),
    });
  });

  it('locks only the offending caller source with a 24h TTL after 5 consecutive wrong attempts without locking other hospital callers', async () => {
    const { admin, accessConfig, pinLockouts } = buildAdminHarness();
    await seedPin(accessConfig, '735192');
    const handler = createValidatePinHandler({ firestore: admin.firestore() });
    const attackerContext = { rawRequest: { ip: '203.0.113.10' } };
    const wardContext = { rawRequest: { ip: '198.51.100.25' } };

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(handler({ pin: '000000' }, attackerContext)).rejects.toMatchObject({
        code: 'permission-denied',
      });
    }

    await expect(handler({ pin: '735192' }, attackerContext)).rejects.toMatchObject({
      code: 'permission-denied',
    });
    // Another hospital IP is NOT locked out (no global DoS).
    await expect(handler({ pin: '735192' }, wardContext)).resolves.toEqual({ valid: true });
    expect(accessConfig.data?.globalLockedUntil).toBeFalsy();
    const attackerBucket = Array.from(pinLockouts.values())[0];
    expect(attackerBucket?.data?.lockedUntil).toBe('2026-05-04T12:15:00.000Z');
    expect(attackerBucket?.data?.expireAt).toBeInstanceOf(Date);
    expect((attackerBucket?.data?.expireAt as Date).toISOString()).toBe('2026-05-05T12:00:00.000Z');
  });

  it('trips the global circuit-breaker across rotating IPs and records a PII-free security alert', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { admin, accessConfig, telemetryEntries } = buildAdminHarness();
      await seedPin(accessConfig, '735192');
      const handler = createValidatePinHandler({ firestore: admin.firestore() });

      // Simulate distributed brute-force rotating IPs (5 attempts each across distinct IPs).
      for (let attempt = 0; attempt < MAX_GLOBAL_PIN_FAILED_ATTEMPTS; attempt += 1) {
        const ip = `203.0.113.${Math.floor(attempt / 4) + 1}`;
        await expect(handler({ pin: '000000' }, { rawRequest: { ip } })).rejects.toMatchObject({
          code: 'permission-denied',
        });
      }

      expect(accessConfig.data?.globalLockedUntil).toBe('2026-05-04T12:15:00.000Z');

      // Even a brand-new IP is blocked while the global circuit-breaker is active.
      await expect(
        handler({ pin: '735192' }, { rawRequest: { ip: '198.51.100.200' } })
      ).rejects.toMatchObject({
        code: 'permission-denied',
        message: expect.stringMatching(/Acceso QR pausado temporalmente/),
      });

      const alerts = Object.values(telemetryEntries);
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatchObject({
        severity: 'ALERT',
        event: 'PRESCRIPTION_PIN_GLOBAL_CIRCUIT_BREAKER_TRIPPED',
        attempts: MAX_GLOBAL_PIN_FAILED_ATTEMPTS,
      });
      const serializedAlert = JSON.stringify(alerts[0]);
      expect(serializedAlert).not.toContain('735192');
      expect(serializedAlert).not.toContain('000000');
      expect(serializedAlert).not.toContain('203.0.113.');
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('PRESCRIPTION_PIN_GLOBAL_CIRCUIT_BREAKER_TRIPPED')
      );

      // Once the 15-minute window expires, valid calls work again.
      vi.setSystemTime(new Date('2026-05-04T12:16:00.000Z'));
      await expect(
        handler({ pin: '735192' }, { rawRequest: { ip: '198.51.100.200' } })
      ).resolves.toEqual({ valid: true });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('clears the per-source failure counter when the PIN finally matches', async () => {
    const { admin, accessConfig, pinLockouts } = buildAdminHarness();
    await seedPin(accessConfig, '735192');
    const handler = createValidatePinHandler({ firestore: admin.firestore() });
    const callerContext = { rawRequest: { ip: '198.51.100.40' } };

    await expect(handler({ pin: '000000' }, callerContext)).rejects.toMatchObject({
      code: 'permission-denied',
    });
    await expect(handler({ pin: '000001' }, callerContext)).rejects.toMatchObject({
      code: 'permission-denied',
    });
    const bucket = Array.from(pinLockouts.values())[0];
    expect(bucket?.data?.failedAttempts).toBe(2);

    await handler({ pin: '735192' }, callerContext);
    expect(bucket?.data?.failedAttempts).toBe(0);
    expect(bucket?.data?.lockedUntil).toBeNull();
    expect(bucket?.data?.expireAt).toBeInstanceOf(Date);
  });

  it('allows retries again once the lockout window has elapsed', async () => {
    const { admin, accessConfig } = buildAdminHarness();
    await seedPin(accessConfig, '735192');
    const handler = createValidatePinHandler({ firestore: admin.firestore() });
    const callerContext = { rawRequest: { ip: '198.51.100.55' } };

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(handler({ pin: '000000' }, callerContext)).rejects.toMatchObject({
        code: 'permission-denied',
      });
    }
    vi.setSystemTime(new Date('2026-05-04T12:16:00.000Z'));
    await expect(handler({ pin: '735192' }, callerContext)).resolves.toEqual({ valid: true });
  });
});

describe('listPrescriptionUploadPatientOptions', () => {
  const dailyRecord = {
    date: '2026-05-05',
    beds: {
      H5C1: {
        patientName: 'Paciente Uno',
        rut: '11.111.111-1',
        isBlocked: false,
      },
      H5C2: {
        patientName: 'Paciente Dos',
        rut: '22.222.222-2',
        isBlocked: false,
      },
      H5C3: {
        patientName: 'Bloqueado',
        rut: '33.333.333-3',
        isBlocked: true,
      },
      H5C4: {
        patientName: '',
        rut: '',
        isBlocked: false,
      },
    },
  };

  it('resolves the selected identity from the exact census date instead of trusting the client', async () => {
    const { admin } = buildAdminHarness({
      dailyRecords: { '2026-05-02': dailyRecord },
    });

    await expect(
      resolveUploadPatientOptionForExactDate(
        admin.firestore(),
        '2026-05-03',
        '2026-05-02',
        'H5C2',
        '22.222.222-2'
      )
    ).resolves.toEqual({
      sourceDate: '2026-05-02',
      patient: {
        key: 'H5C2',
        bedId: 'H5C2',
        patientName: 'Paciente Dos',
        patientRut: '22.222.222-2',
        patientStatus: 'active',
      },
    });
  });

  it('rejects a patient option key that is not present in that census date', async () => {
    const { admin } = buildAdminHarness({
      dailyRecords: { '2026-05-04': dailyRecord },
    });

    await expect(
      resolveUploadPatientOptionForExactDate(
        admin.firestore(),
        '2026-05-04',
        '2026-05-04',
        'H9C9',
        '99.999.999-9'
      )
    ).rejects.toMatchObject({ code: 'failed-precondition' });
  });

  it('rejects a fallback date once the requested census becomes canonical', async () => {
    const { admin } = buildAdminHarness({
      dailyRecords: {
        '2026-05-03': dailyRecord,
        '2026-05-04': dailyRecord,
      },
    });

    await expect(
      resolveUploadPatientOptionForExactDate(
        admin.firestore(),
        '2026-05-04',
        '2026-05-03',
        'H5C2',
        '22.222.222-2'
      )
    ).rejects.toMatchObject({ code: 'failed-precondition' });
  });

  it('rejects the selection when the same bed now belongs to a different RUN', async () => {
    const { admin } = buildAdminHarness({
      dailyRecords: { '2026-05-04': dailyRecord },
    });

    await expect(
      resolveUploadPatientOptionForExactDate(
        admin.firestore(),
        '2026-05-04',
        '2026-05-04',
        'H5C2',
        '11.111.111-1'
      )
    ).rejects.toMatchObject({ code: 'failed-precondition' });
  });

  it('rejects historical census dates even when the patient key existed', async () => {
    const { admin } = buildAdminHarness({
      dailyRecords: { '2026-04-01': dailyRecord },
    });

    await expect(
      resolveUploadPatientOptionForExactDate(
        admin.firestore(),
        '2026-04-01',
        '2026-04-01',
        'H5C2',
        '22.222.222-2'
      )
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('returns active bed-patient options with minimized initials, no raw RUT, and opaque identity tokens for a valid QR PIN', async () => {
    const { admin, accessConfig } = buildAdminHarness({
      dailyRecords: { '2026-05-04': dailyRecord },
    });
    await seedPin(accessConfig, '735192');

    const handler = createListUploadPatientOptionsHandler({
      firestore: admin.firestore(),
      storage: admin.storage(),
      resolveRoleForEmail: vi.fn(),
    });

    await expect(handler({ pin: '735192', date: '2026-05-04' }, undefined)).resolves.toEqual({
      date: '2026-05-04',
      sourceDate: '2026-05-04',
      isFallbackFromPreviousDay: false,
      patientOptions: [
        {
          key: 'H5C1',
          bedId: 'H5C1',
          patientName: 'P. U.',
          patientRut: '',
          patientIdentityToken: expect.stringMatching(/^[a-f0-9]{24}$/),
          patientStatus: 'active',
        },
        {
          key: 'H5C2',
          bedId: 'H5C2',
          patientName: 'P. D.',
          patientRut: '',
          patientIdentityToken: expect.stringMatching(/^[a-f0-9]{24}$/),
          patientStatus: 'active',
        },
      ],
    });
  });

  it('rejects historical and future census dates via QR PIN to prevent census PHI scraping', async () => {
    const { admin, accessConfig } = buildAdminHarness({
      dailyRecords: {
        '2026-04-01': dailyRecord,
        '2026-05-02': dailyRecord,
        '2026-05-05': dailyRecord,
      },
    });
    await seedPin(accessConfig, '735192');

    const handler = createListUploadPatientOptionsHandler({
      firestore: admin.firestore(),
      storage: admin.storage(),
      resolveRoleForEmail: vi.fn(),
    });

    await expect(handler({ pin: '735192', date: '2026-04-01' }, undefined)).rejects.toMatchObject({
      code: 'permission-denied',
    });
    await expect(handler({ pin: '735192', date: '2026-05-02' }, undefined)).rejects.toMatchObject({
      code: 'permission-denied',
    });
    await expect(handler({ pin: '735192', date: '2026-05-05' }, undefined)).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });

  it('falls back to previous-day patients when the requested census has no active patients', async () => {
    const { admin, accessConfig } = buildAdminHarness({
      dailyRecords: {
        '2026-05-03': dailyRecord,
        '2026-05-04': { date: '2026-05-04', beds: {} },
      },
    });
    await seedPin(accessConfig, '735192');

    const handler = createListUploadPatientOptionsHandler({
      firestore: admin.firestore(),
      storage: admin.storage(),
      resolveRoleForEmail: vi.fn(),
    });

    await expect(handler({ pin: '735192', date: '2026-05-04' }, undefined)).resolves.toEqual({
      date: '2026-05-04',
      sourceDate: '2026-05-03',
      isFallbackFromPreviousDay: true,
      patientOptions: [
        {
          key: 'H5C1',
          bedId: 'H5C1',
          patientName: 'P. U.',
          patientRut: '',
          patientIdentityToken: expect.stringMatching(/^[a-f0-9]{24}$/),
          patientStatus: 'active',
        },
        {
          key: 'H5C2',
          bedId: 'H5C2',
          patientName: 'P. D.',
          patientRut: '',
          patientIdentityToken: expect.stringMatching(/^[a-f0-9]{24}$/),
          patientStatus: 'active',
        },
      ],
    });
  });

  it('keeps same-day discharged and transferred patients in the upload selector', async () => {
    const { admin, accessConfig } = buildAdminHarness({
      dailyRecords: {
        '2026-05-04': {
          ...dailyRecord,
          discharges: [
            {
              id: 'discharge-1',
              bedId: 'H5C5',
              bedName: 'H5C5',
              patientName: 'Paciente Alta',
              rut: '44.444.444-4',
              isBlocked: false,
            },
          ],
          transfers: [
            {
              id: 'transfer-1',
              bedId: 'H5C6',
              bedName: 'H5C6',
              patientName: 'Paciente Traslado',
              rut: '55.555.555-5',
              isBlocked: false,
            },
          ],
        },
      },
    });
    await seedPin(accessConfig, '735192');

    const handler = createListUploadPatientOptionsHandler({
      firestore: admin.firestore(),
      storage: admin.storage(),
      resolveRoleForEmail: vi.fn(),
    });

    await expect(handler({ pin: '735192', date: '2026-05-04' }, undefined)).resolves.toMatchObject({
      date: '2026-05-04',
      sourceDate: '2026-05-04',
      isFallbackFromPreviousDay: false,
      patientOptions: expect.arrayContaining([
        expect.objectContaining({
          key: 'discharge:discharge-1',
          bedId: 'H5C5',
          patientName: 'P. A.',
          patientRut: '',
          patientStatus: 'discharge',
        }),
        expect.objectContaining({
          key: 'transfer:transfer-1',
          bedId: 'H5C6',
          patientName: 'P. T.',
          patientRut: '',
          patientStatus: 'transfer',
        }),
      ]),
    });
  });

  it('allows authenticated nursing callers without a PIN and omits ephemeral tokens when no pinSalt is configured', async () => {
    const { admin } = buildAdminHarness({
      dailyRecords: { '2026-05-04': dailyRecord },
    });
    const resolveRoleForEmail = vi.fn().mockResolvedValue('nurse_hospital');
    const handler = createListUploadPatientOptionsHandler({
      firestore: admin.firestore(),
      resolveRoleForEmail,
    });

    const result = await handler(
      { date: '2026-05-04' },
      { auth: { uid: 'n-1', token: { email: 'enf@h.cl' } } }
    );

    expect(result.patientOptions).toHaveLength(2);
    expect(result.patientOptions[0]).toMatchObject({
      key: 'H5C1',
      bedId: 'H5C1',
      patientName: 'Paciente Uno',
      patientRut: '11.111.111-1',
    });
    expect(result.patientOptions[0]).not.toHaveProperty('patientIdentityToken');
    expect(resolveRoleForEmail).toHaveBeenCalledWith('enf@h.cl', {
      auth: { uid: 'n-1', token: { email: 'enf@h.cl' } },
    });
  });

  it('rejects unauthenticated calls without a PIN', async () => {
    const { admin } = buildAdminHarness();
    const handler = createListUploadPatientOptionsHandler({
      firestore: admin.firestore(),
      storage: admin.storage(),
      resolveRoleForEmail: vi.fn(),
    });

    await expect(handler({ date: '2026-05-04' }, undefined)).rejects.toMatchObject({
      code: 'invalid-argument',
    });
  });
});

describe('listPrescriptionUploadReadonlyRecords', () => {
  it('returns minimized confirmation records without RUT, notes, uploader email or image URLs for QR PIN callers', async () => {
    const { admin, accessConfig, recordedPrescriptionQueries } = buildAdminHarness({
      prescriptionRecords: {
        'rx-today': buildPrescriptionRecord('rx-today', '2026-05-04T10:00:00.000Z'),
        'rx-yesterday': buildPrescriptionRecord('rx-yesterday', '2026-05-03T10:00:00.000Z'),
      },
    });
    await seedPin(accessConfig, '735192');

    const handler = createListUploadReadonlyRecordsHandler({
      firestore: admin.firestore(),
      storage: admin.storage(),
      resolveRoleForEmail: vi.fn(),
    });

    const result = await handler({ pin: '735192', date: '2026-05-04' }, undefined);

    expect(result.date).toBe('2026-05-04');
    expect(result.records.map((record: { id: string }) => record.id)).toEqual(['rx-today']);
    expect(recordedPrescriptionQueries).toEqual([
      { field: 'createdAt', op: '>=', value: '2026-05-04T06:00:00.000Z' },
      { field: 'createdAt', op: '<', value: '2026-05-05T06:00:00.000Z' },
    ]);
    const sanitized = result.records[0];
    expect(sanitized).toMatchObject({
      id: 'rx-today',
      bedId: 'H5C1',
      patientName: 'P. R.',
      uploader: { source: 'authenticated', displayName: 'Farmacia' },
      image: { byteSize: 120000, width: 1200, height: 900, contentType: 'image/jpeg' },
    });
    expect(sanitized).not.toHaveProperty('prescriptionType');
    expect(sanitized).not.toHaveProperty('patientRut');
    expect(sanitized).not.toHaveProperty('notes');
    expect(sanitized.uploader).not.toHaveProperty('email');
    expect(sanitized.uploader).not.toHaveProperty('uid');
    expect(sanitized.image).not.toHaveProperty('storagePath');
    expect(sanitized.image).not.toHaveProperty('thumbnailStoragePath');
    expect(sanitized.image).not.toHaveProperty('fullDownloadUrl');
    expect(sanitized.image).not.toHaveProperty('thumbnailDownloadUrl');
  });

  it('limits QR readonly access to today and yesterday', async () => {
    const { admin, accessConfig } = buildAdminHarness();
    await seedPin(accessConfig, '735192');
    const handler = createListUploadReadonlyRecordsHandler({
      firestore: admin.firestore(),
      storage: admin.storage(),
      resolveRoleForEmail: vi.fn(),
    });

    await expect(handler({ pin: '735192', date: '2026-05-02' }, undefined)).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });

  it('returns full records with signed download URLs for authenticated nursing callers without a PIN', async () => {
    const { admin } = buildAdminHarness({
      prescriptionRecords: {
        'rx-today': buildPrescriptionRecord('rx-today', '2026-05-04T10:00:00.000Z'),
      },
    });
    const resolveRoleForEmail = vi.fn().mockResolvedValue('nurse_hospital');
    const handler = createListUploadReadonlyRecordsHandler({
      firestore: admin.firestore(),
      storage: admin.storage(),
      resolveRoleForEmail,
    });

    const result = await handler(
      { date: '2026-05-04' },
      { auth: { uid: 'n-1', token: { email: 'enf@h.cl' } } }
    );

    expect(result.records).toHaveLength(1);
    expect(result.records[0].patientRut).toBe('11.111.111-1');
    expect(result.records[0].image.fullDownloadUrl).toMatch(
      /^https:\/\/storage\.googleapis\.com\/hhr-test\.appspot\.com\/prescriptions\/hhr\/rx-today\/full\.jpg\?X-Goog-Expires=/
    );
    expect(result.records[0].image.fullDownloadUrl).not.toContain('token=');
    expect(result.records[0].image.thumbnailDownloadUrl).toContain('X-Goog-Expires=');
    expect(resolveRoleForEmail).toHaveBeenCalledWith('enf@h.cl', {
      auth: { uid: 'n-1', token: { email: 'enf@h.cl' } },
    });
  });
});
