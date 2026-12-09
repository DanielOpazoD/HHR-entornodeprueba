/**
 * Advanced Service Worker for HHR Hospital Tracker
 * This file is processed by VitePWA using the 'injectManifest' strategy.
 */

import { precacheAndRoute, cleanupOutdatedCaches, matchPrecache } from 'workbox-precaching';
import { registerRoute, setCatchHandler } from 'workbox-routing';
import { CacheFirst, NetworkFirst, NetworkOnly, StaleWhileRevalidate } from 'workbox-strategies';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import { ExpirationPlugin } from 'workbox-expiration';
import { createScopedLogger } from '@/services/utils/loggerScope';
import {
  APP_SHELL_PRECACHE_URL,
  isAppShellPrecacheNavigation,
} from '@/services/pwa/appShellNavigationPolicy';
import {
  isPrivateStorageObjectUrl,
  purgePrivateStorageObjectsFromCaches,
} from '@/services/pwa/privateStorageObjectCache';

// Define proper types for Service Worker variables and events
interface WBManifestEntry {
  url: string;
  revision: string | null;
}

interface ExtendableEvent extends Event {
  waitUntil(fn: Promise<unknown>): void;
}

interface FetchEvent extends ExtendableEvent {
  request: Request;
  respondWith(response: Promise<Response> | Response): void;
  preloadResponse: Promise<Response | undefined>;
}

interface ExtendableMessageEvent extends ExtendableEvent {
  data: unknown;
  source: Client | ServiceWorker | MessagePort | null;
  ports: readonly MessagePort[];
}

interface Client {
  url: string;
  type: ClientType;
  id: string;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

type ClientType = 'window' | 'worker' | 'sharedworker' | 'all';

interface Clients {
  get(id: string): Promise<Client | undefined>;
  matchAll(options?: ClientMatchAllOptions): Promise<Client[]>;
  openWindow(url: string): Promise<Client | null>;
  claim(): Promise<void>;
}

interface ClientMatchAllOptions {
  includeUncontrolled?: boolean;
  type?: ClientType;
}

interface ServiceWorkerGlobalScope extends EventTarget {
  readonly clients: Clients;
  readonly location: { origin: string };
  skipWaiting(): void;
}

// Declare self for injection point
declare let self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<WBManifestEntry>;
};

// VitePWA will inject the manifest here - MUST use self.__WB_MANIFEST literal
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

const CACHE_VERSION = 'v2.4.0';
const OFFLINE_PAGE = '/offline.html';
const RUNTIME_CACHE_PREFIXES = [
  'images-',
  'fonts-',
  'static-assets-',
  'firebase-',
  'pages-',
  'offline-',
] as const;
const ONE_DAY_SECONDS = 24 * 60 * 60;
const serviceWorkerLogger = createScopedLogger('ServiceWorker');

const cleanupOutdatedRuntimeCaches = async (cacheStorage: CacheStorage): Promise<void> => {
  const currentSuffix = `-${CACHE_VERSION}`;
  const cacheNames = await cacheStorage.keys();
  await Promise.all(
    cacheNames
      .filter(
        name =>
          RUNTIME_CACHE_PREFIXES.some(prefix => name.startsWith(prefix)) &&
          !name.endsWith(currentSuffix)
      )
      .map(name => cacheStorage.delete(name))
  );
};

const isClientsClaimRaceError = (error: unknown): boolean => {
  const message = String(error);
  return (
    message.includes('Only the active worker can claim clients') ||
    message.includes('InvalidStateError')
  );
};

// ============================================
// CACHING STRATEGIES
// ============================================

// Hashed JS/CSS assets are already served by precacheAndRoute above.
// A separate StaleWhileRevalidate route was removed because it created a
// shadow cache that could serve stale versioned files after a new deploy,
// causing load-order crashes (e.g. vendor-react missing → createContext error).

// Images - Cache First
registerRoute(
  ({ url, request }) => url.origin === self.location.origin && request.destination === 'image',
  new CacheFirst({
    cacheName: `images-${CACHE_VERSION}`,
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({
        maxEntries: 60,
        maxAgeSeconds: 30 * ONE_DAY_SECONDS,
        purgeOnQuotaError: true,
      }),
    ],
  })
);

// Fonts - Cache First (same-origin .woff2 faces survive offline reloads on high-RTT links)
registerRoute(
  ({ url, request }) => url.origin === self.location.origin && request.destination === 'font',
  new CacheFirst({
    cacheName: `fonts-${CACHE_VERSION}`,
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({
        maxEntries: 20,
        maxAgeSeconds: 365 * ONE_DAY_SECONDS,
        purgeOnQuotaError: true,
      }),
    ],
  })
);

