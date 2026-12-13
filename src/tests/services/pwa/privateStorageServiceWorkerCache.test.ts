// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Runs the real service worker module with real Workbox routing and strategies over an in-memory
 * Cache Storage, to see what a shared computer keeps after someone views their signature.
 */
type Capture = (options: { url: URL; request: Request; sameOrigin: boolean }) => boolean;
const registered = vi.hoisted(
  () => [] as Array<{ capture: Capture; handler: unknown; method?: string }>
);
const mockMatchPrecache = vi.hoisted(() => vi.fn<() => Promise<Response | undefined>>());
vi.mock('workbox-precaching', () => ({
  addPlugins: () => {},
  precacheAndRoute: () => {},
  cleanupOutdatedCaches: () => {},
  matchPrecache: mockMatchPrecache,
}));
vi.mock('workbox-routing', async importOriginal => ({
  ...(await importOriginal<typeof import('workbox-routing')>()),
  registerRoute: (capture: Capture, handler: unknown, method?: string) => {
    registered.push({ capture, handler, method });
  },
  setCatchHandler: () => {},
}));

class MemoryCache {
  readonly entries = new Map<string, Response>();
  private key = (request: RequestInfo | URL) =>
    typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
  async match(request: RequestInfo | URL) {
    return this.entries.get(this.key(request))?.clone();
  }
  async put(request: RequestInfo | URL, response: Response) {
    this.entries.set(this.key(request), response);
  }
  async keys() {
    return [...this.entries.keys()].map(url => new Request(url));
  }
  async delete(request: RequestInfo | URL) {
    return this.entries.delete(this.key(request));
  }
}

class MemoryCacheStorage {
  readonly caches = new Map<string, MemoryCache>();
  async open(name: string) {
    if (!this.caches.has(name)) this.caches.set(name, new MemoryCache());
    return this.caches.get(name)!;
  }
  async keys() {
    return [...this.caches.keys()];
  }
  async delete(name: string) {
    return this.caches.delete(name);
  }
  async has(name: string) {
    return this.caches.has(name);
  }
  async match(request: RequestInfo | URL) {
    for (const cache of this.caches.values()) {
      const hit = await cache.match(request);
      if (hit) return hit;
    }
    return undefined;
  }
  cachedUrls() {
    return [...this.caches.values()].flatMap(cache => [...cache.entries.keys()]);
  }
}

const BUCKET = 'https://firebasestorage.googleapis.com/v0/b/hhr-sintetico.appspot.com/o';
const SIGNATURE_URL = `${BUCKET}/user-signatures%2Fuid-a%2Fsignature?alt=media`;
const EXPORT_URL = `${BUCKET}/censo-diario%2Fexport.pdf?alt=media`;

let cacheStorage: MemoryCacheStorage;
let router: import('workbox-routing').Router;
const scope = self as unknown as Record<string, unknown>;

const fetchThroughWorker = async (
  url: string,
  init?: { mode?: RequestMode; destination?: RequestDestination }
) => {
  const request = new Request(url);
  if (init?.mode) {
    Object.defineProperty(request, 'mode', { configurable: true, value: init.mode });
  }
  if (init?.destination) {
    Object.defineProperty(request, 'destination', { configurable: true, value: init.destination });
  }
  const pending: Promise<unknown>[] = [];
  const event = { request, waitUntil: (promise: Promise<unknown>) => pending.push(promise) };
  const handled = router.handleRequest({
    request,
    event: event as unknown as Parameters<typeof router.handleRequest>[0]['event'],
  });
  // No route: the browser fetches it itself and the worker stores nothing.
  const response = handled ? await handled : await fetch(request);
  await Promise.all(pending);
  return response;
};

