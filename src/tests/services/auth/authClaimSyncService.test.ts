// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const httpsCallableMock = vi.fn();

vi.mock('firebase/functions', () => ({
  httpsCallable: (...args: unknown[]) => httpsCallableMock(...args),
}));

import { createAuthClaimSyncService } from '@/services/auth/authClaimSyncService';

describe('authClaimSyncService Santiago routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('calls syncCurrentUserRoleClaimSantiago on hhr-pruebas when regional runtime is available', async () => {
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'hhr-pruebas');
    const santiagoRuntime = { region: 'southamerica-west1' };
    const getRegionalFunctions = vi.fn().mockResolvedValue(santiagoRuntime);
    const getFunctions = vi.fn().mockResolvedValue({ region: 'us-central1' });
    const santiagoCall = vi.fn().mockResolvedValue({ data: { role: 'doctor_urgency' } });
    httpsCallableMock.mockReturnValue(santiagoCall);

    const service = createAuthClaimSyncService({
      getFunctions,
      getRegionalFunctions,
    } as never);

    await expect(service.syncCurrentUserRoleClaim()).resolves.toEqual({ role: 'doctor_urgency' });
    expect(getRegionalFunctions).toHaveBeenCalledWith('southamerica-west1');
    expect(httpsCallableMock).toHaveBeenCalledWith(
      santiagoRuntime,
      'syncCurrentUserRoleClaimSantiago'
    );
    expect(getFunctions).not.toHaveBeenCalled();
  });

  it('falls back to us-central1 syncCurrentUserRoleClaim on regional transport failure', async () => {
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'hhr-pruebas');
    const getRegionalFunctions = vi.fn().mockResolvedValue({ region: 'southamerica-west1' });
    const getFunctions = vi.fn().mockResolvedValue({ region: 'us-central1' });
    const santiagoCall = vi.fn().mockRejectedValue({ code: 'functions/internal' });
    const usCall = vi.fn().mockResolvedValue({ data: { role: 'admin' } });
    httpsCallableMock.mockImplementation((_runtime: unknown, name: string) =>
      name === 'syncCurrentUserRoleClaimSantiago' ? santiagoCall : usCall
    );

    const service = createAuthClaimSyncService({
      getFunctions,
      getRegionalFunctions,
    } as never);

    await expect(service.syncCurrentUserRoleClaim()).resolves.toEqual({ role: 'admin' });
    expect(santiagoCall).toHaveBeenCalledTimes(1);
    expect(usCall).toHaveBeenCalledTimes(1);
  });

  it('propagates authoritative permission denials from Santiago without falling back', async () => {
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'hhr-pruebas');
    const getRegionalFunctions = vi.fn().mockResolvedValue({ region: 'southamerica-west1' });
    const getFunctions = vi.fn().mockResolvedValue({ region: 'us-central1' });
    httpsCallableMock.mockReturnValue(
      vi.fn().mockRejectedValue({ code: 'functions/unauthenticated' })
    );

    const service = createAuthClaimSyncService({
      getFunctions,
      getRegionalFunctions,
    } as never);

    await expect(service.syncCurrentUserRoleClaim()).rejects.toMatchObject({
      code: 'functions/unauthenticated',
    });
    expect(getFunctions).not.toHaveBeenCalled();
  });
});
