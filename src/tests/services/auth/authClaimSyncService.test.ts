import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const httpsCallableMock = vi.fn();

vi.mock('firebase/functions', () => ({
  httpsCallable: (...args: unknown[]) => httpsCallableMock(...args),
}));

import {
  createAuthClaimSyncService,
  getAuthClaimSyncSnapshot,
  resetAuthClaimSyncSnapshot,
} from '@/services/auth/authClaimSyncService';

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

  it('propagates regional transport errors from Santiago without falling back to retired Gen 1', async () => {
    const getRegionalFunctions = vi.fn().mockResolvedValue({ region: 'southamerica-west1' });
    const getFunctions = vi.fn().mockResolvedValue({ region: 'us-central1' });
    const santiagoCall = vi.fn().mockRejectedValue({ code: 'functions/internal' });
    httpsCallableMock.mockReturnValue(santiagoCall);

    const service = createAuthClaimSyncService({
      getFunctions,
      getRegionalFunctions,
    } as never);

    await expect(service.syncCurrentUserRoleClaim()).rejects.toMatchObject({
      code: 'functions/internal',
    });
    expect(santiagoCall).toHaveBeenCalledTimes(1);
    expect(getFunctions).not.toHaveBeenCalled();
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

describe('authClaimSyncService runtime injection', () => {
  const callableMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    resetAuthClaimSyncSnapshot();
    callableMock.mockResolvedValue({
      data: {
        role: 'admin',
      },
    });
    httpsCallableMock.mockReturnValue(callableMock);
  });

  it('syncs role claims through an injected functions runtime', async () => {
    const service = createAuthClaimSyncService({
      getFunctions: vi.fn().mockResolvedValue({ custom: true } as never),
    });

    await expect(service.syncCurrentUserRoleClaim()).resolves.toEqual({
      role: 'admin',
    });
  });

  it('resets the shared claim sync snapshot helper', () => {
    expect(getAuthClaimSyncSnapshot().status).toBe('idle');
  });
});
