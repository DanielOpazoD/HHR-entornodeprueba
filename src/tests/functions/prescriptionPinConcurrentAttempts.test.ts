import { describe, expect, it } from 'vitest';

import {
  buildAdminHarness,
  createValidatePinHandler,
  seedPin,
} from './prescriptionAccessFunctions.testSupport';

describe('validatePrescriptionAccessPin under concurrent attempts', () => {
  it('counts concurrent failed attempts below the lockout threshold in the per-source bucket', async () => {
    const { admin, accessConfig, pinLockouts } = buildAdminHarness();
    await seedPin(accessConfig, '7351');
    const handler = createValidatePinHandler({ firestore: admin.firestore() });
    const callerContext = { rawRequest: { ip: '198.51.100.77' } };

    const results = await Promise.allSettled(
      ['0000', '0001', '0002', '0003'].map(pin => handler({ pin }, callerContext))
    );

    expect(results.map(result => result.status)).toEqual(Array(4).fill('rejected'));
    const bucket = Array.from(pinLockouts.values())[0];
    expect(bucket?.data?.failedAttempts).toBe(4);
    expect(bucket?.data?.lockedUntil).toBeUndefined();
    expect(accessConfig.data?.failedAttempts).toBeUndefined();
    await expect(handler({ pin: '7351' }, callerContext)).resolves.toEqual({ valid: true });
    expect(bucket?.data?.failedAttempts).toBe(0);
  });

  it('locks only the caller source when concurrent failed attempts reach the threshold', async () => {
    const { admin, accessConfig, pinLockouts } = buildAdminHarness();
    await seedPin(accessConfig, '7351');
    const handler = createValidatePinHandler({ firestore: admin.firestore() });
    const callerContext = { rawRequest: { ip: '203.0.113.88' } };

    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, index) => handler({ pin: `000${index}` }, callerContext))
    );

    expect(results.map(result => result.status)).toEqual(Array(8).fill('rejected'));
    const bucket = Array.from(pinLockouts.values())[0];
    expect(bucket?.data?.lockedUntil).toBe('2026-05-04T12:15:00.000Z');
    expect(bucket?.data?.failedAttempts).toBe(0);
    expect(accessConfig.data?.lockedUntil).toBeUndefined();
    await expect(handler({ pin: '7351' }, callerContext)).rejects.toMatchObject({
      code: 'permission-denied',
      message: 'Demasiados intentos fallidos. Reintenta en 15 minuto(s).',
    });
  });
});
