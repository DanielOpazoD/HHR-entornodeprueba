import { describe, expect, it } from 'vitest';

import {
  buildAdminHarness,
  seedPin,
  validatePinAgainstConfig,
} from './prescriptionAccessFunctions.testSupport';

describe('QR PIN validation under concurrent attempts', () => {
  it('counts concurrent failed attempts below the lockout threshold in the per-source bucket', async () => {
    const { admin, accessConfig, pinLockouts } = buildAdminHarness();
    await seedPin(accessConfig, '735192');
    const firestore = admin.firestore();
    const callerContext = { rawRequest: { ip: '198.51.100.77' } };

    const results = await Promise.allSettled(
      ['000000', '000001', '000002', '000003'].map(pin =>
        validatePinAgainstConfig(firestore, pin, callerContext)
      )
    );

    expect(results.map(result => result.status)).toEqual(Array(4).fill('rejected'));
    const bucket = Array.from(pinLockouts.values())[0];
    expect(bucket?.data?.failedAttempts).toBe(4);
    expect(bucket?.data?.lockedUntil).toBeUndefined();
    expect(accessConfig.data?.globalFailedAttempts).toBe(4);
    await expect(validatePinAgainstConfig(firestore, '735192', callerContext)).resolves.toEqual({
      pinSalt: accessConfig.data?.pinSalt,
    });
    expect(bucket?.data?.failedAttempts).toBe(0);
  });

  it('locks only the caller source when concurrent failed attempts reach the threshold', async () => {
    const { admin, accessConfig, pinLockouts } = buildAdminHarness();
    await seedPin(accessConfig, '735192');
    const firestore = admin.firestore();
    const callerContext = { rawRequest: { ip: '203.0.113.88' } };

    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, index) =>
        validatePinAgainstConfig(firestore, `00000${index}`, callerContext)
      )
    );

    expect(results.map(result => result.status)).toEqual(Array(8).fill('rejected'));
    const bucket = Array.from(pinLockouts.values())[0];
    expect(bucket?.data?.lockedUntil).toBe('2026-05-04T12:15:00.000Z');
    expect(bucket?.data?.failedAttempts).toBe(0);
    expect(accessConfig.data?.globalLockedUntil).toBeNull();
    await expect(
      validatePinAgainstConfig(firestore, '735192', callerContext)
    ).rejects.toMatchObject({
      code: 'permission-denied',
      message: 'Demasiados intentos fallidos. Reintenta en 15 minuto(s).',
    });
  });
});
