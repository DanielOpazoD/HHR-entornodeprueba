import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FirebaseOptions } from 'firebase/app';
import * as firebaseEnvironmentPolicy from '@/services/firebase-runtime/firebaseEnvironmentPolicy';
import { firebaseBootstrapLogger } from '@/services/firebase-runtime/firebaseRuntimeLoggers';

// ── Mocks (vi.hoisted ensures availability inside hoisted vi.mock factories) ──

const {
  initializeAppMock,
  initializeAuthMock,
  getAuthMock,
  connectAuthEmulatorMock,
  setPersistenceMock,
  initializeFirestoreMock,
  connectFirestoreEmulatorMock,
  memoryLocalCacheMock,
  persistentLocalCacheMock,
  persistentMultipleTabManagerMock,
  persistentSingleTabManagerMock,
  parseEmulatorHostMock,
  resolveFirestoreLocalCacheModeMock,
} = vi.hoisted(() => ({
  initializeAppMock: vi.fn(() => ({ name: 'test-app' })),
  initializeAuthMock: vi.fn(() => ({ name: 'test-auth' })),
  getAuthMock: vi.fn(() => ({ name: 'test-auth' })),
  connectAuthEmulatorMock: vi.fn(),
  setPersistenceMock: vi.fn().mockResolvedValue(undefined),
  initializeFirestoreMock: vi.fn(() => ({ name: 'test-db' })),
  connectFirestoreEmulatorMock: vi.fn(),
  memoryLocalCacheMock: vi.fn(() => ({ kind: 'memory' })),
  persistentLocalCacheMock: vi.fn((opts: unknown) => opts),
  persistentMultipleTabManagerMock: vi.fn(() => 'multi-tab'),
  persistentSingleTabManagerMock: vi.fn(() => 'single-tab'),
  parseEmulatorHostMock: vi.fn(),
  resolveFirestoreLocalCacheModeMock: vi.fn(
    (): firebaseEnvironmentPolicy.FirestoreLocalCacheMode => 'memory'
  ),
}));

vi.mock('firebase/app', () => ({
  initializeApp: initializeAppMock,
}));

vi.mock('firebase/auth', () => ({
  initializeAuth: initializeAuthMock,
  getAuth: getAuthMock,
  connectAuthEmulator: connectAuthEmulatorMock,
  setPersistence: setPersistenceMock,
  browserPopupRedirectResolver: { type: 'POPUP_REDIRECT_RESOLVER' },
  browserSessionPersistence: { type: 'SESSION' },
  inMemoryPersistence: { type: 'MEMORY' },
}));

vi.mock('firebase/firestore', () => ({
  initializeFirestore: initializeFirestoreMock,
  connectFirestoreEmulator: connectFirestoreEmulatorMock,
  memoryLocalCache: memoryLocalCacheMock,
  persistentLocalCache: persistentLocalCacheMock,
  persistentMultipleTabManager: persistentMultipleTabManagerMock,
  persistentSingleTabManager: persistentSingleTabManagerMock,
}));

import {
  connectAuthEmulator,
  connectFirestoreEmulator,
  initializeFirebaseCore,
  initializeFirestoreService,
} from '@/services/firebase-runtime/firebaseServiceBootstrap';

// firebaseConfig.ts runs these steps in this order; the tests drive the same sequence.
const initializeFirebaseServices = async (config: FirebaseOptions) => {
  const core = await initializeFirebaseCore(config);
  return { ...core, ...(await initializeFirestoreService(core.app)) };
};

const connectFirebaseEmulators = async ({
  auth,
  db,
}: Parameters<typeof connectAuthEmulator>[0] & Parameters<typeof connectFirestoreEmulator>[0]) =>
  Promise.all([connectAuthEmulator({ auth }), connectFirestoreEmulator({ db })]);

// ── Helpers ──────────────────────────────────────────────────────────

const TEST_CONFIG: FirebaseOptions = {
  apiKey: 'test-key',
  authDomain: 'test.firebaseapp.com',
  projectId: 'test-project',
  storageBucket: 'test.appspot.com',
  messagingSenderId: '111',
  appId: '1:111:web:aaa',
};

