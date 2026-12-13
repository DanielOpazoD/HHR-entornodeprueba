import type { addPlugins } from 'workbox-precaching';

type WorkboxPlugin = Parameters<typeof addPlugins>[0][number];

export interface ScriptRevision {
  url: string;
  sha256?: string;
  references?: string[];
}

// Vite can rename a whole chain of unchanged modules when one dependency changes.
// Only the final SHA-256 of the new build can authorize a cache hit.
export const reusePrecachedScript = (manifest: ScriptRevision[]): WorkboxPlugin => {
  let previous: readonly Request[] | undefined;
  return {
    async cachedResponseWillBeUsed({ event, request, cachedResponse, cacheName }) {
      if (cachedResponse || event?.type !== 'install') return cachedResponse;
      const path = new URL(request.url).pathname.slice(1);
      const entry = manifest.find(item => item.url === path);
      if (!entry?.references || !entry.sha256) return;

      try {
        const cache = await caches.open(cacheName);
        previous ??= await cache.keys();
        const stem = request.url.replace(/-[\w-]{8}\.js$/, '');
        // A build may contain several unrelated index-*.js chunks.
        for (const old of previous) {
          if (old.url.replace(/-[\w-]{8}\.js$/, '') !== stem) continue;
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
          const digest = await crypto.subtle.digest('SHA-256', bytes);
          if (btoa(String.fromCharCode(...new Uint8Array(digest))) !== entry.sha256) continue;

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
