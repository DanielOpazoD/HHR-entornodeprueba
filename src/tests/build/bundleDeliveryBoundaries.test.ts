import fs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { build, type IndexHtmlTransformContext } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { preloadAppChunkPlugin } from '../../../scripts/config/preloadAppChunkPlugin';
import { loadPreviewFirebaseConfig } from '../../../e2e/fixtures/previewFirebase';

const readSource = (relativePath: string): string =>
  fs.readFileSync(path.resolve(process.cwd(), relativePath), 'utf8');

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
    const service = 'src/services/email/emailRecipientListService.ts';
    const graph = await bundleDelivery(
      [
        'src/features/census/email/hooks/useCensusEmailRecipientRuntimeState.ts',
        'src/features/census/email/controllers/censusEmailRecipientSelectionController.ts',
        'src/features/census/email/controllers/censusEmailRecipientListController.ts',
        'src/features/census/email/controllers/censusEmailRecipientSyncController.ts',
        'src/features/census/email/controllers/censusEmailRecipientUseCaseLoader.ts',
      ],
      [
        service,
        'src/services/email/emailRecipientListSupport.ts',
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

describe('clinicalDerived readers chunking', () => {
  const STATIC_READ_PATH =
    /from ['"][^'"]*(?:dailyRecordClinicalDerivedReadService|clinicalDerivedContract|clinicalDerivedEpisodeReader)['"]/;

  it.each([
    [
      'src/features/rayen-import/hooks/clinicalFillDerivedView.ts',
      "import('@/services/repositories/dailyRecordClinicalDerivedReadService')",
    ],
    [
      'src/features/census/components/patient-row/useClinicalDerivedVitalsHistory.ts',
      "import('@/services/repositories/dailyRecordClinicalDerivedReadService')",
    ],
    [
      'src/services/repositories/clinicalDayCarryover.ts',
      "import('./dailyRecordClinicalDerivedReadService')",
    ],
    [
      'src/features/census/services/recoverCensusStaff.ts',
      "import('@/services/repositories/dailyRecordClinicalDerivedReadService')",
    ],
    [
      'src/services/exporters/clinicalDerivedBackupSection.ts',
      "import('@/services/repositories/dailyRecordClinicalDerivedReadService')",
    ],
  ])('%s loads the read path dynamically', (sourcePath, dynamicImport) => {
    const source = readSource(sourcePath);
    expect(source).not.toMatch(STATIC_READ_PATH);
    expect(source).toContain(dynamicImport);
  });

  it.each([
    'src/features/census/components/CensusTable.tsx',
    'src/features/census/components/patient-row/PatientInputCellSections.tsx',
    'src/features/census/components/patient-row/VitalsCell.tsx',
    'src/features/census/components/patient-row/clinicalDerivedDayContext.ts',
    'src/features/rayen-import/hooks/clinicalFillStageSteps.ts',
    'src/features/rayen-import/hooks/useRayenClinicalFill.ts',
    'src/services/repositories/dailyRecordRepositoryInitializationService.ts',
    'src/services/exporters/exportService.ts',
    'src/features/admin/services/dataMaintenanceService.ts',
  ])('%s never imports the read path statically', sourcePath => {
    const source = readSource(sourcePath);
    expect(source).not.toMatch(STATIC_READ_PATH);
  });
});

describe('laboratory loading boundaries', () => {
  it('uses the lightweight public entry for the census quick action', () => {
    expect(readSource('src/app-shell/runtime/AuthenticatedAppShell.tsx')).toContain(
      "import('@/features/laboratory/quick-action')"
    );
    expect(readSource('src/features/laboratory/quick-action.ts')).not.toContain(
      'LabResultsViewerModal'
    );
  });

  it('hands the clinical explorer its hospitalization hook outside the precached barrel', () => {
    expect(
      readSource('src/features/census/components/clinical-explorer/ClinicalExplorerLab.tsx')
    ).toContain("from '@/features/laboratory/hospitalization-reports'");
    expect(readSource('src/features/laboratory/public.ts')).not.toContain(
      'useSyslabHospitalizationReports'
    );
  });

  it('defers the trend model and charts behind the explorer disclosure', () => {
    const owner = readSource(
      'src/features/census/components/clinical-explorer/ClinicalExplorerLab.tsx'
    );
    expect(owner).not.toContain("from './ClinicalExplorerLabCharts'");
    expect(owner).not.toContain('buildLabSeriesModel');
    expect(owner).toContain("import('./ClinicalExplorerLabTrends')");
  });

  it.each([
    ['LaboratoryQuickAction', 'LabResultsViewerModal'],
    ['LabResultsViewerModal', 'LabViewerAnalysis'],
    ['LabResultsViewerModal', 'LabViewerPdf'],
  ])('%s loads %s only through a dynamic boundary', (owner, component) => {
    const code = readSource(`src/features/laboratory/components/${owner}.tsx`);
    expect(code).not.toMatch(new RegExp(`import\\s+[^;]+from ['"]\\./${component}['"]`));
    expect(code).toContain(`import('./${component}')`);
  });
});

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

describe('service worker font caching contract', () => {
  it('registers a same-origin CacheFirst route for fonts and cleans outdated fonts-* caches', () => {
    const swSource = readSource('src/service-worker.ts');
    expect(swSource).toContain("'fonts-'");
    expect(swSource).toContain("request.destination === 'font'");
    expect(swSource).toContain('cacheName: `fonts-${CACHE_VERSION}`');
  });
});
