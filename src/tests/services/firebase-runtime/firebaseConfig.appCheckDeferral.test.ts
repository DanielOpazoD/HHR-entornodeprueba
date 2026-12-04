// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  loadFirebaseConfig: vi.fn(),
  initializeFirebaseCore: vi.fn(),
  initializeFirestoreService: vi.fn(),
  connectAuthEmulator: vi.fn(),
  connectFirestoreEmulator: vi.fn(),
  ensureFirebaseAppCheckReady: vi.fn(),
  validateFirebaseRuntimeConfig: vi.fn(),
  warnOnFirebaseAuthConfig: vi.fn(),
  validateClientEnv: vi.fn(),
}));

vi.unmock('@/services/firebase-runtime/firebaseConfig');

vi.mock('@/services/firebase-runtime/firebaseConfigLoader', () => ({
  loadFirebaseConfig: mocks.loadFirebaseConfig,
}));

vi.mock('@/services/firebase-runtime/firebaseServiceBootstrap', () => ({
  initializeFirebaseCore: mocks.initializeFirebaseCore,
  initializeFirestoreService: mocks.initializeFirestoreService,
  connectAuthEmulator: mocks.connectAuthEmulator,
  connectFirestoreEmulator: mocks.connectFirestoreEmulator,
}));

vi.mock('@/services/firebase-runtime/appCheckRuntime', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@/services/firebase-runtime/appCheckRuntime')>();
  return {
    ...actual,
    ensureFirebaseAppCheckReady: mocks.ensureFirebaseAppCheckReady,
  };
});

vi.mock('@/services/firebase-runtime/firebaseStartupDiagnostics', () => ({
  validateFirebaseRuntimeConfig: mocks.validateFirebaseRuntimeConfig,
  warnOnFirebaseAuthConfig: mocks.warnOnFirebaseAuthConfig,
}));

vi.mock('@/config/envValidator', () => ({
  validateClientEnv: mocks.validateClientEnv,
}));

const flushMicrotasks = async () => {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
};

describe('firebaseConfig – deferred App Check activation', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubEnv('VITE_FIREBASE_APP_CHECK_EAGER', '');

    const fakeApp = { name: '[DEFAULT]' };
    const fakeAuth = {
      currentUser: null,
      authStateReady: vi.fn().mockResolvedValue(undefined),
    };

    mocks.validateClientEnv.mockReturnValue({ success: true, env: {} });
    mocks.loadFirebaseConfig.mockResolvedValue({
      apiKey: 'fake-key',
      authDomain: 'hhr.firebaseapp.com',
      projectId: 'hhr-pruebas',
      storageBucket: 'hhr.appspot.com',
      messagingSenderId: '123',
      appId: '1:123:web:abc',
      appCheckSiteKey: '6Lc-ent-site-key',
      appCheckProvider: 'recaptcha-enterprise',
    });
    mocks.initializeFirebaseCore.mockResolvedValue({ app: fakeApp, auth: fakeAuth });
    mocks.connectAuthEmulator.mockResolvedValue(undefined);
    mocks.ensureFirebaseAppCheckReady.mockResolvedValue({ app: fakeApp });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('does not initialize App Check during core bootstrap by default, and activates when requested post-census', async () => {
    const firebaseConfig = await import('@/services/firebase-runtime/firebaseConfig');
    await firebaseConfig.firebaseReady;
    await flushMicrotasks();

    expect(mocks.ensureFirebaseAppCheckReady).not.toHaveBeenCalled();

    const instance = await firebaseConfig.activateFirebaseAppCheckIfConfigured();
    expect(instance).toEqual({ app: { name: '[DEFAULT]' } });
    expect(mocks.ensureFirebaseAppCheckReady).toHaveBeenCalledTimes(1);
    expect(mocks.ensureFirebaseAppCheckReady).toHaveBeenCalledWith(
      { name: '[DEFAULT]' },
      {
        siteKey: '6Lc-ent-site-key',
        provider: 'recaptcha-enterprise',
      }
    );
  });

  it('activates App Check eagerly during core bootstrap when VITE_FIREBASE_APP_CHECK_EAGER=true', async () => {
    vi.stubEnv('VITE_FIREBASE_APP_CHECK_EAGER', 'true');

    const firebaseConfig = await import('@/services/firebase-runtime/firebaseConfig');
    await firebaseConfig.firebaseReady;
    await flushMicrotasks();

    expect(mocks.ensureFirebaseAppCheckReady).toHaveBeenCalledTimes(1);
    expect(mocks.ensureFirebaseAppCheckReady).toHaveBeenCalledWith(
      { name: '[DEFAULT]' },
      {
        siteKey: '6Lc-ent-site-key',
        provider: 'recaptcha-enterprise',
      }
    );
  });
});