describe('service worker and owner-only Storage objects', () => {
  beforeAll(async () => {
    scope.__WB_MANIFEST = [];
    scope.clients = { claim: async () => {} };
    scope.skipWaiting = () => {};
    await import('@/service-worker');
    const { Router, Route } = await import('workbox-routing');
    router = new Router();
    for (const { capture, handler, method } of registered) {
      router.registerRoute(
        new Route(
          capture,
          handler as ConstructorParameters<typeof Route>[1],
          method as ConstructorParameters<typeof Route>[2]
        )
      );
    }
  });

  beforeEach(() => {
    cacheStorage = new MemoryCacheStorage();
    mockMatchPrecache.mockReset();
    mockMatchPrecache.mockResolvedValue(undefined);
    vi.stubGlobal('caches', cacheStorage);
    // Workbox checks for worker event classes that jsdom does not have.
    vi.stubGlobal('FetchEvent', class {});
    vi.stubGlobal('ExtendableEvent', Object);
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response('bytes', { status: 200, headers: { 'Content-Type': 'image/png' } })
      )
    );
  });

  it('never stores any Firebase Storage clinical/private download (signatures, prescriptions, exports)', async () => {
    const prescriptionUrl = `${BUCKET}/prescriptions%2Fhhr%2Frx-1%2Ffull.jpg?alt=media`;
    expect(await (await fetchThroughWorker(SIGNATURE_URL)).text()).toBe('bytes');
    await fetchThroughWorker(prescriptionUrl);
    await fetchThroughWorker(EXPORT_URL);

    expect(cacheStorage.cachedUrls()).toEqual([]);
  });

  it('purges legacy firebase runtime caches and Firebase Storage objects on activate', async () => {
    const firebase = await cacheStorage.open('firebase-v2.4.0');
    await firebase.put(SIGNATURE_URL, new Response('old signature'));
    await firebase.put(EXPORT_URL, new Response('export'));
    const images = await cacheStorage.open('images-v2.4.0');
    await images.put(`${BUCKET}/user-signatures%2Fuid-b%2Fsignature?alt=media`, new Response('b'));
    await images.put('https://example.test/logo.png', new Response('logo'));

    const pending: Promise<unknown>[] = [];
    const activate = Object.assign(new Event('activate'), {
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
    });
    self.dispatchEvent(activate);
    await Promise.all(pending);

    expect(cacheStorage.cachedUrls()).toEqual(['https://example.test/logo.png']);
    expect(await cacheStorage.has('firebase-v2.4.0')).toBe(false);
  });

  it('deletes runtime caches from previous versions on activate while keeping current and precache entries', async () => {
    await (
      await cacheStorage.open('images-v2.3.0')
    ).put('https://example.test/old.png', new Response('old'));
    await (
      await cacheStorage.open('firebase-v2.0.0')
    ).put('https://example.test/old-fb', new Response('old'));
    await (
      await cacheStorage.open('pages-v1.0.0')
    ).put('https://example.test/old-page', new Response('old'));
    await (await cacheStorage.open('offline-v2.3.0')).put('/offline.html', new Response('old'));
    await (
      await cacheStorage.open('images-v2.4.0')
    ).put('https://example.test/current.png', new Response('cur'));
    await (
      await cacheStorage.open('workbox-precache-v2')
    ).put('https://example.test/app.js', new Response('js'));

    const pending: Promise<unknown>[] = [];
    const activate = Object.assign(new Event('activate'), {
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
    });
    self.dispatchEvent(activate);
    await Promise.all(pending);

    expect((await cacheStorage.keys()).sort()).toEqual(['images-v2.4.0', 'workbox-precache-v2']);
  });

  it('serves SPA navigations directly from precached index.html without waiting on network', async () => {
    mockMatchPrecache.mockResolvedValueOnce(
      new Response('<html>precached-shell</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })
    );

    const response = await fetchThroughWorker(`${self.location.origin}/census?date=2026-12-03`, {
      mode: 'navigate',
    });

    expect(await response.text()).toBe('<html>precached-shell</html>');
    expect(mockMatchPrecache).toHaveBeenCalledWith('/index.html');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps /documentos/escanear-demo on NetworkFirst so custom CSP headers stay intact', async () => {
    mockMatchPrecache.mockResolvedValue(
      new Response('<html>precached-shell</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })
    );

    const response = await fetchThroughWorker(`${self.location.origin}/documentos/escanear-demo`, {
      mode: 'navigate',
    });

    expect(await response.text()).toBe('bytes');
    expect(mockMatchPrecache).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('falls back to NetworkFirst when /index.html is absent from precache', async () => {
    mockMatchPrecache.mockResolvedValueOnce(undefined);

    const response = await fetchThroughWorker(`${self.location.origin}/census?date=2026-12-03`, {
      mode: 'navigate',
    });

    expect(await response.text()).toBe('bytes');
    expect(mockMatchPrecache).toHaveBeenCalledWith('/index.html');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('caches same-origin /data/ and /vendor/ static assets in static-assets runtime cache without caching /api/ or /.netlify/ routes', async () => {
    const dataUrl = `${self.location.origin}/data/cie10_spanish.json`;
    const vendorUrl = `${self.location.origin}/vendor/exceljs.bare.min.js`;
    const apiUrl = `${self.location.origin}/api/entrega-turno`;
    const netlifyUrl = `${self.location.origin}/.netlify/functions/clinical-ai`;

    await fetchThroughWorker(dataUrl);
    await fetchThroughWorker(vendorUrl);
    await fetchThroughWorker(apiUrl);
    await fetchThroughWorker(apiUrl, { destination: 'image' });
    await fetchThroughWorker(netlifyUrl, { destination: 'font' });
    await fetchThroughWorker(apiUrl, { mode: 'navigate' });
    await fetchThroughWorker(netlifyUrl);
    await fetchThroughWorker(netlifyUrl, { mode: 'navigate' });

    const staticCache = await cacheStorage.open('static-assets-v2.4.0');
    const storedUrls = [...staticCache.entries.keys()].sort();
    expect(storedUrls).toEqual([dataUrl, vendorUrl].sort());
    expect(cacheStorage.cachedUrls()).not.toContain(apiUrl);
    expect(cacheStorage.cachedUrls()).not.toContain(netlifyUrl);
    expect(await cacheStorage.has('pages-v2.4.0')).toBe(false);
  });
});
