import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { build, type IndexHtmlTransformContext } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { preloadAppChunkPlugin } from '../../../scripts/config/preloadAppChunkPlugin';
import { loadPreviewFirebaseConfig } from '../../../e2e/fixtures/previewFirebase';

const absolute = (file: string) => path.resolve(file);

const bundleDelivery = async (entries: string[], modules: string[]) => {
  const ownedModules = new Set(
    [...entries, ...modules].map(file => absolute(file).replace(/\.tsx?$/, ''))
  );
  const result = await build({
    configFile: false,
    envDir: false,
    logLevel: 'silent',
    resolve: { alias: { '@': absolute('src') } },
    build: {
      write: false,
      minify: false,
      rollupOptions: {
        input: entries.map(absolute),
        preserveEntrySignatures: 'strict',
        output: {
          manualChunks: id =>
            entries.some(entry => absolute(entry) === id) ? 'app-authenticated-shell' : undefined,
        },
        external: id => {
          const resolved = id.startsWith('@/') ? absolute(`src/${id.slice(2)}`) : id;
          return !ownedModules.has(resolved.replace(/\.tsx?$/, ''));
        },
      },
    },
  });
  const chunks = (Array.isArray(result) ? result : [result])
    .flatMap(output => ('output' in output ? output.output : []))
    .filter(output => output.type === 'chunk');
  const startup = new Set<string>();
  const visit = (name: string) => {
    if (startup.has(name)) return;
    startup.add(name);
    chunks.find(chunk => chunk.fileName === name)?.imports.forEach(visit);
  };
  chunks.filter(chunk => chunk.isEntry).forEach(chunk => visit(chunk.fileName));
  return {
    allModules: chunks.flatMap(chunk => chunk.moduleIds),
    startupModules: chunks
      .filter(chunk => startup.has(chunk.fileName))
      .flatMap(chunk => chunk.moduleIds),
  };
};

describe('authenticated shell delivery boundaries', () => {
  it('keeps recipient state pure and loads the remote service through the existing lazy use case', async () => {
    const service = 'src/features/census/email/services/emailRecipientListService.ts';
    const graph = await bundleDelivery(
      [
        'src/features/census/email/hooks/useCensusEmailRecipientLists.ts',
        'src/features/census/email/controllers/censusEmailRecipientListDomain.ts',
        'src/features/census/email/controllers/censusEmailRecipientRuntimeController.ts',
      ],
      [
        service,
        'src/features/census/email/services/emailRecipientListSupport.ts',
        'src/features/census/email/use-cases/censusRecipientListUseCases.ts',
        'src/features/census/email/controllers/censusEmailRecipientsBootstrapController.ts',
      ]
    );
    expect(graph.allModules).toContain(absolute(service));
    expect(graph.startupModules).not.toContain(absolute(service));
  });
});

describe('client environment bundle isolation', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('bundles consumed client settings without serializing unrelated configuration', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VITE_UNUSED_CONFIGURATION_PROBE', 'unused-configuration-marker');
    vi.stubEnv('VITE_FIREBASE_APP_ID', 'synthetic-app-marker');
    const cacheDir = mkdtempSync(join(tmpdir(), 'hhr-client-env-build-'));

    try {
      const result = await build({
        configFile: false,
        envDir: false,
        cacheDir,
        mode: 'production',
        logLevel: 'silent',
        build: {
          write: false,
          minify: false,
          rollupOptions: {
            preserveEntrySignatures: 'strict',
            input: ['src/config/envValidator.ts'],
            external: id =>
              id === 'zod' || id.startsWith('firebase/') || id.includes('loggerScope'),
            output: { format: 'es' },
          },
        },
      });
      const outputs = Array.isArray(result) ? result : [result];
      const code = outputs
        .flatMap(output => ('output' in output ? output.output : []))
        .filter(output => output.type === 'chunk')
        .map(chunk => chunk.code)
        .join('\n');

      expect(code).toContain('synthetic-app-marker');
      expect(code).not.toContain('unused-configuration-marker');
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });
});