const setDevMode = (isDev: boolean) => {
  (import.meta.env as Record<string, unknown>).DEV = isDev;
};

// ── Tests ────────────────────────────────────────────────────────────

describe('firebaseServiceBootstrap', () => {
  const savedEnv = { ...import.meta.env };

  let loggerWarnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    Object.assign(import.meta.env, savedEnv);
    vi.spyOn(firebaseEnvironmentPolicy, 'parseEmulatorHost').mockImplementation(
      parseEmulatorHostMock
    );
    vi.spyOn(firebaseEnvironmentPolicy, 'resolveFirestoreLocalCacheMode').mockImplementation(
      resolveFirestoreLocalCacheModeMock
    );
    vi.spyOn(firebaseBootstrapLogger, 'info').mockImplementation(() => {});
    loggerWarnSpy = vi.spyOn(firebaseBootstrapLogger, 'warn').mockImplementation(() => {});
    vi.spyOn(firebaseBootstrapLogger, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    setDevMode(true);
    vi.restoreAllMocks();
  });

  // ── initializeFirebaseServices ───────────────────────────────────

  describe('initializeFirebaseServices', () => {
    it('returns { app, auth, db }', async () => {
      const result = await initializeFirebaseServices(TEST_CONFIG);

      expect(result).toHaveProperty('app');
      expect(result).toHaveProperty('auth');
      expect(result).toHaveProperty('db');
    });

    it('calls initializeApp with the provided config', async () => {
      await initializeFirebaseServices(TEST_CONFIG);
      expect(initializeAppMock).toHaveBeenCalledWith(TEST_CONFIG);
    });

    it('initializes Auth directly with tab-scoped session persistence and memory fallback without proactive popupRedirectResolver', async () => {
      await initializeFirebaseServices(TEST_CONFIG);

      expect(initializeAuthMock).toHaveBeenCalledWith(
        { name: 'test-app' },
        {
          persistence: [{ type: 'SESSION' }, { type: 'MEMORY' }],
        }
      );
      expect(getAuthMock).not.toHaveBeenCalled();
      expect(setPersistenceMock).not.toHaveBeenCalled();
    });

    it('connects the Auth emulator synchronously inside initializeFirebaseCore before any microtask yield', async () => {
      setDevMode(true);
      (import.meta.env as Record<string, string>).VITE_AUTH_EMULATOR_HOST = 'http://127.0.0.1:9099';
      connectAuthEmulatorMock.mockImplementationOnce((authInstance: Record<string, unknown>) => {
        authInstance.emulatorConfig = { host: '127.0.0.1', port: 9099 };
      });
      try {
        const core = await initializeFirebaseCore(TEST_CONFIG);
        await connectAuthEmulator({ auth: core.auth });

        expect(connectAuthEmulatorMock).toHaveBeenCalledTimes(1);
        expect(connectAuthEmulatorMock).toHaveBeenCalledWith(core.auth, 'http://127.0.0.1:9099');
      } finally {
        delete (import.meta.env as Record<string, string | undefined>).VITE_AUTH_EMULATOR_HOST;
      }
    });

    it('initializes Firestore with memoryLocalCache by default', async () => {
      resolveFirestoreLocalCacheModeMock.mockReturnValue('memory');

      await initializeFirebaseServices(TEST_CONFIG);

      expect(memoryLocalCacheMock).toHaveBeenCalledTimes(1);
      expect(initializeFirestoreMock).toHaveBeenCalledWith(
        { name: 'test-app' },
        { ignoreUndefinedProperties: true, localCache: { kind: 'memory' } }
      );
      expect(persistentLocalCacheMock).not.toHaveBeenCalled();
      expect(persistentMultipleTabManagerMock).not.toHaveBeenCalled();
      expect(persistentSingleTabManagerMock).not.toHaveBeenCalled();
    });

    it('uses persistent multi-tab manager when policy selects persistent-multi-tab', async () => {
      resolveFirestoreLocalCacheModeMock.mockReturnValue('persistent-multi-tab');

      await initializeFirebaseServices(TEST_CONFIG);

      expect(persistentMultipleTabManagerMock).toHaveBeenCalled();
      expect(persistentSingleTabManagerMock).not.toHaveBeenCalled();
      expect(memoryLocalCacheMock).not.toHaveBeenCalled();
    });

    it('uses persistent single-tab manager when policy selects persistent-single-tab', async () => {
      resolveFirestoreLocalCacheModeMock.mockReturnValue('persistent-single-tab');

      await initializeFirebaseServices(TEST_CONFIG);

      expect(persistentSingleTabManagerMock).toHaveBeenCalledWith({});
      expect(persistentMultipleTabManagerMock).not.toHaveBeenCalled();
      expect(memoryLocalCacheMock).not.toHaveBeenCalled();
    });

    it('falls back to basic Firestore when persistent cache init fails', async () => {
      initializeFirestoreMock
        .mockImplementationOnce(() => {
          throw new Error('IndexedDB not available');
        })
        .mockImplementationOnce(() => ({ name: 'test-db-fallback' }));

      const result = await initializeFirebaseServices(TEST_CONFIG);

      expect(initializeFirestoreMock).toHaveBeenCalledTimes(2);
      // Second call should NOT include localCache
      const secondCallArgs = initializeFirestoreMock.mock.calls[1] as unknown[];
      expect(secondCallArgs[1]).toEqual({ ignoreUndefinedProperties: true });
      expect(result.db).toEqual({ name: 'test-db-fallback' });
    });

    it('falls back to getAuth + awaited session persistence when initializeAuth throws', async () => {
      initializeAuthMock.mockImplementationOnce(() => {
        throw new Error('auth/already-initialized');
      });

      await initializeFirebaseServices(TEST_CONFIG);

      expect(getAuthMock).toHaveBeenCalledWith({ name: 'test-app' });
      expect(setPersistenceMock).toHaveBeenCalledWith({ name: 'test-auth' }, { type: 'SESSION' });
    });

    it('unblocks fallback bootstrap after timeout when session persistence stalls', async () => {
      initializeAuthMock.mockImplementationOnce(() => {
        throw new Error('auth/already-initialized');
      });
      setPersistenceMock.mockImplementationOnce(() => new Promise(() => {}));

      const servicesPromise = initializeFirebaseServices(TEST_CONFIG);
      await vi.advanceTimersByTimeAsync(1_500);
      const services = await servicesPromise;

      expect(services).toEqual({
        app: { name: 'test-app' },
        auth: { name: 'test-auth' },
        db: { name: 'test-db' },
      });
      expect(setPersistenceMock).toHaveBeenCalledTimes(1);
      expect(setPersistenceMock.mock.calls[0]?.[1]).toEqual({ type: 'SESSION' });
    });

    it('falls back to memory persistence when session persistence rejects', async () => {
      initializeAuthMock.mockImplementationOnce(() => {
        throw new Error('auth/already-initialized');
      });
      setPersistenceMock
        .mockRejectedValueOnce(new Error('session storage blocked'))
        .mockResolvedValueOnce(undefined);

      const services = await initializeFirebaseServices(TEST_CONFIG);

      expect(services).toEqual({
        app: { name: 'test-app' },
        auth: { name: 'test-auth' },
        db: { name: 'test-db' },
      });
      expect(setPersistenceMock).toHaveBeenCalledTimes(2);
      expect(setPersistenceMock.mock.calls[0]?.[1]).toEqual({ type: 'SESSION' });
      expect(setPersistenceMock.mock.calls[1]?.[1]).toEqual({ type: 'MEMORY' });
    });

    it('does not start memory fallback on timeout before the stalled session attempt settles', async () => {
      initializeAuthMock.mockImplementationOnce(() => {
        throw new Error('auth/already-initialized');
      });
      let rejectSession: ((error: Error) => void) | undefined;
      setPersistenceMock
        .mockImplementationOnce(
          () =>
            new Promise((_, reject: (error: Error) => void) => {
              rejectSession = reject;
            })
        )
        .mockResolvedValueOnce(undefined);

      const servicesPromise = initializeFirebaseServices(TEST_CONFIG);
      await vi.advanceTimersByTimeAsync(1_500);
      const services = await servicesPromise;

      expect(services).toEqual({
        app: { name: 'test-app' },
        auth: { name: 'test-auth' },
        db: { name: 'test-db' },
      });
      expect(setPersistenceMock).toHaveBeenCalledTimes(1);

      rejectSession?.(new Error('late session failure'));
      await vi.runAllTicks();
      await Promise.resolve();

      expect(setPersistenceMock).toHaveBeenCalledTimes(2);
      expect(setPersistenceMock.mock.calls[1]?.[1]).toEqual({ type: 'MEMORY' });
    });
  });

  // ── connectFirebaseEmulators ─────────────────────────────────────

  describe('connectFirebaseEmulators', () => {
    const mockAuth = { name: 'test-auth' } as unknown as Parameters<
      typeof connectFirebaseEmulators
    >[0]['auth'];
    const mockDb = { name: 'test-db' } as unknown as Parameters<
      typeof connectFirebaseEmulators
    >[0]['db'];

    it('connects auth emulator when VITE_AUTH_EMULATOR_HOST is set in DEV mode', async () => {
      setDevMode(true);
      (import.meta.env as Record<string, string>).VITE_AUTH_EMULATOR_HOST = 'http://localhost:9099';

      await connectFirebaseEmulators({ auth: mockAuth, db: mockDb });

      expect(connectAuthEmulatorMock).toHaveBeenCalledWith(mockAuth, 'http://localhost:9099');
    });

    it('connects firestore emulator when VITE_FIRESTORE_EMULATOR_HOST is set in DEV mode', async () => {
      setDevMode(true);
      (import.meta.env as Record<string, string>).VITE_FIRESTORE_EMULATOR_HOST = 'localhost:8080';
      parseEmulatorHostMock.mockReturnValue({ host: 'localhost', port: 8080 });

      await connectFirebaseEmulators({ auth: mockAuth, db: mockDb });

      expect(connectFirestoreEmulatorMock).toHaveBeenCalledWith(mockDb, 'localhost', 8080);
    });

    it('does NOT connect emulators when not in DEV mode', async () => {
      setDevMode(false);
      (import.meta.env as Record<string, string>).VITE_AUTH_EMULATOR_HOST = 'http://localhost:9099';
      (import.meta.env as Record<string, string>).VITE_FIRESTORE_EMULATOR_HOST = 'localhost:8080';

      await connectFirebaseEmulators({ auth: mockAuth, db: mockDb });

      expect(connectAuthEmulatorMock).not.toHaveBeenCalled();
      expect(connectFirestoreEmulatorMock).not.toHaveBeenCalled();
    });

    it('logs warning for invalid firestore emulator host format', async () => {
      setDevMode(true);
      (import.meta.env as Record<string, string>).VITE_FIRESTORE_EMULATOR_HOST = 'bad-format';
      parseEmulatorHostMock.mockReturnValue(null);

      await connectFirebaseEmulators({ auth: mockAuth, db: mockDb });

      expect(loggerWarnSpy).toHaveBeenCalledWith(
        '[FirebaseConfig] Invalid Firestore emulator host:',
        'bad-format'
      );
    });

    it('does not connect auth emulator when env var is not set', async () => {
      setDevMode(true);
      delete (import.meta.env as Record<string, string | undefined>).VITE_AUTH_EMULATOR_HOST;
      delete (import.meta.env as Record<string, string | undefined>).VITE_FIRESTORE_EMULATOR_HOST;

      await connectFirebaseEmulators({ auth: mockAuth, db: mockDb });

      expect(connectAuthEmulatorMock).not.toHaveBeenCalled();
      expect(connectFirestoreEmulatorMock).not.toHaveBeenCalled();
    });
  });
});
