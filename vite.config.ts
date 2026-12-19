import { extensionDownloadPlugin } from './scripts/config/extensionDownloadPlugin';
import fs from 'node:fs';
import path from 'path';
import { defineConfig, Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import { chunkFileNameForChunk, chunkForModule } from './scripts/config/chunkingPolicy';
import { createPrecacheGraphGuard, OFFLINE_STATIC_ASSETS } from './scripts/config/pwaPrecacheGraph';
import {
  ONLINE_ONLY_ASSET_GLOBS,
  ONLINE_ONLY_PRECACHE_PATTERNS,
} from './scripts/config/onlineOnlyAssets.mjs';
import { versionRuntimePlugin } from './scripts/config/versionRuntimePlugin';
import { startupPublicAssetsPlugin } from './scripts/config/startupPublicAssetsPlugin';
import { preloadAppChunkPlugin } from './scripts/config/preloadAppChunkPlugin';
import { lucideDirectImportPlugin } from './scripts/config/lucideDirectImportPlugin';
import { stripRedundantColorMixSupportsPlugin } from './scripts/config/stripRedundantColorMixSupportsPlugin';

function stubUnusedJsPdfRenderersPlugin(): Plugin {
  // jsPDF dynamically imports canvg (SVG), dompurify (HTML) and html2canvas only for
  // addSvgAsImage()/html(), which HHR never calls. Stubbing them eliminates ~393 KB of dead chunks.
  const STUB_PREFIX = '\0unused-jspdf-optional:';
  return {
    name: 'stub-unused-jspdf-renderers',
    enforce: 'pre',
    resolveId(source) {
      if (source === 'canvg' || source === 'dompurify' || source === 'html2canvas') {
        return `${STUB_PREFIX}${source}`;
      }
      return null;
    },
    load(id) {
      if (id.startsWith(STUB_PREFIX)) {
        return 'export default {}; export const Canvg = {};';
      }
      return null;
    },
  };
}

function dedupePdfLibPakoPlugin(): Plugin {
  // pdf-lib, @pdf-lib/upng and @pdf-lib/standard-fonts each nest identical pako@1.0.11 copies.
  // Redirecting nested @pdf-lib/* imports to pdf-lib's copy avoids shipping 3 copies of pako.
  const sharedPakoEntry = path.resolve(
    __dirname,
    'node_modules',
    'pdf-lib',
    'node_modules',
    'pako',
    'index.js'
  );
  return {
    name: 'dedupe-pdf-lib-pako',
    enforce: 'pre',
    resolveId(source, importer) {
      if (
        source === 'pako' &&
        importer &&
        importer.replace(/\\/g, '/').includes('/node_modules/@pdf-lib/') &&
        fs.existsSync(sharedPakoEntry)
      ) {
        return sharedPakoEntry;
      }
      return null;
    },
  };
}

function excelJsRuntimeAssetPlugin(): Plugin {
  const runtimeAssetPath = path.resolve(
    __dirname,
    'node_modules',
    'exceljs',
    'dist',
    'exceljs.bare.min.js'
  );
  const runtimeAssetRoute = '/vendor/exceljs.bare.min.js';

  return {
    name: 'exceljs-runtime-asset',
    configureServer(server) {
      server.middlewares.use(runtimeAssetRoute, (_req, res, next) => {
        try {
          const source = fs.readFileSync(runtimeAssetPath);
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.end(source);
        } catch (error) {
          next(error as Error);
        }
      });
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'vendor/exceljs.bare.min.js',
        source: fs.readFileSync(runtimeAssetPath, 'utf8'),
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const isProduction = mode === 'production';
  const precacheGraph = createPrecacheGraphGuard();
  const onlineOnlyPreloadRegexes = ONLINE_ONLY_PRECACHE_PATTERNS.map(
    pattern => new RegExp(pattern)
  );
  const isNetlifyLocalDev =
    process.env.NETLIFY_LOCAL === 'true' ||
    process.env.NETLIFY === 'true' ||
    process.env.CONTEXT === 'dev';
  const buildVersionInfo = {
    version: Date.now().toString(),
    buildDate: new Date().toISOString(),
  };

  return {
    // E2E supplies an explicit demo environment; personal dotenv files must not enter its bundle.
    envDir: process.env.VITE_E2E_MODE === 'true' ? false : undefined,
    server: {
      port: 3000,
      host: '0.0.0.0',
      hmr: isNetlifyLocalDev ? false : undefined,
      // Mirror netlify.toml's Cross-Origin-Opener-Policy so Firebase Auth's
      // Google sign-in popup works on localhost. Without unsafe-none the dev
      // server leaves COOP at the browser default and Chrome blocks the
      // post-auth window.close() call, degrading popup sign-in (and the
      // Firestore session that depends on it). Dev-only; production sets this
      // same header via netlify.toml.
      headers: {
        'Cross-Origin-Opener-Policy': 'unsafe-none',
      },
      fs: {
        // Keep Vite 6's default deny patterns when extending the list. The
        // Functions emulator reads .secret.local inside this repository, but
        // the frontend dev server must never serve it over HTTP.
        deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.secret.*'],
        // Allow Vite to serve files (notably @fontsource .woff2 assets) when
        // node_modules is symlinked from a `.claude/worktrees/<name>/`
        // git-worktree to the parent project's install. The worktree sits
        // three levels deeper than the original project root; without this,
        // Vite returns 403 for any URL that resolves outside the worktree
        // via the symlink, which silently breaks font loading and falls
        // back to system serif. The added paths are dev-only and do not
        // affect production builds.
        allow: ['..', '../..', '../../..'],
      },
    },
    plugins: [
      startupPublicAssetsPlugin(),
      preloadAppChunkPlugin(),
      lucideDirectImportPlugin(__dirname),
      stubUnusedJsPdfRenderersPlugin(),
      dedupePdfLibPakoPlugin(),
      extensionDownloadPlugin(),
      versionRuntimePlugin(buildVersionInfo),
      excelJsRuntimeAssetPlugin(),
      // plugin-react supports fastRefresh at runtime, but current bundled types
      // do not expose the option in this repo's version matrix.
      react({
        fastRefresh: !isNetlifyLocalDev,
      } as unknown as Parameters<typeof react>[0]),
      tailwindcss(),
      stripRedundantColorMixSupportsPlugin(),
      precacheGraph.plugin,
      // PWA plugin configuration
      VitePWA({
        includeAssets: OFFLINE_STATIC_ASSETS.filter(path => path.startsWith('images/')),
        strategies: 'injectManifest',
        srcDir: 'src',
        filename: 'service-worker.js',
        injectManifest: {
          swSrc: 'src/service-worker.ts',
          injectionPoint: 'self.__WB_MANIFEST',
          manifestTransforms: [precacheGraph.manifestTransform],
          // Online-only assets stay out of the install-time precache. The single list, with the
          // reason for each entry, lives in scripts/config/onlineOnlyAssets.mjs; the budget check
          // and the tests read the same list.
          globIgnores: [...ONLINE_ONLY_ASSET_GLOBS],
        },
        registerType: 'autoUpdate',
        injectRegister: 'script',
        manifest: {
          name: 'Hanga Roa Hospital Tracker',
          short_name: 'HHR',
          description: 'Sistema de gestión de censo hospitalario del Hospital Hanga Roa',
          theme_color: '#0284c7',
          background_color: '#f8fafc',
          display: 'standalone',
          icons: [
            {
              src: 'images/logos/logo_HHR.png', // Using existing logo as base
              sizes: '192x192',
              type: 'image/png',
            },
            {
              src: 'images/logos/logo_HHR.png',
              sizes: '512x512',
              type: 'image/png',
            },
          ],
        },
        devOptions: {
          enabled: false, // Disabling SW in dev to prevent source code caching/interfering
          type: 'module',
        },
      }),
    ].filter(Boolean),
    define: {
      'import.meta.env.VITE_E2E_MODE': JSON.stringify(process.env.VITE_E2E_MODE || 'false'),
      __ENABLE_NODE_EXCEL_LOADER__: JSON.stringify(
        process.env.VITEST === 'true' || process.env.NODE_ENV === 'test'
      ),
    },
    esbuild: isProduction ? { drop: ['console', 'debugger'], legalComments: 'none' } : undefined,
    build: {
      // Preload direct static dependencies in parallel on high-RTT links (Rapa Nui 3G/satellite)
      // while keeping online-only/heavy vendors (Excel, PDF, DICOM, HEIC, Moa, Rayen) strictly lazy.
      modulePreload: {
        polyfill: false,
        resolveDependencies: (_url, deps, { hostType }) =>
          deps.filter(dep => {
            if (onlineOnlyPreloadRegexes.some(pattern => pattern.test(dep))) {
              return false;
            }
            if (
              hostType === 'html' &&
              (dep.includes('vendor-firebase-firestore-') || dep.includes('vendor-localdb-'))
            ) {
              return false;
            }
            return true;
          }),
      },
      commonjsOptions: {
        include: [/node_modules/],
      },
      rollupOptions: {
        output: {
          manualChunks: chunkForModule,
          chunkFileNames: chunkFileNameForChunk,
        },
      },
      // Keep warnings actionable: remaining heavy chunks are monolithic vendor libraries
      // (three/exceljs) already isolated behind lazy-loaded feature paths.
      chunkSizeWarningLimit: 950,
      minify: 'esbuild',
      // Target modern browsers for smaller JS and CSS output
      target: 'es2022',
      cssTarget: ['chrome114', 'edge114', 'firefox115', 'safari16.4'],
      // Enable source maps only in development
      sourcemap: !isProduction,
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, 'src'),
      },
      dedupe: ['react', 'react-dom'],
    },
    // Optimize dependencies - pre-bundle CommonJS packages for ESM compatibility
    worker: { format: 'es' },
    optimizeDeps: {
      exclude: ['@cornerstonejs/dicom-image-loader'],
      include: [
        'dicom-parser',
        'react',
        'react-dom',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        'firebase/app',
        'firebase/auth',
        'firebase/firestore',
        // The optional CUDYR worker is discovered late; avoid a dev reload on its first XLS.
        'xlsx',
      ],
    },
  };
});
