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

describe('firebaseConfig – Firestore decoupling from authStateReady', () => {
  let resolveAuthStateReady!: () => void;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();

    const authStateReadyPromise = new Promise<void>(resolve => {
      resolveAuthStateReady = resolve;
    });
    const fakeApp = { name: '[DEFAULT]' };
    const fakeAuth = {
      currentUser: null,
      authStateReady: vi.fn(() => authStateReadyPromise),
    };
    const fakeDb = { type: 'firestore' };

    mocks.validateClientEnv.mockReturnValue({ success: true, env: {} });
    mocks.loadFirebaseConfig.mockResolvedValue({
      apiKey: 'fake-key',
      authDomain: 'hhr.firebaseapp.com',
      projectId: 'hhr-pruebas',
      storageBucket: 'hhr.appspot.com',
      messagingSenderId: '123',
      appId: '1:123:web:abc',
    });
    mocks.initializeFirebaseCore.mockResolvedValue({ app: fakeApp, auth: fakeAuth });
    mocks.connectAuthEmulator.mockResolvedValue(undefined);
    mocks.initializeFirestoreService.mockResolvedValue({ db: fakeDb });
    mocks.connectFirestoreEmulator.mockResolvedValue(undefined);
    mocks.ensureFirebaseAppCheckReady.mockResolvedValue(null);
  });

  afterEach(() => {
    resolveAuthStateReady();
  });

  it('initializes Firestore in parallel while auth.authStateReady() is still pending', async () => {
    const firebaseConfig = await import('@/services/firebase-runtime/firebaseConfig');

    let firebaseReadyResolved = false;
    void firebaseConfig.firebaseReady.then(() => {
      firebaseReadyResolved = true;
    });

    const firestoreServices = await firebaseConfig.ensureFirestoreReady();

    expect(firestoreServices.db).toEqual({ type: 'firestore' });
    expect(mocks.initializeFirestoreService).toHaveBeenCalledTimes(1);
    expect(firebaseReadyResolved).toBe(false);

    resolveAuthStateReady();
    await firebaseConfig.firebaseReady;
    expect(firebaseReadyResolved).toBe(true);
  });

  it('shares each Firestore attempt and allows the next read to recover after a failed warm-up', async () => {
    const { ensureFirestoreReady } = await import('@/services/firebase-runtime/firebaseConfig');
    mocks.initializeFirestoreService.mockRejectedValueOnce(new Error('temporary failure'));
    const warmup = ensureFirestoreReady();
    expect(ensureFirestoreReady()).toBe(warmup);
    await expect(warmup).rejects.toThrow('temporary failure');
    expect(mocks.initializeFirestoreService).toHaveBeenCalledTimes(1);

    const retry = ensureFirestoreReady();
    expect(ensureFirestoreReady()).toBe(retry);
    await expect(retry).resolves.toMatchObject({ db: { type: 'firestore' } });
    expect(mocks.initializeFirestoreService).toHaveBeenCalledTimes(2);
    expect(ensureFirestoreReady()).toBe(retry);
  });

  it('resolves whenFirebaseAuthInitialized before auth.authStateReady finishes', async () => {
    const firebaseConfig = await import('@/services/firebase-runtime/firebaseConfig');

    let firebaseReadyResolved = false;
    void firebaseConfig.firebaseReady.then(() => {
      firebaseReadyResolved = true;
    });

    await expect(firebaseConfig.whenFirebaseAuthInitialized()).resolves.toBeUndefined();
    expect(firebaseReadyResolved).toBe(false);

    resolveAuthStateReady();
    await firebaseConfig.firebaseReady;
    expect(firebaseReadyResolved).toBe(true);
  });
});
