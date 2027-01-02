// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';

const mockGetLocalStorageItem = vi.fn();
const mockSetLocalStorageItem = vi.fn();
const mockReload = vi.fn();

import {
  applyAvailableAppUpdate,
  getClientBootstrapRecoveryConstants,
  prepareClientBootstrap,
} from '@/services/config/clientBootstrapRecovery';
import {
  clearAvailableBuildUpdate,
  getAvailableBuildUpdate,
  markChunkLoadUpdateSuspected,
} from '@/shared/runtime/appBuildUpdateSignal';

type ServiceWorkerRegistrationStub = {
  unregister: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  active?: { scriptURL?: string } | null;
  waiting?: { scriptURL?: string } | null;
  installing?: { scriptURL?: string } | null;
};

const createRegistration = (scriptURL: string): ServiceWorkerRegistrationStub => ({
  unregister: vi.fn().mockResolvedValue(true),
  update: vi.fn().mockResolvedValue(undefined),
  active: { scriptURL },
  waiting: null,
  installing: null,
});

describe('prepareClientBootstrap', () => {
  let mockCachesDelete: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    clearAvailableBuildUpdate();
    mockGetLocalStorageItem.mockReset();
    mockSetLocalStorageItem.mockReset();
    mockReload.mockReset();
    vi.spyOn(defaultBrowserWindowRuntime, 'getLocalStorageItem').mockImplementation(
      mockGetLocalStorageItem
    );
    vi.spyOn(defaultBrowserWindowRuntime, 'setLocalStorageItem').mockImplementation(
      mockSetLocalStorageItem
    );
    vi.spyOn(defaultBrowserWindowRuntime, 'reload').mockImplementation(mockReload);
    Object.defineProperty(globalThis.navigator, 'onLine', {
      configurable: true,
      value: true,
    });

    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        hostname: 'app.example.com',
      },
    });

    mockCachesDelete = vi.fn().mockResolvedValue(true);

    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: {
        keys: vi.fn().mockResolvedValue(['static-v1']),
        delete: mockCachesDelete,
      },
    });

    Object.defineProperty(globalThis.navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistrations: vi.fn().mockResolvedValue([]),
      },
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        headers: {
          get: () => 'application/json; charset=utf-8',
        },
        json: vi.fn().mockResolvedValue({
          version: 'deploy-002',
          buildDate: '2026-04-03T00:00:00.000Z',
        }),
      })
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shares concurrent recovery and releases it after completion', async () => {
    const response = Promise.withResolvers<Response>();
    vi.mocked(fetch).mockReturnValueOnce(response.promise);
    mockGetLocalStorageItem.mockReturnValue('deploy-001');
    const first = prepareClientBootstrap();
    const second = prepareClientBootstrap();
    const third = prepareClientBootstrap();
    response.resolve(
      new Response(JSON.stringify({ version: 'deploy-002' }), {
        headers: { 'content-type': 'application/json' },
      })
    );
    await Promise.all([first, second, third]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(mockReload).toHaveBeenCalledTimes(1);
    expect(mockSetLocalStorageItem).toHaveBeenCalledTimes(1);
    mockGetLocalStorageItem.mockReturnValue('deploy-002');
    await prepareClientBootstrap();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(mockReload).toHaveBeenCalledTimes(1);
  });

  it('shares a failed worker read without preventing the next attempt', async () => {
    const registrations = Promise.withResolvers<readonly ServiceWorkerRegistration[]>();
    vi.mocked(navigator.serviceWorker.getRegistrations).mockReturnValueOnce(registrations.promise);
    const first = prepareClientBootstrap();
    const second = prepareClientBootstrap();
    const outcomes = Promise.allSettled([first, second]);
    registrations.reject(new Error('worker read unavailable'));
    expect((await outcomes).map(result => result.status)).toEqual(['rejected', 'rejected']);
    expect(navigator.serviceWorker.getRegistrations).toHaveBeenCalledTimes(1);
    await expect(prepareClientBootstrap()).resolves.toEqual({ status: 'continue', reason: null });
    expect(navigator.serviceWorker.getRegistrations).toHaveBeenCalledTimes(2);
  });

  it('does not cache an offline version response across later checks', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'));
    mockGetLocalStorageItem.mockReturnValue(null);
    await expect(prepareClientBootstrap()).resolves.toMatchObject({ status: 'continue' });
    await expect(prepareClientBootstrap()).resolves.toMatchObject({ status: 'continue' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(mockSetLocalStorageItem).toHaveBeenLastCalledWith('hhr_app_version', 'deploy-002');
  });

  it('uses the cached HTML offline and still adopts the next confirmed server release', async () => {
    const meta = document.createElement('meta');
    meta.name = 'hhr-build-version';
    meta.content = 'deploy-001';
    document.head.append(meta);
    try {
      mockGetLocalStorageItem.mockReturnValue(null);
      vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'));
      await expect(prepareClientBootstrap()).resolves.toMatchObject({ status: 'continue' });
      expect(mockSetLocalStorageItem).toHaveBeenCalledWith('hhr_app_version', 'deploy-001');
      mockGetLocalStorageItem.mockReturnValue('deploy-001');
      await expect(prepareClientBootstrap()).resolves.toEqual({
        status: 'reload',
        reason: 'version-change',
      });
      expect(mockSetLocalStorageItem).toHaveBeenCalledWith('hhr_app_version', 'deploy-002');
    } finally {
      meta.remove();
    }
  });

  it('keeps a newer version from another tab offline and updates this old document on reconnect', async () => {
    const meta = document.createElement('meta');
    meta.name = 'hhr-build-version';
    meta.content = 'deploy-001';
    document.head.append(meta);
    try {
      mockGetLocalStorageItem.mockReturnValue('deploy-002');
      vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'));
      await prepareClientBootstrap();
      expect(mockReload).not.toHaveBeenCalled();
      expect(mockSetLocalStorageItem).not.toHaveBeenCalled();
      await expect(prepareClientBootstrap()).resolves.toMatchObject({ status: 'reload' });
      expect(mockReload).toHaveBeenCalledTimes(1);
    } finally {
      meta.remove();
    }
  });

  it('stores the current version on first bootstrap visit', async () => {
    mockGetLocalStorageItem.mockReturnValue(null);

    const result = await prepareClientBootstrap();

    expect(result).toEqual({ status: 'continue', reason: null });
    expect(mockSetLocalStorageItem).toHaveBeenCalledWith('hhr_app_version', 'deploy-002');
    expect(mockReload).not.toHaveBeenCalled();
  });

  it('does not block local preview startup while cleaning service workers', async () => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        hostname: '127.0.0.1',
      },
    });
    let resolveRegistrations!: (value: ServiceWorkerRegistrationStub[]) => void;
    const registrationsPromise = new Promise<ServiceWorkerRegistrationStub[]>(resolve => {
      resolveRegistrations = resolve;
    });
    (navigator.serviceWorker.getRegistrations as ReturnType<typeof vi.fn>).mockReturnValue(
      registrationsPromise
    );

    const resultPromise = prepareClientBootstrap();
    let result: Awaited<ReturnType<typeof prepareClientBootstrap>> | null = null;
    resultPromise.then(value => {
      result = value;
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(result).toEqual({ status: 'continue', reason: 'local-dev' });
    expect(navigator.serviceWorker.getRegistrations).toHaveBeenCalledTimes(1);
    expect(mockReload).not.toHaveBeenCalled();

    resolveRegistrations([]);
    await registrationsPromise;
  });

  it.each([true, false])(
    'removes the legacy worker locally but only clears the current worker in development (DEV=%s)',
    async dev => {
      vi.stubEnv('DEV', dev);
      try {
        Object.defineProperty(window, 'location', {
          configurable: true,
          value: { hostname: '127.0.0.1' },
        });
        const legacy = createRegistration('http://127.0.0.1/sw.js');
        const current = createRegistration('http://127.0.0.1/service-worker.js');
        current.installing = current.active;
        current.active = null;
        (navigator.serviceWorker.getRegistrations as ReturnType<typeof vi.fn>).mockResolvedValue([
          legacy,
          current,
        ]);

        await prepareClientBootstrap();
        await vi.waitFor(() => expect(legacy.unregister).toHaveBeenCalledOnce());
        expect(current.unregister).toHaveBeenCalledTimes(dev ? 1 : 0);
      } finally {
        vi.unstubAllEnvs();
      }
    }
  );

  it('reloads once when a legacy /sw.js registration is detected', async () => {
    const legacyRegistration = createRegistration('https://app.example.com/sw.js');
    (navigator.serviceWorker.getRegistrations as ReturnType<typeof vi.fn>).mockResolvedValue([
      legacyRegistration,
    ]);
    mockGetLocalStorageItem.mockReturnValue('deploy-002');

    const { firebaseConfigCacheKey, bootstrapRecoveryKey } = getClientBootstrapRecoveryConstants();
    localStorage.setItem(firebaseConfigCacheKey, JSON.stringify({ apiKey: 'stale' }));

    const result = await prepareClientBootstrap();

    expect(result).toEqual({ status: 'reload', reason: 'legacy-sw' });
    expect(legacyRegistration.unregister).toHaveBeenCalledTimes(2);
    expect(mockCachesDelete).toHaveBeenCalledWith('static-v1');
    expect(localStorage.getItem(firebaseConfigCacheKey)).toBeNull();
    expect(sessionStorage.getItem(bootstrapRecoveryKey)).toBe('legacy-sw');
    expect(mockReload).toHaveBeenCalledTimes(1);
  });

  it('triggers delta service-worker update without wiping Workbox caches when the deployed version changes', async () => {
    const workboxRegistration = createRegistration('https://app.example.com/service-worker.js');
    (navigator.serviceWorker.getRegistrations as ReturnType<typeof vi.fn>).mockResolvedValue([
      workboxRegistration,
    ]);
    mockGetLocalStorageItem.mockReturnValue('deploy-001');

    const { firebaseConfigCacheKey, bootstrapRecoveryKey, postDeployRecentRecordRefreshKey } =
      getClientBootstrapRecoveryConstants();
    localStorage.setItem(firebaseConfigCacheKey, JSON.stringify({ apiKey: 'stale' }));

    const result = await prepareClientBootstrap();

    expect(result).toEqual({ status: 'reload', reason: 'version-change' });
    expect(mockSetLocalStorageItem).toHaveBeenCalledWith('hhr_app_version', 'deploy-002');
    expect(workboxRegistration.update).toHaveBeenCalledTimes(1);
    expect(workboxRegistration.unregister).not.toHaveBeenCalled();
    expect(mockCachesDelete).not.toHaveBeenCalled();
    expect(localStorage.getItem(firebaseConfigCacheKey)).toBeNull();
    expect(sessionStorage.getItem(bootstrapRecoveryKey)).toBe('version-change');
    expect(
      JSON.parse(localStorage.getItem(postDeployRecentRecordRefreshKey) || '{}')
    ).toMatchObject({
      reason: 'version-change',
      fromVersion: 'deploy-001',
      toVersion: 'deploy-002',
    });
    expect(mockReload).toHaveBeenCalledTimes(1);
  });

  it.each(['activated', 'redundant', 'timeout', 'editing'])(
    'waits for the new offline shell before adopting a release (%s)',
    async outcome => {
      vi.useFakeTimers();
      try {
        const worker = Object.assign(new EventTarget(), {
          state: 'installing',
          scriptURL: 'https://app.example.com/service-worker.js',
        });
        const registration = createRegistration(worker.scriptURL);
        registration.installing = worker;
        vi.mocked(navigator.serviceWorker.getRegistrations).mockResolvedValue([
          registration as unknown as ServiceWorkerRegistration,
        ]);
        mockGetLocalStorageItem.mockReturnValue('deploy-001');
        let idle = true;
        const pending = prepareClientBootstrap({ canReloadForNewVersion: () => idle });
        await vi.advanceTimersByTimeAsync(1);
        expect(registration.update).toHaveBeenCalledOnce();
        expect(mockReload).not.toHaveBeenCalled();
        expect(mockSetLocalStorageItem).not.toHaveBeenCalled();
        if (outcome === 'timeout') {
          await vi.advanceTimersByTimeAsync(30_000);
        } else {
          idle = outcome !== 'editing';
          worker.state = outcome === 'redundant' ? 'redundant' : 'activated';
          worker.dispatchEvent(new Event('statechange'));
        }
        const adopted = outcome === 'activated';
        expect((await pending).status).toBe(adopted ? 'reload' : 'continue');
        expect(mockReload).toHaveBeenCalledTimes(adopted ? 1 : 0);
        expect(mockSetLocalStorageItem).toHaveBeenCalledTimes(adopted ? 1 : 0);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it('leaves a new version for the next check when the person resumed work meanwhile', async () => {
    mockGetLocalStorageItem.mockReturnValue('deploy-001');
    const { bootstrapRecoveryKey, postDeployRecentRecordRefreshKey } =
      getClientBootstrapRecoveryConstants();

    const deferred = await prepareClientBootstrap({ canReloadForNewVersion: () => false });

    expect(deferred).toEqual({ status: 'continue', reason: null });
    expect(mockReload).not.toHaveBeenCalled();
    expect(mockCachesDelete).not.toHaveBeenCalled();
    expect(mockSetLocalStorageItem).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(bootstrapRecoveryKey)).toBeNull();
    expect(localStorage.getItem(postDeployRecentRecordRefreshKey)).toBeNull();

    const later = await prepareClientBootstrap({ canReloadForNewVersion: () => true });

    expect(later).toEqual({ status: 'reload', reason: 'version-change' });
    expect(mockReload).toHaveBeenCalledTimes(1);
  });

  it('does not reload when the person starts working while caches are cleared', async () => {
    mockGetLocalStorageItem.mockReturnValue('deploy-001');
    const { bootstrapRecoveryKey, postDeployRecentRecordRefreshKey } =
      getClientBootstrapRecoveryConstants();
    let asked = 0;

    // Idle when the version answers, busy once the cleanup finished.
    const deferred = await prepareClientBootstrap({ canReloadForNewVersion: () => asked++ === 0 });

    expect(asked).toBe(2);
    expect(deferred).toEqual({ status: 'continue', reason: null });
    expect(mockReload).not.toHaveBeenCalled();
    expect(mockSetLocalStorageItem).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(bootstrapRecoveryKey)).toBeNull();
    expect(localStorage.getItem(postDeployRecentRecordRefreshKey)).toBeNull();

    await prepareClientBootstrap({ canReloadForNewVersion: () => true });

    expect(mockSetLocalStorageItem).toHaveBeenCalledWith('hhr_app_version', 'deploy-002');
    expect(mockReload).toHaveBeenCalledTimes(1);
  });

  it('aborts a stalled version.json probe instead of blocking startup indefinitely', async () => {
    vi.useFakeTimers();
    try {
      let receivedSignal: AbortSignal | undefined;
      vi.mocked(fetch).mockImplementationOnce((_input, init) => {
        receivedSignal = init?.signal ?? undefined;
        return new Promise((_resolve, reject) => {
          receivedSignal?.addEventListener('abort', () => {
            reject(new DOMException('Timed out', 'AbortError'));
          });
        });
      });
      mockGetLocalStorageItem.mockReturnValue('deploy-001');

      const pending = prepareClientBootstrap();
      await vi.advanceTimersByTimeAsync(5_000);

      await expect(pending).resolves.toEqual({ status: 'continue', reason: null });
      expect(receivedSignal?.aborted).toBe(true);
      expect(mockReload).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('continues recovery cleanly when browser storage throws SecurityError', async () => {
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    const removeItemSpy = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    try {
      mockGetLocalStorageItem.mockReturnValue('deploy-001');

      await expect(prepareClientBootstrap()).resolves.toEqual({
        status: 'reload',
        reason: 'version-change',
      });
      expect(mockReload).toHaveBeenCalledTimes(1);
    } finally {
      getItemSpy.mockRestore();
      setItemSpy.mockRestore();
      removeItemSpy.mockRestore();
    }
  });

  it('does not block startup mount on version.json when deferVersionCheck is enabled', async () => {
    const versionResponse = Promise.withResolvers<Response>();
    vi.mocked(fetch).mockReturnValueOnce(versionResponse.promise);
    mockGetLocalStorageItem.mockReturnValue('deploy-001');

    const result = await prepareClientBootstrap({ deferVersionCheck: true });

    expect(result).toEqual({ status: 'continue', reason: null });
    expect(mockReload).not.toHaveBeenCalled();

    versionResponse.resolve(
      new Response(JSON.stringify({ version: 'deploy-002' }), {
        headers: { 'content-type': 'application/json' },
      })
    );
    await vi.waitFor(() => {
      expect(mockReload).toHaveBeenCalledTimes(1);
    });
    expect(mockSetLocalStorageItem).toHaveBeenCalledWith('hhr_app_version', 'deploy-002');
  });

  it('defers background startup version reload if the user interacts before version.json resolves', async () => {
    const versionResponse = Promise.withResolvers<Response>();
    vi.mocked(fetch).mockReturnValueOnce(versionResponse.promise);
    mockGetLocalStorageItem.mockReturnValue('deploy-001');

    const result = await prepareClientBootstrap({ deferVersionCheck: true });
    expect(result).toEqual({ status: 'continue', reason: null });

    window.dispatchEvent(new Event('pointerdown'));

    versionResponse.resolve(
      new Response(JSON.stringify({ version: 'deploy-002' }), {
        headers: { 'content-type': 'application/json' },
      })
    );
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(mockReload).not.toHaveBeenCalled();
    expect(mockSetLocalStorageItem).not.toHaveBeenCalled();
  });

  it('still blocks and reloads for a legacy /sw.js even when deferVersionCheck is enabled', async () => {
    const legacyRegistration = createRegistration('https://app.example.com/sw.js');
    (navigator.serviceWorker.getRegistrations as ReturnType<typeof vi.fn>).mockResolvedValue([
      legacyRegistration,
    ]);
    mockGetLocalStorageItem.mockReturnValue('deploy-002');

    const result = await prepareClientBootstrap({ deferVersionCheck: true });

    expect(result).toEqual({ status: 'reload', reason: 'legacy-sw' });
    expect(mockReload).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('skips duplicate version.json fetch within minRevalidateIntervalMs after a confirmed match', async () => {
    mockGetLocalStorageItem.mockReturnValue('deploy-002');

    await prepareClientBootstrap({ deferVersionCheck: true });
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    const deduped = await prepareClientBootstrap({ minRevalidateIntervalMs: 30_000 });
    expect(deduped).toEqual({ status: 'continue', reason: null });
    expect(fetch).toHaveBeenCalledTimes(1);

    // Explicit checks without minRevalidateIntervalMs still fetch fresh.
    await prepareClientBootstrap();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not suppress follow-up version checks after an offline failure or deferred mismatch', async () => {
    mockGetLocalStorageItem.mockReturnValue('deploy-001');
    const deferred = await prepareClientBootstrap({ canReloadForNewVersion: () => false });
    expect(deferred).toEqual({ status: 'continue', reason: null });
    expect(fetch).toHaveBeenCalledTimes(1);

    const followUp = await prepareClientBootstrap({
      canReloadForNewVersion: () => true,
      minRevalidateIntervalMs: 30_000,
    });
    expect(followUp).toEqual({ status: 'reload', reason: 'version-change' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('publishes an available build update signal whenever a newer deploy is deferred', async () => {
    mockGetLocalStorageItem.mockReturnValue('deploy-001');

    const result = await prepareClientBootstrap({ canReloadForNewVersion: () => false });

    expect(result).toEqual({ status: 'continue', reason: null });
    expect(mockReload).not.toHaveBeenCalled();
    expect(getAvailableBuildUpdate()).toEqual({
      localVersion: 'deploy-001',
      serverVersion: 'deploy-002',
      buildDate: '2026-04-03T00:00:00.000Z',
      reason: 'new-version',
    });
  });

  it('adopts localStorage without reloading when the loaded HTML already matches serverVersion', async () => {
    const meta = document.createElement('meta');
    meta.name = 'hhr-build-version';
    meta.content = 'deploy-002';
    document.head.append(meta);
    try {
      mockGetLocalStorageItem.mockReturnValue('deploy-001');
      markChunkLoadUpdateSuspected();

      const result = await prepareClientBootstrap();

      expect(result).toEqual({ status: 'continue', reason: null });
      expect(mockReload).not.toHaveBeenCalled();
      expect(mockSetLocalStorageItem).toHaveBeenCalledWith('hhr_app_version', 'deploy-002');
      expect(getAvailableBuildUpdate()).toBeNull();
    } finally {
      meta.remove();
    }
  });

  it('clears stale workbox precache and unregisters SW when update() leaves old index.html cached', async () => {
    const workboxRegistration = createRegistration('https://app.example.com/service-worker.js');
    vi.mocked(navigator.serviceWorker.getRegistrations).mockResolvedValue([
      workboxRegistration as unknown as ServiceWorkerRegistration,
    ]);
    mockGetLocalStorageItem.mockReturnValue('deploy-001');

    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: {
        keys: vi
          .fn()
          .mockResolvedValue(['workbox-precache-v2-app', 'pages-v2.4.0', 'fonts-v2.4.0']),
        open: vi.fn().mockResolvedValue({
          match: vi.fn().mockResolvedValue({
            text: vi
              .fn()
              .mockResolvedValue(
                '<html><head><meta name="hhr-build-version" content="deploy-001"></head></html>'
              ),
          }),
        }),
        delete: mockCachesDelete,
      },
    });

    const result = await prepareClientBootstrap();

    expect(result).toEqual({ status: 'reload', reason: 'version-change' });
    expect(workboxRegistration.unregister).toHaveBeenCalledTimes(1);
    expect(mockCachesDelete).toHaveBeenCalledWith('workbox-precache-v2-app');
    expect(mockCachesDelete).toHaveBeenCalledWith('pages-v2.4.0');
    expect(mockCachesDelete).not.toHaveBeenCalledWith('fonts-v2.4.0');
    expect(mockReload).toHaveBeenCalledTimes(1);
  });

  it('keeps precache intact when workbox already holds the new index.html build version', async () => {
    const workboxRegistration = createRegistration('https://app.example.com/service-worker.js');
    vi.mocked(navigator.serviceWorker.getRegistrations).mockResolvedValue([
      workboxRegistration as unknown as ServiceWorkerRegistration,
    ]);
    mockGetLocalStorageItem.mockReturnValue('deploy-001');

    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: {
        keys: vi.fn().mockResolvedValue(['workbox-precache-v2-app']),
        open: vi.fn().mockResolvedValue({
          match: vi.fn().mockResolvedValue({
            text: vi
              .fn()
              .mockResolvedValue(
                '<html><head><meta name="hhr-build-version" content="deploy-002"></head></html>'
              ),
          }),
        }),
        delete: mockCachesDelete,
      },
    });

    const result = await prepareClientBootstrap();

    expect(result).toEqual({ status: 'reload', reason: 'version-change' });
    expect(workboxRegistration.unregister).not.toHaveBeenCalled();
    expect(mockCachesDelete).not.toHaveBeenCalled();
    expect(mockReload).toHaveBeenCalledTimes(1);
  });

  it('sends SKIP_WAITING to a waiting worker in installed state before reloading', async () => {
    const waitingWorker = Object.assign(new EventTarget(), {
      state: 'installed',
      scriptURL: 'https://app.example.com/service-worker.js',
      postMessage: vi.fn(),
    });
    const registration = createRegistration(waitingWorker.scriptURL);
    registration.waiting = waitingWorker;
    vi.mocked(navigator.serviceWorker.getRegistrations).mockResolvedValue([
      registration as unknown as ServiceWorkerRegistration,
    ]);
    mockGetLocalStorageItem.mockReturnValue('deploy-001');

    const pending = prepareClientBootstrap();
    await vi.waitFor(() => {
      expect(waitingWorker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    });
    expect(mockReload).not.toHaveBeenCalled();

    waitingWorker.state = 'activated';
    waitingWorker.dispatchEvent(new Event('statechange'));

    await expect(pending).resolves.toEqual({ status: 'reload', reason: 'version-change' });
    expect(mockReload).toHaveBeenCalledTimes(1);
  });

  it('keeps the update alert visible without masking localStorage if a prior reload still rendered old HTML', async () => {
    const meta = document.createElement('meta');
    meta.name = 'hhr-build-version';
    meta.content = 'deploy-001';
    document.head.append(meta);
    try {
      const { bootstrapRecoveryKey } = getClientBootstrapRecoveryConstants();
      sessionStorage.setItem(bootstrapRecoveryKey, 'version-change');
      mockGetLocalStorageItem.mockReturnValue('deploy-001');

      const result = await prepareClientBootstrap();

      expect(result).toEqual({ status: 'continue', reason: null });
      expect(mockReload).not.toHaveBeenCalled();
      expect(mockSetLocalStorageItem).not.toHaveBeenCalled();
      expect(sessionStorage.getItem(bootstrapRecoveryKey)).toBeNull();
      expect(getAvailableBuildUpdate()).toMatchObject({
        localVersion: 'deploy-001',
        serverVersion: 'deploy-002',
      });
    } finally {
      meta.remove();
    }
  });

  it('applyAvailableAppUpdate forces stale SW teardown when delta update fails and reloads once', async () => {
    const failingRegistration = createRegistration('https://app.example.com/service-worker.js');
    failingRegistration.update.mockRejectedValueOnce(new Error('sw update failed'));
    vi.mocked(navigator.serviceWorker.getRegistrations).mockResolvedValue([
      failingRegistration as unknown as ServiceWorkerRegistration,
    ]);
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: {
        keys: vi.fn().mockResolvedValue(['workbox-precache-v2-app', 'fonts-v2.4.0']),
        delete: mockCachesDelete,
      },
    });
    mockGetLocalStorageItem.mockReturnValue('deploy-001');

    const applied = await applyAvailableAppUpdate();

    expect(applied).toBe(true);
    expect(failingRegistration.unregister).toHaveBeenCalledTimes(1);
    expect(mockCachesDelete).toHaveBeenCalledWith('workbox-precache-v2-app');
    expect(mockCachesDelete).not.toHaveBeenCalledWith('fonts-v2.4.0');
    expect(mockSetLocalStorageItem).toHaveBeenCalledWith('hhr_app_version', 'deploy-002');
    expect(mockReload).toHaveBeenCalledTimes(1);
  });

  it('does not delete stale precaches or unregister SW if the user resumes editing before reload', async () => {
    const updatePending = Promise.withResolvers<void>();
    const workboxRegistration = createRegistration('https://app.example.com/service-worker.js');
    workboxRegistration.update.mockReturnValueOnce(updatePending.promise);
    vi.mocked(navigator.serviceWorker.getRegistrations).mockResolvedValue([
      workboxRegistration as unknown as ServiceWorkerRegistration,
    ]);
    mockGetLocalStorageItem.mockReturnValue('deploy-001');

    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: {
        keys: vi.fn().mockResolvedValue(['workbox-precache-v2-app', 'pages-v2.4.0']),
        open: vi.fn().mockResolvedValue({
          match: vi.fn().mockResolvedValue({
            text: vi
              .fn()
              .mockResolvedValue(
                '<html><head><meta name="hhr-build-version" content="deploy-001"></head></html>'
              ),
          }),
        }),
        delete: mockCachesDelete,
      },
    });

    let idle = true;
    const pending = prepareClientBootstrap({ canReloadForNewVersion: () => idle });
    await vi.waitFor(() => {
      expect(workboxRegistration.update).toHaveBeenCalledTimes(1);
    });

    // User resumes typing before the worker check finishes; destructive cleanup must be skipped.
    idle = false;
    updatePending.resolve();

    await expect(pending).resolves.toEqual({ status: 'continue', reason: null });
    expect(workboxRegistration.unregister).not.toHaveBeenCalled();
    expect(mockCachesDelete).not.toHaveBeenCalled();
    expect(mockReload).not.toHaveBeenCalled();
  });

  it('applyAvailableAppUpdate returns false without reloading while offline', async () => {
    Object.defineProperty(globalThis.navigator, 'onLine', {
      configurable: true,
      value: false,
    });

    await expect(applyAvailableAppUpdate()).resolves.toBe(false);
    expect(mockReload).not.toHaveBeenCalled();
  });

  it('pre-warms the service worker in the background while deferring reload for an active user', async () => {
    const workboxRegistration = createRegistration('https://app.example.com/service-worker.js');
    vi.mocked(navigator.serviceWorker.getRegistrations).mockResolvedValue([
      workboxRegistration as unknown as ServiceWorkerRegistration,
    ]);
    mockGetLocalStorageItem.mockReturnValue('deploy-001');

    const result = await prepareClientBootstrap({ canReloadForNewVersion: () => false });

    expect(result).toEqual({ status: 'continue', reason: null });
    await vi.waitFor(() => {
      expect(workboxRegistration.update).toHaveBeenCalledTimes(1);
    });
    expect(workboxRegistration.unregister).not.toHaveBeenCalled();
    expect(mockCachesDelete).not.toHaveBeenCalled();
    expect(mockReload).not.toHaveBeenCalled();
  });

  it('skips waiting when background pre-warm finds an installed worker waiting to activate', async () => {
    const waitingWorker = {
      state: 'installed',
      scriptURL: 'https://app.example.com/service-worker.js',
      postMessage: vi.fn(),
    };
    const registration = createRegistration(waitingWorker.scriptURL);
    registration.waiting = waitingWorker;
    vi.mocked(navigator.serviceWorker.getRegistrations).mockResolvedValue([
      registration as unknown as ServiceWorkerRegistration,
    ]);
    mockGetLocalStorageItem.mockReturnValue('deploy-001');

    await prepareClientBootstrap({ canReloadForNewVersion: () => false });

    await vi.waitFor(() => {
      expect(waitingWorker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    });
    expect(registration.update).not.toHaveBeenCalled();
    expect(mockReload).not.toHaveBeenCalled();
  });

  it('applyAvailableAppUpdate reloads immediately without wiping caches when background pre-warm already cached the target shell', async () => {
    const workboxRegistration = createRegistration('https://app.example.com/service-worker.js');
    vi.mocked(navigator.serviceWorker.getRegistrations).mockResolvedValue([
      workboxRegistration as unknown as ServiceWorkerRegistration,
    ]);
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: {
        keys: vi.fn().mockResolvedValue(['workbox-precache-v2-app']),
        open: vi.fn().mockResolvedValue({
          matchAll: vi.fn().mockResolvedValue([
            {
              text: vi
                .fn()
                .mockResolvedValue(
                  '<html><head><meta name="hhr-build-version" content="deploy-002"></head></html>'
                ),
            },
          ]),
        }),
        delete: mockCachesDelete,
      },
    });
    mockGetLocalStorageItem.mockReturnValue('deploy-001');

    const applied = await applyAvailableAppUpdate();

    expect(applied).toBe(true);
    expect(workboxRegistration.update).not.toHaveBeenCalled();
    expect(workboxRegistration.unregister).not.toHaveBeenCalled();
    expect(mockCachesDelete).not.toHaveBeenCalled();
    expect(mockSetLocalStorageItem).toHaveBeenCalledWith('hhr_app_version', 'deploy-002');
    expect(mockReload).toHaveBeenCalledTimes(1);
  });

  it('applyAvailableAppUpdate tears down stale shell after the short manual grace period instead of stalling 30s', async () => {
    vi.useFakeTimers();
    try {
      const installingWorker = Object.assign(new EventTarget(), {
        state: 'installing',
        scriptURL: 'https://app.example.com/service-worker.js',
      });
      const registration = createRegistration(installingWorker.scriptURL);
      registration.installing = installingWorker;
      vi.mocked(navigator.serviceWorker.getRegistrations).mockResolvedValue([
        registration as unknown as ServiceWorkerRegistration,
      ]);
      Object.defineProperty(globalThis, 'caches', {
        configurable: true,
        value: {
          keys: vi
            .fn()
            .mockResolvedValue(['workbox-precache-v2-app', 'pages-v2.4.0', 'fonts-v2.4.0']),
          open: vi.fn().mockResolvedValue({
            matchAll: vi.fn().mockResolvedValue([
              {
                text: vi
                  .fn()
                  .mockResolvedValue(
                    '<html><head><meta name="hhr-build-version" content="deploy-001"></head></html>'
                  ),
              },
            ]),
          }),
          delete: mockCachesDelete,
        },
      });
      mockGetLocalStorageItem.mockReturnValue('deploy-001');

      const pending = applyAvailableAppUpdate();
      await vi.advanceTimersByTimeAsync(2_500);

      await expect(pending).resolves.toBe(true);
      expect(mockCachesDelete).toHaveBeenCalledWith('workbox-precache-v2-app');
      expect(mockCachesDelete).toHaveBeenCalledWith('pages-v2.4.0');
      expect(mockCachesDelete).not.toHaveBeenCalledWith('fonts-v2.4.0');
      expect(registration.unregister).toHaveBeenCalledTimes(1);
      expect(mockReload).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
