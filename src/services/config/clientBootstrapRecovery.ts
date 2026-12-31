import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import {
  clearAvailableBuildUpdate,
  getAvailableBuildUpdate,
  publishAvailableBuildUpdate,
} from '@/shared/runtime/appBuildUpdateSignal';
import { createScopedLogger } from '@/services/utils/loggerScope';
import {
  POST_DEPLOY_RECENT_RECORD_REFRESH_KEY,
  writePostDeployRecentRecordRefreshMarker,
} from '@/services/config/postDeployRecentRecordRefresh';

const VERSION_KEY = 'hhr_app_version';
const FIREBASE_CONFIG_CACHE_KEY = 'hhr_firebase_config';
export const BOOTSTRAP_RECOVERY_KEY = 'hhr_bootstrap_recovery_v1';
const VERSION_URL = '/version.json';
const VERSION_FETCH_TIMEOUT_MS = 5_000;
const DEFAULT_SW_ACTIVATION_TIMEOUT_MS = 30_000;
const MANUAL_UPDATE_WAIT_MS = 2_500;

export type BootstrapRecoveryReason = 'legacy-sw' | 'version-change' | 'local-dev';
export type ClientBootstrapRecoveryStatus = 'continue' | 'reload';

export interface ClientBootstrapRecoveryResult {
  status: ClientBootstrapRecoveryStatus;
  reason: BootstrapRecoveryReason | null;
}

interface VersionInfo {
  version: string;
  buildDate: string;
}

const bootstrapRecoveryLogger = createScopedLogger('BootstrapRecovery');

const canUseBrowser = (): boolean =>
  typeof window !== 'undefined' &&
  typeof navigator !== 'undefined' &&
  typeof localStorage !== 'undefined' &&
  typeof sessionStorage !== 'undefined';

const isLocalHost = (): boolean => {
  if (!canUseBrowser()) {
    return false;
  }

  return ['localhost', '127.0.0.1', '0.0.0.0'].includes(window.location.hostname);
};

const readRecoveryAttempt = (): BootstrapRecoveryReason | null => {
  if (!canUseBrowser()) {
    return null;
  }

  try {
    const raw = sessionStorage.getItem(BOOTSTRAP_RECOVERY_KEY);
    return raw === 'legacy-sw' || raw === 'version-change' ? raw : null;
  } catch {
    return null;
  }
};

const writeRecoveryAttempt = (reason: BootstrapRecoveryReason): void => {
  if (!canUseBrowser()) {
    return;
  }

  try {
    sessionStorage.setItem(BOOTSTRAP_RECOVERY_KEY, reason);
  } catch {
    // Ignore storage access failures in restricted browser contexts.
  }
};

const clearRecoveryAttempt = (): void => {
  if (!canUseBrowser()) {
    return;
  }

  try {
    sessionStorage.removeItem(BOOTSTRAP_RECOVERY_KEY);
  } catch {
    // Ignore storage access failures in restricted browser contexts.
  }
};

const isJsonResponse = (contentType: string | null): boolean =>
  typeof contentType === 'string' && contentType.toLowerCase().includes('application/json');

const getRegistrationScriptUrls = (registration: ServiceWorkerRegistration): string[] =>
  [registration.active, registration.waiting, registration.installing]
    .map(worker => String(worker?.scriptURL || ''))
    .filter(Boolean);

const isLegacyServiceWorkerRegistration = (registration: ServiceWorkerRegistration): boolean =>
  getRegistrationScriptUrls(registration).some(scriptUrl => scriptUrl.endsWith('/sw.js'));

const getServiceWorkerRegistrations = async (): Promise<readonly ServiceWorkerRegistration[]> => {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return [];
  }

  return Array.from(await navigator.serviceWorker.getRegistrations());
};

const unregisterServiceWorkers = async (
  predicate: (registration: ServiceWorkerRegistration) => boolean
): Promise<number> => {
  const registrations = await getServiceWorkerRegistrations();
  const targets = registrations.filter(predicate);
  if (targets.length === 0) {
    return 0;
  }

  await Promise.all(targets.map(registration => registration.unregister()));
  return targets.length;
};

