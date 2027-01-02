// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Functions } from 'firebase/functions';
import { defaultFunctionsRuntime } from '@/services/firebase-runtime/functionsRuntime';

const mocks = vi.hoisted(() => ({
  defaultFunctions: { region: 'us-central1' } as unknown as Functions,
  regionalFunctions: { region: 'southamerica-west1' } as unknown as Functions,
  getFunctions: vi.fn(),
  getRegionalFunctions: vi.fn(),
  httpsCallable: vi.fn(),
  invoke: vi.fn(),
}));
vi.mock('firebase/functions', () => ({ httpsCallable: mocks.httpsCallable }));
vi.mock('@/services/auth/authRoleLookup', () => ({ clearRecentAuthRoleLookups: vi.fn() }));

import { callAccount, accountErrorMessage } from '@/services/auth/nursingAccountService';
import { loadFunctionsModule } from '@/services/firebase-runtime/functionsModuleLoader';

describe('Wave 4 nursing account direct Santiago Gen 2 routing', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getFunctions.mockResolvedValue(mocks.defaultFunctions);
    mocks.getRegionalFunctions.mockResolvedValue(mocks.regionalFunctions);
    vi.spyOn(defaultFunctionsRuntime, 'getFunctions').mockImplementation(mocks.getFunctions);
    vi.spyOn(defaultFunctionsRuntime, 'getRegionalFunctions').mockImplementation(
      mocks.getRegionalFunctions
    );
    mocks.httpsCallable.mockReturnValue(mocks.invoke);
    mocks.invoke.mockResolvedValue({ data: { ok: true } });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    'signInWithRut',
    'createNursingAccount',
    'listNursingAccounts',
    'manageNursingAccount',
    'enableIndividualAccounts',
    'activateNursingAccount',
    'requestNursingPasswordRecovery',
    'resetNursingPassword',
    'changeNursingPassword',
  ])('routes %s directly to its *Santiago endpoint in southamerica-west1', async name => {
    const data = { rut: '111111111' };
    await expect(callAccount(name, data)).resolves.toEqual({ ok: true });
    expect(mocks.getRegionalFunctions).toHaveBeenCalledExactlyOnceWith('southamerica-west1');
    expect(mocks.getFunctions).not.toHaveBeenCalled();
    expect(mocks.httpsCallable).toHaveBeenCalledExactlyOnceWith(
      mocks.regionalFunctions,
      `${name}Santiago`,
      { timeout: 60000 }
    );
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith(data);
  });

  it('does not double-suffix callers that already pass a *Santiago name', async () => {
    await expect(callAccount('signInWithRutSantiago')).resolves.toEqual({ ok: true });
    expect(mocks.httpsCallable).toHaveBeenCalledExactlyOnceWith(
      mocks.regionalFunctions,
      'signInWithRutSantiago',
      { timeout: 60000 }
    );
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith({});
  });

  const credentials = { rut: '111111111', password: 'synthetic-password' };
  const functionsError = (code: string) => Object.assign(new Error(code), { code });

  it.each([
    functionsError('functions/internal'),
    functionsError('functions/unavailable'),
    functionsError('functions/deadline-exceeded'),
    functionsError('functions/permission-denied'),
    functionsError('functions/resource-exhausted'),
    functionsError('functions/invalid-argument'),
    new Error('synthetic-uncoded'),
  ])('propagates Santiago errors without retrying retired Gen 1 endpoints: %s', async error => {
    mocks.invoke.mockRejectedValueOnce(error);
    await expect(callAccount('signInWithRut', credentials)).rejects.toBe(error);
    expect(mocks.invoke).toHaveBeenCalledOnce();
    expect(mocks.httpsCallable).toHaveBeenCalledOnce();
    expect(mocks.getRegionalFunctions).toHaveBeenCalledExactlyOnceWith('southamerica-west1');
    expect(mocks.getFunctions).not.toHaveBeenCalled();
  });
});

describe('nursing account error messages', () => {
  afterEach(() => vi.restoreAllMocks());
  it('explains offline RUT login and nursing account failures before mapping callable codes', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    for (const error of [{ code: 'functions/unavailable' }, new Error('synthetic failure')]) {
      expect(accountErrorMessage(error)).toMatch(/sin conexión/i);
      expect(accountErrorMessage(error)).not.toMatch(/recuperación por correo|administrador/i);
    }
  });
  it('distinguishes temporary service unavailability during sign-in from bad credentials', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    for (const code of [
      'functions/internal',
      'functions/unavailable',
      'functions/deadline-exceeded',
    ]) {
      expect(accountErrorMessage({ code }, 'sign-in')).toMatch(/no está disponible/i);
    }
    expect(accountErrorMessage({ code: 'functions/permission-denied' }, 'sign-in')).toMatch(
      /Revisa tu RUT y tu contraseña/i
    );
  });
  it('preserves the recovery service message when online', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    expect(accountErrorMessage({ code: 'functions/unavailable' })).toContain(
      'recuperación por correo'
    );
  });
  it('uses an admin-appropriate list message instead of OTP copy when admin-list fails', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const message = accountErrorMessage({ code: 'functions/internal' }, 'admin-list');
    expect(message).toMatch(/cargar la lista de usuarios/i);
    expect(message).not.toMatch(/código/i);
  });
});

it('directs RUT login to reload during sticky module recovery and clears that message on success', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  try {
    await loadFunctionsModule(() =>
      Promise.reject(new TypeError("'text/html' is not a valid JavaScript MIME type."))
    ).catch(() => {});
    expect(accountErrorMessage({ code: 'functions/unavailable' })).toMatch(
      /Recarga la aplicación.*acceso/
    );
    expect(accountErrorMessage({ code: 'functions/unavailable' })).not.toMatch(
      /correo|administrador/
    );
    await loadFunctionsModule();
    expect(accountErrorMessage({ code: 'functions/unavailable' })).toMatch(
      /recuperación por correo/
    );
  } finally {
    await loadFunctionsModule();
    vi.restoreAllMocks();
  }
});