// Public static reference data and vendor runtime assets (/data/cie10_spanish.json,
// /vendor/exceljs.bare.min.js): kept out of install-time precache to protect first load,
// then cached on first use with StaleWhileRevalidate so reloads avoid re-downloading
// hundreds of KB over high-RTT links. Never matches APIs or private Storage objects.
registerRoute(
  ({ url, request }) =>
    url.origin === self.location.origin &&
    request.method === 'GET' &&
    (url.pathname.startsWith('/data/') || url.pathname.startsWith('/vendor/')),
  new StaleWhileRevalidate({
    cacheName: `static-assets-${CACHE_VERSION}`,
    plugins: [
      new CacheableResponsePlugin({ statuses: [200] }),
      new ExpirationPlugin({
        maxEntries: 20,
        maxAgeSeconds: 30 * ONE_DAY_SECONDS,
        purgeOnQuotaError: true,
      }),
    ],
  })
);

// Firebase Realtime Database (if ever used) - Network First; Firebase Storage objects
// (prescriptions, attachments, exports, signatures) are excluded via isPrivateStorageObjectUrl
// so PHI never enters Cache Storage on a shared hospital workstation.
registerRoute(
  ({ url }) => {
    const isFirebaseDataOrigin = url.origin.includes('firebaseio.com');
    const isAuthOrigin =
      url.hostname.includes('identitytoolkit.googleapis.com') ||
      url.hostname.includes('securetoken.googleapis.com') ||
      url.hostname.includes('apis.google.com') ||
      url.hostname.includes('accounts.google.com');

    return isFirebaseDataOrigin && !isAuthOrigin && !isPrivateStorageObjectUrl(url);
  },
  new NetworkFirst({
    cacheName: `firebase-${CACHE_VERSION}`,
    networkTimeoutSeconds: 10,
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({
        maxEntries: 50,
        maxAgeSeconds: ONE_DAY_SECONDS,
        purgeOnQuotaError: true,
      }),
    ],
  })
);

registerRoute(
  ({ url, request }) => url.pathname.startsWith('/api/') && request.method === 'POST',
  new NetworkOnly(),
  'POST'
);

const navigationNetworkFirst = new NetworkFirst({
  cacheName: `pages-${CACHE_VERSION}`,
  networkTimeoutSeconds: 5,
  plugins: [
    new CacheableResponsePlugin({ statuses: [0, 200] }),
    new ExpirationPlugin({
      maxEntries: 20,
      maxAgeSeconds: 7 * ONE_DAY_SECONDS,
      purgeOnQuotaError: true,
    }),
  ],
});

// SPA App Shell navigations: serve the revision-locked precached index.html immediately
// (~10-25 ms vs ~500 ms network TTFB on high-RTT links). Because index.html is precached
// atomically with this worker's hashed assets, chunk versions always stay consistent while
// background SW update checks and deferred /version.json reconciliation handle new deploys.
registerRoute(
  ({ url, request }) => isAppShellPrecacheNavigation(url, request, self.location.origin),
  async options => {
    const cachedShell = await matchPrecache(APP_SHELL_PRECACHE_URL);
    if (cachedShell) {
      return cachedShell;
    }
    return navigationNetworkFirst.handle(options);
  }
);

// Remaining navigations (e.g. /documentos/escanear-demo* with custom CSP, static HTML) stay Network First.
registerRoute(({ request }) => request.mode === 'navigate', navigationNetworkFirst);

// Fallback for navigation failures
setCatchHandler(async ({ event }) => {
  const fetchEvent = event as FetchEvent;
  if (fetchEvent.request.mode === 'navigate') {
    const cache = await caches.open(`offline-${CACHE_VERSION}`);
    return (await cache.match(OFFLINE_PAGE)) || Response.error();
  }
  return Response.error();
});

// ============================================
// EVENT LISTENERS
// ============================================

self.addEventListener('install', (event: Event) => {
  const extendableEvent = event as ExtendableEvent;
  extendableEvent.waitUntil(
    caches.open(`offline-${CACHE_VERSION}`).then(cache => cache.add(OFFLINE_PAGE))
  );
  // Force immediate activation to replace stale cached chunks.
  // This ensures users get the latest build without waiting for all tabs to close.
  self.skipWaiting();
});

self.addEventListener('activate', (event: Event) => {
  const extendableEvent = event as ExtendableEvent;
  extendableEvent.waitUntil(
    Promise.all([
      self.clients.claim().catch(error => {
        // During aggressive worker replacement, claim can race before the worker becomes active.
        if (isClientsClaimRaceError(error)) {
          serviceWorkerLogger.info('clients.claim deferred until active worker takes control');
          return;
        }
        serviceWorkerLogger.warn('clients.claim skipped', error);
      }),
      // Earlier workers cached owner-only objects; drop those copies.
      purgePrivateStorageObjectsFromCaches(caches).catch(error => {
        serviceWorkerLogger.warn('private storage cache purge skipped', error);
      }),
      // Drop runtime caches belonging to previous CACHE_VERSION releases.
      cleanupOutdatedRuntimeCaches(caches).catch(error => {
        serviceWorkerLogger.warn('outdated runtime cache cleanup skipped', error);
      }),
    ])
  );
});

self.addEventListener('message', (event: Event) => {
  const messageEvent = event as ExtendableMessageEvent;
  if (
    messageEvent.data &&
    typeof messageEvent.data === 'object' &&
    'type' in messageEvent.data &&
    messageEvent.data.type === 'SKIP_WAITING'
  ) {
    self.skipWaiting();
  }
});