const STALE_APP_SHELL_CACHE_PREFIXES = ['workbox-precache', 'pages-'] as const;

const extractBuildVersionFromHtml = (html: string): string | null => {
  const match =
    html.match(/<meta\s+[^>]*name=["']hhr-build-version["'][^>]*content=["']([^"']+)["']/i) ??
    html.match(/<meta\s+[^>]*content=["']([^"']+)["'][^>]*name=["']hhr-build-version["']/i);
  return match?.[1]?.trim() || null;
};

const readPrecachedIndexResponses = async (cache: Cache): Promise<Response[]> => {
  if (typeof cache.matchAll === 'function') {
    const matches = await cache.matchAll('/index.html', { ignoreSearch: true });
    return Array.from(matches);
  }
  const single = await cache.match('/index.html', { ignoreSearch: true });
  return single ? [single] : [];
};

const inspectPrecachedAppShell = async (
  expectedVersion?: string
): Promise<{ hasMatch: boolean; hasStale: boolean }> => {
  if (
    !expectedVersion ||
    typeof caches === 'undefined' ||
    typeof caches.keys !== 'function' ||
    typeof caches.open !== 'function'
  ) {
    return { hasMatch: false, hasStale: false };
  }

  let hasMatch = false;
  let hasStale = false;
  try {
    const cacheNames = await caches.keys();
    const precacheNames = cacheNames.filter(name => name.startsWith('workbox-precache'));
    for (const cacheName of precacheNames) {
      const cache = await caches.open(cacheName);
      const responses = await readPrecachedIndexResponses(cache);
      for (const cached of responses) {
        const cachedVersion = extractBuildVersionFromHtml(await cached.text());
        if (!cachedVersion) continue;
        if (cachedVersion === expectedVersion) {
          hasMatch = true;
        } else {
          hasStale = true;
        }
      }
    }
  } catch {
    return { hasMatch: false, hasStale: false };
  }
  return { hasMatch, hasStale };
};

const isPrecachedAppShellStale = async (expectedVersion?: string): Promise<boolean> =>
  (await inspectPrecachedAppShell(expectedVersion)).hasStale;

const isPrecachedAppShellReady = async (expectedVersion?: string): Promise<boolean> => {
  if (!expectedVersion) {
    return false;
  }
  const { hasMatch, hasStale } = await inspectPrecachedAppShell(expectedVersion);
  if (!hasMatch || hasStale) {
    return false;
  }
  try {
    const registrations = await getServiceWorkerRegistrations();
    return registrations.every(
      registration =>
        !isLegacyServiceWorkerRegistration(registration) &&
        !registration.installing &&
        !registration.waiting
    );
  } catch {
    return false;
  }
};

const clearAppShellCaches = async (): Promise<void> => {
  if (typeof caches === 'undefined' || typeof caches.keys !== 'function') {
    return;
  }

  const cacheNames = await caches.keys();
  await Promise.all(
    cacheNames
      .filter(name => STALE_APP_SHELL_CACHE_PREFIXES.some(prefix => name.startsWith(prefix)))
      .map(cacheName => caches.delete(cacheName))
  );
};

const waitForServiceWorkerActivation = (
  worker: ServiceWorker,
  timeoutMs = DEFAULT_SW_ACTIVATION_TIMEOUT_MS
): Promise<boolean> => {
  if (!worker.state || worker.state === 'activated') return Promise.resolve(true);
  if (worker.state === 'redundant') return Promise.resolve(false);
  if (worker.state === 'installed' && typeof worker.postMessage === 'function') {
    worker.postMessage({ type: 'SKIP_WAITING' });
  }
  if (
    typeof worker.addEventListener !== 'function' ||
    typeof worker.removeEventListener !== 'function'
  ) {
    return Promise.resolve(false);
  }
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timeout);
      worker.removeEventListener('statechange', check);
      resolve(worker.state === 'activated');
    };
    const check = () => {
      if (worker.state === 'installed' && typeof worker.postMessage === 'function') {
        worker.postMessage({ type: 'SKIP_WAITING' });
      }
      if (worker.state === 'activated' || worker.state === 'redundant') finish();
    };
    const timeout = setTimeout(finish, Math.max(0, timeoutMs));
    worker.addEventListener('statechange', check);
    check();
  });
};

const raceWithDeadline = async <T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<{ timedOut: false; value: T } | { timedOut: true }> => {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const settledPromise = promise.then(
    value => ({ timedOut: false as const, value }),
    error => ({ timedOut: false as const, error })
  );
  try {
    const outcome = await Promise.race([
      settledPromise,
      new Promise<{ timedOut: true }>(resolve => {
        timeoutId = setTimeout(() => resolve({ timedOut: true }), Math.max(0, timeoutMs));
      }),
    ]);
    if (!outcome.timedOut && 'error' in outcome) {
      throw outcome.error;
    }
    return outcome;
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
};

// update() can finish before Workbox has precached the new HTML. Reloading
// during installation would let the previous worker serve the old shell again.
// Never treat the pre-existing `registration.active` worker as the newly updated one.
const updateAppShell = async (
  registration: ServiceWorkerRegistration,
  waitTimeoutMs = DEFAULT_SW_ACTIVATION_TIMEOUT_MS
): Promise<boolean> => {
  const startedAt = Date.now();
  const previousActive = registration.active ?? null;
  let discoveredWorker: ServiceWorker | null = null;
  const canListen =
    typeof registration.addEventListener === 'function' &&
    typeof registration.removeEventListener === 'function';
  const onUpdateFound = () => {
    discoveredWorker = registration.installing ?? null;
  };
  if (canListen) {
    registration.addEventListener('updatefound', onUpdateFound);
  }
  try {
    if (waitTimeoutMs < DEFAULT_SW_ACTIVATION_TIMEOUT_MS) {
      const updateOutcome = await raceWithDeadline(registration.update(), waitTimeoutMs);
      if (updateOutcome.timedOut) {
        return false;
      }
    } else {
      await registration.update();
    }
  } finally {
    if (canListen) {
      registration.removeEventListener('updatefound', onUpdateFound);
    }
  }
  const candidate = registration.installing ?? registration.waiting ?? discoveredWorker;
  const nextWorker =
    candidate && candidate !== previousActive
      ? candidate
      : registration.active && registration.active !== previousActive
        ? registration.active
        : null;
  if (!nextWorker) return true;
  const remainingMs = Math.max(0, waitTimeoutMs - (Date.now() - startedAt));
  return waitForServiceWorkerActivation(nextWorker, remainingMs);
};

let pendingBackgroundSwUpdate: Promise<void> | null = null;

// Quietly start downloading the new SW while an active user keeps working, so the
// updated shell is already precached when they click «Actualizar» or refresh.
const triggerBackgroundServiceWorkerUpdate = (): void => {
  if (
    pendingBackgroundSwUpdate ||
    !canUseBrowser() ||
    navigator.onLine === false ||
    !('serviceWorker' in navigator)
  ) {
    return;
  }

  const task = (async () => {
    try {
      const registrations = await getServiceWorkerRegistrations();
      await Promise.all(
        registrations
          .filter(registration => !isLegacyServiceWorkerRegistration(registration))
          .map(async registration => {
            if (
              registration.waiting?.state === 'installed' &&
              typeof registration.waiting.postMessage === 'function'
            ) {
              registration.waiting.postMessage({ type: 'SKIP_WAITING' });
              return;
            }
            if (registration.installing) {
              return;
            }
            if (typeof registration.update === 'function') {
              await registration.update();
            }
          })
      );
    } catch (error) {
      bootstrapRecoveryLogger.warn('Background service worker pre-warm skipped', error);
    }
  })();

  pendingBackgroundSwUpdate = task;
  const release = () => {
    if (pendingBackgroundSwUpdate === task) {
      pendingBackgroundSwUpdate = null;
    }
  };
  void task.then(release, release);
};

const updateRegisteredServiceWorkers = async (
  expectedVersion?: string,
  {
    forceTeardownOnFailure = false,
    canTeardown = () => true,
    waitTimeoutMs = DEFAULT_SW_ACTIVATION_TIMEOUT_MS,
  }: {
    forceTeardownOnFailure?: boolean;
    canTeardown?: () => boolean;
    waitTimeoutMs?: number;
  } = {}
): Promise<boolean> => {
  try {
    const registrations = await getServiceWorkerRegistrations();
    const ready = await Promise.all(
      registrations.map(registration => updateAppShell(registration, waitTimeoutMs))
    );
    const allReady = ready.every(Boolean);
    if (allReady && !(await isPrecachedAppShellStale(expectedVersion))) {
      return true;
    }
    if (allReady || forceTeardownOnFailure) {
      if (!canTeardown()) {
        return false;
      }
      bootstrapRecoveryLogger.warn(
        'Precached app shell remained stale after service worker update; clearing stale shell'
      );
      await clearAppShellCaches();
      await unregisterServiceWorkers(() => true);
      return true;
    }
    return false;
  } catch (error) {
    bootstrapRecoveryLogger.warn('Service worker delta update check skipped', error);
    if (forceTeardownOnFailure && canTeardown()) {
      await clearAppShellCaches().catch(() => undefined);
      await unregisterServiceWorkers(() => true).catch(() => undefined);
      return true;
    }
    return false;
  }
};

const clearBrowserCaches = async (): Promise<void> => {
  if (typeof caches === 'undefined') {
    return;
  }

  const cacheNames = await caches.keys();
  await Promise.all(cacheNames.map(cacheName => caches.delete(cacheName)));
};

const clearBootstrapRuntimeCache = (): void => {
  if (!canUseBrowser()) {
    return;
  }

  try {
    localStorage.removeItem(FIREBASE_CONFIG_CACHE_KEY);
  } catch {
    // Ignore storage access failures in restricted browser contexts.
  }
};

const fetchVersionInfo = async (): Promise<VersionInfo | null> => {
  if (typeof fetch === 'undefined') {
    return null;
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
  const timeoutId = controller
    ? setTimeout(() => controller.abort(), VERSION_FETCH_TIMEOUT_MS)
    : undefined;

  try {
    const response = await fetch(`${VERSION_URL}?t=${Date.now()}`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' },
      ...(controller ? { signal: controller.signal } : {}),
    });

    if (!response.ok) {
      bootstrapRecoveryLogger.warn('version.json not available during bootstrap', {
        status: response.status,
      });
      return null;
    }

    if (!isJsonResponse(response.headers.get('content-type'))) {
      return null;
    }

    const versionInfo = (await response.json()) as Partial<VersionInfo>;
    if (!String(versionInfo.version || '').trim()) {
      return null;
    }

    return {
      version: String(versionInfo.version),
      buildDate: String(versionInfo.buildDate || ''),
    };
  } catch (error) {
    bootstrapRecoveryLogger.warn('Failed to fetch version.json during bootstrap', error);
    return null;
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
};

const readHtmlVersion = (): string | undefined =>
  document.querySelector<HTMLMetaElement>('meta[name="hhr-build-version"]')?.content.trim();

const performRecoveryReload = async (
  reason: BootstrapRecoveryReason,
  {
    canReload = () => true,
    beforeReload,
    expectedVersion,
  }: { canReload?: () => boolean; beforeReload?: () => void; expectedVersion?: string } = {}
): Promise<ClientBootstrapRecoveryResult> => {
  // Normal deploy rollouts keep Workbox precache intact so high-RTT clients (Rapa Nui)
  // download only changed chunks instead of re-fetching ~3 MB on every release.
  // Destructive cache + SW teardown stays reserved for legacy /sw.js recovery or a proven stale shell.
  if (reason === 'version-change') {
    if (!(await updateRegisteredServiceWorkers(expectedVersion, { canTeardown: canReload }))) {
      return { status: 'continue', reason: null };
    }
  } else {
    await clearBrowserCaches();
    await unregisterServiceWorkers(() => true);
  }
  // The cleanup does not disturb the running page; only the reload does. Asked last, so a person
  // who started working during the cleanup is not interrupted and nothing is recorded as adopted.
  if (!canReload()) {
    return {
      status: 'continue',
      reason: null,
    };
  }
  clearBootstrapRuntimeCache();
  beforeReload?.();
  writeRecoveryAttempt(reason);
  defaultBrowserWindowRuntime.reload();
  return {
    status: 'reload',
    reason,
  };
};

export interface ClientBootstrapRecoveryOptions {
  /**
   * Asked right before a version reload, after `version.json` answered. A runtime check passes it
   * so a person who resumed work meanwhile is not interrupted; the stored version is left as is,
   * so the next check tries again. Startup omits it: nothing is in progress yet.
   */
  canReloadForNewVersion?: () => boolean;
  /**
   * Initial page boot runs only the local legacy `/sw.js` check before mounting React and runs
   * `version.json` in the background, avoiding a blocking `no-store` round-trip on every refresh.
   */
  deferVersionCheck?: boolean;
  /**
   * Optional deduplication window (ms): if a prior startup check already confirmed a matching
   * server `/version.json` within this window, skip issuing a duplicate network probe.
   * Never suppresses checks after offline failures or deferred version mismatches.
   */
  minRevalidateIntervalMs?: number;
}

const DEFERRED_STARTUP_INTERACTION_EVENTS = ['pointerdown', 'keydown', 'input', 'submit'] as const;

let pendingVersionCheck: Promise<ClientBootstrapRecoveryResult> | null = null;
let lastConfirmedVersionCheckAt = 0;

const runVersionRecoveryCheck = async ({
  canReloadForNewVersion = () => true,
  legacyWorkerCount,
  recoveryAttempt,
}: {
  canReloadForNewVersion?: () => boolean;
  legacyWorkerCount: number;
  recoveryAttempt: BootstrapRecoveryReason | null;
}): Promise<ClientBootstrapRecoveryResult> => {
  const serverVersion = await fetchVersionInfo();
  const stored = defaultBrowserWindowRuntime.getLocalStorageItem(VERSION_KEY);
  const html = readHtmlVersion();
  if (!serverVersion) {
    // Offline HTML is a fallback for a first visit, never proof of a newer deploy.
    if (!stored && html) defaultBrowserWindowRuntime.setLocalStorageItem(VERSION_KEY, html);
    if (legacyWorkerCount === 0) {
      clearRecoveryAttempt();
    }
    return {
      status: 'continue',
      reason: null,
    };
  }

  // When this document already carries the server's build version, adopt it without reloading
  // even if localStorage still holds an older version from a previous visit.
  if (html && html === serverVersion.version) {
    if (stored !== serverVersion.version) {
      defaultBrowserWindowRuntime.setLocalStorageItem(VERSION_KEY, serverVersion.version);
      if (stored) {
        writePostDeployRecentRecordRefreshMarker({
          fromVersion: stored,
          toVersion: serverVersion.version,
        });
      }
    }
    clearAvailableBuildUpdate();
    lastConfirmedVersionCheckAt = Date.now();
    clearRecoveryAttempt();
    return {
      status: 'continue',
      reason: null,
    };
  }

  // Another tab may have adopted this release while this tab still runs the old HTML.
  const localVersion = html && html !== serverVersion.version ? html : stored;
  if (!localVersion) {
    defaultBrowserWindowRuntime.setLocalStorageItem(VERSION_KEY, serverVersion.version);
    clearAvailableBuildUpdate();
    lastConfirmedVersionCheckAt = Date.now();
    clearRecoveryAttempt();
    return {
      status: 'continue',
      reason: null,
    };
  }

  if (localVersion !== serverVersion.version) {
    lastConfirmedVersionCheckAt = 0;
    publishAvailableBuildUpdate({
      localVersion,
      serverVersion: serverVersion.version,
      buildDate: serverVersion.buildDate,
      reason: 'new-version',
    });
    if (!canReloadForNewVersion()) {
      triggerBackgroundServiceWorkerUpdate();
      return {
        status: 'continue',
        reason: null,
      };
    }
    bootstrapRecoveryLogger.warn('Detected deploy version mismatch during bootstrap', {
      localVersion,
      serverVersion: serverVersion.version,
    });

    const adoptServerVersion = () => {
      defaultBrowserWindowRuntime.setLocalStorageItem(VERSION_KEY, serverVersion.version);
      writePostDeployRecentRecordRefreshMarker({
        fromVersion: localVersion,
        toVersion: serverVersion.version,
      });
    };
    if (recoveryAttempt !== 'version-change') {
      return performRecoveryReload('version-change', {
        canReload: canReloadForNewVersion,
        beforeReload: adoptServerVersion,
        expectedVersion: serverVersion.version,
      });
    }
    // An earlier automatic reload still served the old HTML; never hide the mismatch by
    // overwriting localStorage. Keep the non-blocking update alert visible instead.
    if (html && html !== serverVersion.version) {
      clearRecoveryAttempt();
      triggerBackgroundServiceWorkerUpdate();
      return {
        status: 'continue',
        reason: null,
      };
    }
    adoptServerVersion();
  }

  clearAvailableBuildUpdate();
  lastConfirmedVersionCheckAt = Date.now();
  clearRecoveryAttempt();
  return {
    status: 'continue',
    reason: null,
  };
};

const runSharedVersionRecoveryCheck = (params: {
  canReloadForNewVersion?: () => boolean;
  legacyWorkerCount: number;
  recoveryAttempt: BootstrapRecoveryReason | null;
}): Promise<ClientBootstrapRecoveryResult> => {
  if (pendingVersionCheck) return pendingVersionCheck;
  const check = runVersionRecoveryCheck(params);
  pendingVersionCheck = check;
  const release = () => {
    if (pendingVersionCheck === check) pendingVersionCheck = null;
  };
  void check.then(release, release);
  return check;
};

const scheduleDeferredStartupVersionCheck = ({
  canReloadForNewVersion = () => true,
  legacyWorkerCount,
  recoveryAttempt,
}: {
  canReloadForNewVersion?: () => boolean;
  legacyWorkerCount: number;
  recoveryAttempt: BootstrapRecoveryReason | null;
}): void => {
  let userInteracted = false;
  const onInteraction = () => {
    userInteracted = true;
  };
  const listenerOptions = { capture: true, passive: true } as const;
  const canAttachWindowListeners =
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function' &&
    typeof window.removeEventListener === 'function';

  if (canAttachWindowListeners) {
    DEFERRED_STARTUP_INTERACTION_EVENTS.forEach(eventName =>
      window.addEventListener(eventName, onInteraction, listenerOptions)
    );
  }

  const detach = () => {
    if (!canAttachWindowListeners) return;
    DEFERRED_STARTUP_INTERACTION_EVENTS.forEach(eventName =>
      window.removeEventListener(eventName, onInteraction, listenerOptions)
    );
  };

  void runSharedVersionRecoveryCheck({
    canReloadForNewVersion: () => !userInteracted && canReloadForNewVersion(),
    legacyWorkerCount,
    recoveryAttempt,
  })
    .catch(error => {
      bootstrapRecoveryLogger.warn('Deferred startup version check failed', error);
    })
    .finally(detach);
};

const runClientBootstrapRecovery = async ({
  canReloadForNewVersion = () => true,
  deferVersionCheck = false,
  minRevalidateIntervalMs,
}: ClientBootstrapRecoveryOptions = {}): Promise<ClientBootstrapRecoveryResult> => {
  if (!canUseBrowser()) {
    return {
      status: 'continue',
      reason: null,
    };
  }

  if (isLocalHost()) {
    // Vite dev disables the PWA. A built preview can already be installing its offline worker.
    const shouldRemove = import.meta.env.DEV ? () => true : isLegacyServiceWorkerRegistration;
    void unregisterServiceWorkers(shouldRemove).catch(error => {
      bootstrapRecoveryLogger.warn('Local service worker cleanup failed during bootstrap', error);
    });
    clearRecoveryAttempt();
    return {
      status: 'continue',
      reason: 'local-dev',
    };
  }

  const recoveryAttempt = readRecoveryAttempt();
  const legacyWorkerCount = await unregisterServiceWorkers(isLegacyServiceWorkerRegistration);

  if (legacyWorkerCount > 0) {
    bootstrapRecoveryLogger.warn('Removed legacy service worker registrations', {
      registrations: legacyWorkerCount,
    });

    if (recoveryAttempt !== 'legacy-sw') {
      return performRecoveryReload('legacy-sw');
    }
  }

  if (deferVersionCheck) {
    scheduleDeferredStartupVersionCheck({
      canReloadForNewVersion,
      legacyWorkerCount,
      recoveryAttempt,
    });
    return {
      status: 'continue',
      reason: null,
    };
  }

  if (
    !pendingVersionCheck &&
    typeof minRevalidateIntervalMs === 'number' &&
    minRevalidateIntervalMs > 0 &&
    lastConfirmedVersionCheckAt > 0 &&
    Date.now() - lastConfirmedVersionCheckAt < minRevalidateIntervalMs
  ) {
    return {
      status: 'continue',
      reason: null,
    };
  }

  return runSharedVersionRecoveryCheck({
    canReloadForNewVersion,
    legacyWorkerCount,
    recoveryAttempt,
  });
};

let pendingRecovery: Promise<ClientBootstrapRecoveryResult> | null = null;

export const prepareClientBootstrap = (
  options?: ClientBootstrapRecoveryOptions
): Promise<ClientBootstrapRecoveryResult> => {
  if (pendingRecovery) return pendingRecovery;
  const recovery = runClientBootstrapRecovery(options);
  pendingRecovery = recovery;
  const release = () => {
    if (pendingRecovery === recovery) pendingRecovery = null;
  };
  void recovery.then(release, release);
  return recovery;
};

export const applyAvailableAppUpdate = async (): Promise<boolean> => {
  if (!canUseBrowser() || navigator.onLine === false) {
    return false;
  }

  const currentSignal = getAvailableBuildUpdate();
  const fetchedVersion = isLocalHost() ? null : await fetchVersionInfo();
  const targetVersion = fetchedVersion?.version ?? currentSignal?.serverVersion ?? undefined;
  const localVersion =
    readHtmlVersion() ??
    currentSignal?.localVersion ??
    defaultBrowserWindowRuntime.getLocalStorageItem(VERSION_KEY);

  if (!isLocalHost()) {
    if (targetVersion && (await isPrecachedAppShellReady(targetVersion))) {
      // Background SW pre-warming already installed the target app shell; reload immediately.
    } else if (targetVersion) {
      await updateRegisteredServiceWorkers(targetVersion, {
        forceTeardownOnFailure: true,
        waitTimeoutMs: MANUAL_UPDATE_WAIT_MS,
      });
    } else {
      await clearAppShellCaches().catch(() => undefined);
      await unregisterServiceWorkers(() => true).catch(() => undefined);
    }
  }

  clearBootstrapRuntimeCache();
  clearRecoveryAttempt();
  if (targetVersion) {
    defaultBrowserWindowRuntime.setLocalStorageItem(VERSION_KEY, targetVersion);
    if (localVersion && localVersion !== targetVersion) {
      writePostDeployRecentRecordRefreshMarker({
        fromVersion: localVersion,
        toVersion: targetVersion,
      });
    }
  }
  defaultBrowserWindowRuntime.reload();
  return true;
};

export const getClientBootstrapRecoveryConstants = () => ({
  bootstrapRecoveryKey: BOOTSTRAP_RECOVERY_KEY,
  firebaseConfigCacheKey: FIREBASE_CONFIG_CACHE_KEY,
  postDeployRecentRecordRefreshKey: POST_DEPLOY_RECENT_RECORD_REFRESH_KEY,
  versionKey: VERSION_KEY,
});
