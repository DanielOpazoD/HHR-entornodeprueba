import type { addPlugins } from 'workbox-precaching';

type WorkboxPlugin = Parameters<typeof addPlugins>[0][number];

export interface ScriptRevision {
  url: string;
  integrity?: string;
  references?: string[];
}

const stem = (request: Request) => request.url.replace(/-[\w-]{8}\.js$/, '');

const scriptIntegrity = async (bytes: BufferSource) => {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return 'sha256-' + btoa(String.fromCharCode(...new Uint8Array(digest)));
};

const indexPreviousScripts = async (cacheName: string) => {
  const cache = await caches.open(cacheName);
  const scripts = new Map<string, Request[]>();
  for (const key of await cache.keys()) {
    const name = stem(key);
    const group = scripts.get(name);
    if (group) group.push(key);
    else scripts.set(name, [key]);
  }
  return { cache, scripts };
};

// Vite can rename a whole chain of unchanged modules when one dependency changes.
// Only the final SHA-256 of the new build can authorize a cache hit.
export const reusePrecachedScript = (manifest: ScriptRevision[]): WorkboxPlugin => {
  let previous: ReturnType<typeof indexPreviousScripts> | undefined;
  return {
    async cachedResponseWillBeUsed({ event, request, cachedResponse, cacheName }) {
      if (event?.type !== 'install') return cachedResponse;
      const path = new URL(request.url).pathname.slice(1);
      const entry = manifest.find(item => item.url === path);
      if (!entry?.integrity) return cachedResponse;

      try {
        // Workbox checks network responses using integrity, but trusts an existing cache hit.
        if (cachedResponse) {
          const integrity = await scriptIntegrity(await cachedResponse.clone().arrayBuffer());
          return integrity === entry.integrity ? cachedResponse : undefined;
        }
        if (!entry.references?.length) return;
        previous ??= indexPreviousScripts(cacheName).catch(error => {
          previous = undefined;
          throw error;
        });
        const { cache, scripts } = await previous;
        // A build may contain several unrelated index-*.js chunks.
        for (const old of scripts.get(stem(request)) ?? []) {
          const source = await cache.match(old);
          if (!source?.ok) continue;

          const references = entry.references;
          let index = 0;
          const code = (await source.text()).replace(
            /-[\w-]{8}\.js\b/g,
            () => '-' + references[index++] + '.js'
          );
          if (index !== references.length) continue;
          const bytes = new TextEncoder().encode(code);
          if ((await scriptIntegrity(bytes)) !== entry.integrity) continue;

          const response = new Response(bytes, {
            headers: { 'Content-Type': 'text/javascript; charset=utf-8' },
          });
          await cache.put(request, response.clone());
          return response;
        }
      } catch {
        // The regular Workbox install will fetch the original file.
      }
      return;
    },
  };
};
