import type { User } from 'firebase/auth';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([undefined, 'false'])(
  'keeps normal sign-in and native transports with setup %s',
  async value => {
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_HHR_GATEWAY', value);
    vi.stubEnv('VITE_HHR_DEVICE_ACCESS', value);
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    const { deviceAccessEnabled, requireDeviceAccess } =
      await import('@/services/auth/deviceAccess');
    const { firebaseGateway } = await import('@/services/firebase-runtime/firebaseGateway');
    expect(deviceAccessEnabled).toBe(false);
    const getIdToken = vi.fn();
    await requireDeviceAccess({ getIdToken } as unknown as User);
    expect(getIdToken).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    for (const service of ['firestore', 'storage', 'functions'] as const) {
      expect(firebaseGateway('hhr-pruebas', service)).toBeUndefined();
    }
  }
);

it('does not request a key when managed admission reports OFF', async () => {
  vi.stubEnv('DEV', false);
  vi.stubEnv('VITE_HHR_GATEWAY', 'true');
  vi.stubEnv('VITE_HHR_DEVICE_ACCESS', 'false');
  const request = vi.fn(async () => Response.json({ device: false }));
  vi.stubGlobal('fetch', request);
  const { requireDeviceAccess } = await import('@/services/auth/deviceAccess');
  const user = { getIdToken: vi.fn() } as unknown as User;
  await Promise.all([requireDeviceAccess(user), requireDeviceAccess(user)]);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith(
    '/api/hhr-firebase/status',
    expect.objectContaining({ cache: 'no-store' })
  );
  expect(user.getIdToken).not.toHaveBeenCalled();
});
