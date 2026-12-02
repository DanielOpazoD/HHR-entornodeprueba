import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getFunctionsMock = vi.fn();
const httpsCallableMock = vi.fn();

vi.mock('@/services/firebase-runtime/functionsRuntime', () => ({
  defaultFunctionsRuntime: {
    getFunctions: (...args: unknown[]) => getFunctionsMock(...args),
  },
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: (...args: unknown[]) => httpsCallableMock(...args),
}));

import {
  AUTH_ROLE_LOOKUP_UNAVAILABLE_CODE,
  AUTH_ROLE_LOOKUP_TIMEOUT_MS,
  createAuthRoleLookupService,
  getDynamicRoleForEmail,
  resolveCallableRole,
} from '@/services/auth/authRoleLookup';

describe('authRoleLookup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getFunctionsMock.mockResolvedValue({});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves the current user role through the callable backed by config/roles', async () => {
    const checkUserRoleCall = vi.fn().mockResolvedValue({
      data: { role: 'doctor_specialist' },
    });
    httpsCallableMock.mockReturnValue(checkUserRoleCall);

    await expect(getDynamicRoleForEmail('specialist@hospital.cl')).resolves.toBe(
      'doctor_specialist'
    );
    expect(httpsCallableMock).toHaveBeenCalledWith({}, 'checkUserRole', {
      timeout: AUTH_ROLE_LOOKUP_TIMEOUT_MS,
    });
    expect(checkUserRoleCall).toHaveBeenCalledWith({});
  });

  it('returns null when callable resolves an unauthorized role marker', async () => {
    const checkUserRoleCall = vi.fn().mockResolvedValue({
      data: { role: 'unauthorized' },
    });
    httpsCallableMock.mockReturnValue(checkUserRoleCall);

    await expect(getDynamicRoleForEmail('removed@hospital.cl')).resolves.toBeNull();
  });

  it('normalizes malformed callable payloads to null without leaking ambiguity', () => {
    expect(resolveCallableRole(undefined)).toBeNull();
    expect(resolveCallableRole({ role: null })).toBeNull();
    expect(resolveCallableRole({ role: 'viewer' })).toBe('viewer');
  });

  it('throws an explicit unavailable error when the callable cannot be reached', async () => {
    const checkUserRoleCall = vi.fn().mockRejectedValue(new Error('network down'));
    httpsCallableMock.mockReturnValue(checkUserRoleCall);

    const service = createAuthRoleLookupService(undefined, []);

    await expect(
      service.getDynamicRoleForEmail('network-failure@hospital.cl')
    ).rejects.toMatchObject({ code: AUTH_ROLE_LOOKUP_UNAVAILABLE_CODE });
  });

  it('maps a server failure reading the roles to the retryable role-validation path', async () => {
    httpsCallableMock.mockReturnValue(
      vi.fn().mockRejectedValue({
        code: 'functions/internal',
        message: 'Error retrieving account permissions.',
      })
    );
    const service = createAuthRoleLookupService(undefined, []);

    await expect(
      service.getDynamicRoleForEmail('server-failure@hospital.cl')
    ).rejects.toMatchObject({ code: AUTH_ROLE_LOOKUP_UNAVAILABLE_CODE });
  });

  it('maps a callable deadline to the existing retryable role-validation path', async () => {
    const checkUserRoleCall = vi.fn().mockRejectedValue({
      code: 'functions/deadline-exceeded',
      message: 'deadline-exceeded',
    });
    httpsCallableMock.mockReturnValue(checkUserRoleCall);
    const service = createAuthRoleLookupService(undefined, []);

    await expect(service.getDynamicRoleForEmail('slow-network@hospital.cl')).rejects.toMatchObject({
      code: AUTH_ROLE_LOOKUP_UNAVAILABLE_CODE,
    });
  });

  it.each([
    'functions/permission-denied',
    'functions/unauthenticated',
    'auth/user-disabled',
    'auth/user-token-expired',
    'auth/invalid-user-token',
  ])('treats %s as denied rather than allowing cached-role fallback', async code => {
    httpsCallableMock.mockReturnValue(vi.fn().mockRejectedValue({ code }));
    const service = createAuthRoleLookupService();
    await expect(service.getDynamicRoleForEmail('denied@hospital.test')).resolves.toBeNull();
  });

  describe('when the role service does not answer', () => {
    const answerAfterFailures = (failures: number) => {
      const call = vi.fn();
      for (let i = 0; i < failures; i += 1) call.mockRejectedValueOnce(new Error('network down'));
      call.mockResolvedValue({ data: { role: 'viewer' } });
      httpsCallableMock.mockReturnValue(call);
      return call;
    };

    it('retries in silence and resolves when it answers', async () => {
      const call = answerAfterFailures(2);
      const service = createAuthRoleLookupService(undefined, [1, 1]);

      await expect(service.getDynamicRoleForEmail('retry@hospital.cl')).resolves.toBe('viewer');
      expect(call).toHaveBeenCalledTimes(3);
    });

    it('reports it as unavailable when the attempts run out', async () => {
      const call = answerAfterFailures(3);
      const service = createAuthRoleLookupService(undefined, [1, 1]);

      await expect(service.getDynamicRoleForEmail('retry@hospital.cl')).rejects.toMatchObject({
        code: AUTH_ROLE_LOOKUP_UNAVAILABLE_CODE,
      });
      expect(call).toHaveBeenCalledTimes(3);
    });

    it('never retries a denial', async () => {
      const call = vi.fn().mockRejectedValue({ code: 'functions/permission-denied' });
      httpsCallableMock.mockReturnValue(call);
      const service = createAuthRoleLookupService(undefined, [1, 1]);

      await expect(service.getDynamicRoleForEmail('denied@hospital.cl')).resolves.toBeNull();
      expect(call).toHaveBeenCalledOnce();
    });

    it('does not retry while offline', async () => {
      const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      const call = answerAfterFailures(1);
      const service = createAuthRoleLookupService(undefined, [1, 1]);

      await expect(service.getDynamicRoleForEmail('offline@hospital.cl')).rejects.toMatchObject({
        code: AUTH_ROLE_LOOKUP_UNAVAILABLE_CODE,
      });
      expect(call).toHaveBeenCalledOnce();
      online.mockRestore();
    });

    it('stops retrying when the session is cleared', async () => {
      const call = vi.fn().mockRejectedValue(new Error('network down'));
      httpsCallableMock.mockReturnValue(call);
      const service = createAuthRoleLookupService(undefined, [1, 1]);

      const lookup = service.getDynamicRoleForEmail('moved@hospital.cl');
      service.clearRecentLookups();

      await expect(lookup).rejects.toMatchObject({ code: AUTH_ROLE_LOOKUP_UNAVAILABLE_CODE });
      expect(call).toHaveBeenCalledOnce();
    });
  });

  it('supports injected functions runtimes', async () => {
    const checkUserRoleCall = vi.fn().mockResolvedValue({
      data: { role: 'viewer' },
    });
    httpsCallableMock.mockReturnValue(checkUserRoleCall);
    const service = createAuthRoleLookupService({
      getFunctions: vi.fn().mockResolvedValue({ custom: true } as never),
    });

    await expect(service.getDynamicRoleForEmail('viewer@hospital.cl')).resolves.toBe('viewer');
  });

  it('reuses a freshly settled lookup across the observer and popup completion paths', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-25T04:00:00.000Z'));
    const checkUserRoleCall = vi.fn().mockResolvedValue({
      data: { role: 'doctor_specialist' },
    });
    httpsCallableMock.mockReturnValue(checkUserRoleCall);
    const service = createAuthRoleLookupService();

    await expect(service.getDynamicRoleForEmail('specialist@hospital.cl')).resolves.toBe(
      'doctor_specialist'
    );
    await expect(service.getDynamicRoleForEmail('SPECIALIST@hospital.cl')).resolves.toBe(
      'doctor_specialist'
    );

    expect(checkUserRoleCall).toHaveBeenCalledTimes(1);

    service.clearRecentLookups();
    await expect(service.getDynamicRoleForEmail('specialist@hospital.cl')).resolves.toBe(
      'doctor_specialist'
    );
    expect(checkUserRoleCall).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(10_001);
    await expect(service.getDynamicRoleForEmail('specialist@hospital.cl')).resolves.toBe(
      'doctor_specialist'
    );
    expect(checkUserRoleCall).toHaveBeenCalledTimes(3);
  });

  it('does not reuse or cache an in-flight lookup after the auth session is cleared', async () => {
    let resolveStaleLookup: ((value: { data: { role: string } }) => void) | undefined;
    const staleLookup = new Promise<{ data: { role: string } }>(resolve => {
      resolveStaleLookup = resolve;
    });
    const checkUserRoleCall = vi
      .fn()
      .mockReturnValueOnce(staleLookup)
      .mockResolvedValueOnce({ data: { role: 'viewer' } });
    httpsCallableMock.mockReturnValue(checkUserRoleCall);
    const service = createAuthRoleLookupService();

    const previousSessionLookup = service.getDynamicRoleForEmail('same-user@hospital.cl');
    await vi.waitFor(() => expect(checkUserRoleCall).toHaveBeenCalledTimes(1));
    service.clearRecentLookups();

    await expect(service.getDynamicRoleForEmail('same-user@hospital.cl')).resolves.toBe('viewer');
    resolveStaleLookup?.({ data: { role: 'doctor_specialist' } });
    await expect(previousSessionLookup).resolves.toBe('doctor_specialist');

    await expect(service.getDynamicRoleForEmail('same-user@hospital.cl')).resolves.toBe('viewer');
    expect(checkUserRoleCall).toHaveBeenCalledTimes(2);
  });

  describe('Santiago regional role lookup with US fallback', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('routes checkUserRole to checkUserRoleSantiago in southamerica-west1 on hhr-pruebas', async () => {
      vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'hhr-pruebas');
      const santiagoRuntime = { region: 'southamerica-west1' };
      const getRegionalFunctions = vi.fn().mockResolvedValue(santiagoRuntime);
      const getFunctions = vi.fn().mockResolvedValue({ region: 'us-central1' });
      const santiagoCall = vi.fn().mockResolvedValue({ data: { role: 'admin' } });
      httpsCallableMock.mockReturnValue(santiagoCall);

      const service = createAuthRoleLookupService({
        getFunctions,
        getRegionalFunctions,
      } as never);

      await expect(service.getDynamicRoleForEmail('chief@hospital.cl')).resolves.toBe('admin');
      expect(getRegionalFunctions).toHaveBeenCalledWith('southamerica-west1');
      expect(httpsCallableMock).toHaveBeenCalledWith(santiagoRuntime, 'checkUserRoleSantiago', {
        timeout: AUTH_ROLE_LOOKUP_TIMEOUT_MS,
      });
      expect(getFunctions).not.toHaveBeenCalled();
    });

    it('falls back immediately to us-central1 checkUserRole and cools down Santiago on regional error', async () => {
      vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'hhr-pruebas');
      const santiagoRuntime = { region: 'southamerica-west1' };
      const usRuntime = { region: 'us-central1' };
      const getRegionalFunctions = vi.fn().mockResolvedValue(santiagoRuntime);
      const getFunctions = vi.fn().mockResolvedValue(usRuntime);
      const santiagoCall = vi.fn().mockRejectedValue({ code: 'functions/unavailable' });
      const usCall = vi.fn().mockResolvedValue({ data: { role: 'nurse_hospital' } });
      httpsCallableMock.mockImplementation((_runtime: unknown, name: string) =>
        name === 'checkUserRoleSantiago' ? santiagoCall : usCall
      );

      const service = createAuthRoleLookupService(
        { getFunctions, getRegionalFunctions } as never,
        []
      );

      await expect(service.getDynamicRoleForEmail('nurse@hospital.cl')).resolves.toBe(
        'nurse_hospital'
      );
      expect(santiagoCall).toHaveBeenCalledTimes(1);
      expect(usCall).toHaveBeenCalledTimes(1);

      // Next lookup within cooldown goes straight to US without paying another regional error.
      service.clearRecentLookups();
      await expect(service.getDynamicRoleForEmail('nurse@hospital.cl')).resolves.toBe(
        'nurse_hospital'
      );
      expect(santiagoCall).toHaveBeenCalledTimes(1);
      expect(usCall).toHaveBeenCalledTimes(2);
    });

    it('never falls back to us-central1 on an authoritative denial from Santiago', async () => {
      vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'hhr-pruebas');
      const getRegionalFunctions = vi.fn().mockResolvedValue({ region: 'southamerica-west1' });
      const getFunctions = vi.fn().mockResolvedValue({ region: 'us-central1' });
      const santiagoCall = vi.fn().mockRejectedValue({ code: 'functions/permission-denied' });
      httpsCallableMock.mockReturnValue(santiagoCall);

      const service = createAuthRoleLookupService(
        { getFunctions, getRegionalFunctions } as never,
        []
      );

      await expect(service.getDynamicRoleForEmail('revoked@hospital.cl')).resolves.toBeNull();
      expect(getFunctions).not.toHaveBeenCalled();
    });
  });
});