describe('preloadAppChunkPlugin', () => {
  it('limits census hints to small static dependencies absent from startup', () => {
    const hook = preloadAppChunkPlugin().transformIndexHtml;
    if (!hook || typeof hook !== 'object' || !('handler' in hook))
      throw new Error('Missing HTML hook');
    const chunk = (fileName: string, name: string, imports: string[], code = '') => ({
      type: 'chunk',
      fileName,
      name,
      imports,
      code,
    });
    const ctx = {
      bundle: {
        'app.js': chunk('app.js', 'App', ['core.js']),
        'core.js': chunk('core.js', 'core', []),
        'route.js': {
          ...chunk('route.js', 'CensusRouteView', ['core.js', 'base.js', 'big.js', 'small.js']),
          dynamicImports: ['dialog.js'],
        },
        'big.js': chunk('big.js', 'big', [], 'x'.repeat(160 * 1024)),
        'small.js': chunk('small.js', 'small', [], 'x'),
        'base.js': chunk('base.js', 'base', []),
        'dialog.js': chunk('dialog.js', 'dialog', []),
      },
    } as unknown as IndexHtmlTransformContext;
    const result = hook.handler(
      '<link href="/base.js"><script src="/startup-surface.js"></script>',
      ctx
    );
    expect(result).toMatchObject({
      html: '<link href="/base.js"><script src="/startup-surface.js" data-census-preload="/route.js /small.js"></script>',
    });
  });

  it('injects modulepreload links for App and vendor-firebase-core chunks without duplicating existing links', () => {
    const plugin = preloadAppChunkPlugin();
    const hook = plugin.transformIndexHtml;
    expect(hook && typeof hook === 'object' && 'handler' in hook).toBe(true);
    if (!hook || typeof hook !== 'object' || !('handler' in hook)) return;

    const ctx = {
      path: '/index.html',
      filename: 'dist/index.html',
      bundle: {
        'assets/index-abc.js': { type: 'chunk', name: 'index', fileName: 'assets/index-abc.js' },
        'assets/App-xyz123.js': {
          type: 'chunk',
          name: 'App',
          fileName: 'assets/App-xyz123.js',
          imports: ['assets/vendor-firebase-core-fb99.js', 'assets/runtime.js'],
          dynamicImports: ['assets/census.js'],
          viteMetadata: { importedCss: new Set(['assets/App.css']) },
        },
        'assets/vendor-firebase-core-fb99.js': {
          type: 'chunk',
          name: 'vendor-firebase-core',
          fileName: 'assets/vendor-firebase-core-fb99.js',
        },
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
        {
          tag: 'link',
          attrs: {
            rel: 'modulepreload',
            crossorigin: true,
            href: '/assets/vendor-firebase-core-fb99.js',
          },
          injectTo: 'head',
        },
        {
          tag: 'link',
          attrs: { rel: 'modulepreload', crossorigin: true, href: '/assets/runtime.js' },
          injectTo: 'head',
        },
        {
          tag: 'link',
          attrs: { rel: 'stylesheet', crossorigin: true, href: '/assets/App.css' },
          injectTo: 'head',
        },
      ],
    });

    const alreadyPresent =
      '<html><head><link rel="modulepreload" crossorigin href="/assets/App-xyz123.js"><link rel="modulepreload" crossorigin href="/assets/vendor-firebase-core-fb99.js"><link href="/assets/runtime.js"><link href="/assets/App.css"></head></html>';
    expect(hook.handler(alreadyPresent, ctx)).toBe(alreadyPresent);
  });
});

describe('e2e previewFirebase isolation', () => {
  it('defaults to synthetic demo-hhr-e2e coordinates when no demo env is provided', () => {
    expect(loadPreviewFirebaseConfig({})).toEqual({
      apiKey: 'demo-api-key',
      authDomain: 'demo-hhr.firebaseapp.com',
      projectId: 'demo-hhr-e2e',
      storageBucket: 'demo-hhr-e2e.firebasestorage.app',
      messagingSenderId: '1234567890',
      appId: '1:1234567890:web:abcdef123456',
    });
  });

  it('ignores non-demo Firebase environment variables so preview tests never point at production', () => {
    expect(
      loadPreviewFirebaseConfig({
        VITE_FIREBASE_API_KEY: 'live-api-key-example',
        VITE_FIREBASE_PROJECT_ID: 'hhr-pruebas',
        VITE_FIREBASE_AUTH_DOMAIN: 'hhr-pruebas.firebaseapp.com',
        VITE_FIREBASE_STORAGE_BUCKET: 'hhr-pruebas.firebasestorage.app',
        VITE_FIREBASE_APP_ID: '1:9999:web:live',
      })
    ).toEqual({
      apiKey: 'demo-api-key',
      authDomain: 'demo-hhr.firebaseapp.com',
      projectId: 'demo-hhr-e2e',
      storageBucket: 'demo-hhr-e2e.firebasestorage.app',
      messagingSenderId: '1234567890',
      appId: '1:1234567890:web:abcdef123456',
    });
  });

  it('accepts explicit synthetic demo-* coordinates when provided via env', () => {
    expect(
      loadPreviewFirebaseConfig({
        VITE_FIREBASE_API_KEY: 'demo-custom-key',
        VITE_FIREBASE_PROJECT_ID: 'demo-custom-e2e',
      })
    ).toEqual({
      apiKey: 'demo-custom-key',
      authDomain: 'demo-custom-e2e.firebaseapp.com',
      projectId: 'demo-custom-e2e',
      storageBucket: 'demo-custom-e2e.firebasestorage.app',
      messagingSenderId: '1234567890',
      appId: '1:1234567890:web:abcdef123456',
    });
  });
});
