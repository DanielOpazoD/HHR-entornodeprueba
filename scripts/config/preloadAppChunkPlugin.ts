import type { HtmlTagDescriptor, Plugin } from 'vite';

const PRELOAD_CHUNK_NAMES = ['App', 'vendor-firebase-core'] as const;

/**
 * Injects `<link rel="modulepreload">` for the dynamically-imported `App-*.js` chunk
 * and its core Firebase runtime chunk (`vendor-firebase-core-*.js`) into the built
 * `dist/index.html` so high-RTT browsers (Rapa Nui) fetch them in parallel with
 * `index-*.js` and `app-bootstrap-*.js` instead of paying serial round-trips after boot.
 */
export const preloadAppChunkPlugin = (): Plugin => ({
  name: 'preload-app-chunk',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler(html, ctx) {
      const bundle = ctx.bundle;
      if (!bundle) return html;

      const tags: HtmlTagDescriptor[] = [];
      for (const chunkName of PRELOAD_CHUNK_NAMES) {
        const chunk = Object.values(bundle).find(
          item => item.type === 'chunk' && item.name === chunkName && item.fileName.endsWith('.js')
        );
        if (!chunk) continue;

        const href = `/${chunk.fileName.replace(/^\/+/, '')}`;
        if (html.includes(`href="${href}"`)) continue;

        tags.push({
          tag: 'link',
          attrs: {
            rel: 'modulepreload',
            crossorigin: true,
            href,
          },
          injectTo: 'head',
        });
      }

      if (tags.length === 0) return html;

      return {
        html,
        tags,
      };
    },
  },
});
