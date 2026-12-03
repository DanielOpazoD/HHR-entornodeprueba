// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { IndexHtmlTransformContext } from 'vite';
import { preloadAppChunkPlugin } from '../../../scripts/config/preloadAppChunkPlugin';

describe('preloadAppChunkPlugin', () => {
  it('injects a modulepreload link for the built App chunk without duplicating it', () => {
    const plugin = preloadAppChunkPlugin();
    const hook = plugin.transformIndexHtml;
    expect(hook && typeof hook === 'object' && 'handler' in hook).toBe(true);
    if (!hook || typeof hook !== 'object' || !('handler' in hook)) return;

    const ctx = {
      path: '/index.html',
      filename: 'dist/index.html',
      bundle: {
        'assets/index-abc.js': { type: 'chunk', name: 'index', fileName: 'assets/index-abc.js' },
        'assets/App-xyz123.js': { type: 'chunk', name: 'App', fileName: 'assets/App-xyz123.js' },
      },
    } as unknown as IndexHtmlTransformContext;

    const result = hook.handler('<html><head></head><body></body></html>', ctx);
    expect(result).toEqual({
      html: '<html><head></head><body></body></html>',
      tags: [
        {
          tag: 'link',
          attrs: {
            rel: 'modulepreload',
            crossorigin: true,
            href: '/assets/App-xyz123.js',
          },
          injectTo: 'head',
        },
      ],
    });

    const alreadyPresent =
      '<html><head><link rel="modulepreload" crossorigin href="/assets/App-xyz123.js"></head></html>';
    expect(hook.handler(alreadyPresent, ctx)).toBe(alreadyPresent);
  });
});
