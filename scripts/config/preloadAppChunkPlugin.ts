import type { Plugin } from 'vite';

/**
 * Injects `<link rel="modulepreload">` for the dynamically-imported `App-*.js` chunk
 * into the built `dist/index.html` so high-RTT browsers (Rapa Nui) fetch `App-*.js`
 * in parallel with `index-*.js` and `app-bootstrap-*.js` instead of paying an extra
 * serial round-trip after `src/index.tsx` executes `import('@/App')`.
 */
export const preloadAppChunkPlugin = (): Plugin => ({
  name: 'preload-app-chunk',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler(html, ctx) {
      const bundle = ctx.bundle;
      if (!bundle) return html;

      const appChunk = Object.values(bundle).find(
        item => item.type === 'chunk' && item.name === 'App' && item.fileName.endsWith('.js')
      );
      if (!appChunk) return html;

      const href = `/${appChunk.fileName.replace(/^\/+/, '')}`;
      if (html.includes(`href="${href}"`)) {
        return html;
      }

      return {
        html,
        tags: [
          {
            tag: 'link',
            attrs: {
              rel: 'modulepreload',
              crossorigin: true,
              href,
            },
            injectTo: 'head',
          },
        ],
      };
    },
  },
});
