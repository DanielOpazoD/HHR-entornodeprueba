import {
  ONLINE_ONLY_ASSETS,
  ONLINE_ONLY_ASSET_GLOBS,
  ONLINE_ONLY_PRECACHE_PATTERNS,
  globToPrecachePattern,
} from '../../../scripts/config/onlineOnlyAssets.mjs';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { chunkFileNameForChunk, chunkForModule } from '../../../scripts/config/chunkingPolicy';

const readViteConfigSource = (): string => fs.readFileSync('vite.config.ts', 'utf8');
const isExcluded = (asset: string): boolean =>
  ONLINE_ONLY_PRECACHE_PATTERNS.some(pattern => new RegExp(pattern).test(asset));

describe('PWA precache policy', () => {
  it('wires ONLINE_ONLY_ASSET_GLOBS into vite.config.ts and stubs unused jsPDF renderers', () => {
    const viteSource = readViteConfigSource();
    expect(viteSource).toContain('globIgnores: [...ONLINE_ONLY_ASSET_GLOBS]');
    expect(viteSource).toContain('stubUnusedJsPdfRenderersPlugin');
    expect(viteSource).toContain("'canvg'");
    expect(viteSource).toContain("'dompurify'");
    expect(viteSource).toContain("'html2canvas'");
    expect(chunkForModule('/repo/node_modules/jspdf/dist/jspdf.es.min.js')).toBe('vendor-pdf-core');
    expect(isExcluded('assets/vendor-pdf-core-fixture.js')).toBe(true);
  });

  it('keeps heavyweight optional runtimes, DICOM and online roots out of install precache', () => {
    for (const asset of [
      'docs/biblioteca/medif-latam-rellenable.pdf',
      'vendor/exceljs.bare.min.js',
      'assets/exceljs.min-fixture.js',
      'assets/pdf.worker-fixture.mjs',
      'assets/vendor-pdfjs-fixture.js',
      'assets/vendor-heic2any-fixture.js',
      'assets/vendor-excel-fixture.js',
      'assets/LineChart-fixture.js',
      'assets/MoaCompanion-fixture.js',
      'assets/MoaCompanion-fixture.css',
      'assets/MedifTool-fixture.js',
      'assets/MedifTool-fixture.css',
      'assets/ClinicalFormTool-fixture.js',
      'assets/ClinicalFormTool-fixture.css',
      'assets/admin-views-fixture.js',
      'assets/analytics-view-fixture.js',
      'assets/clinical-documents-workspace-fixture.js',
      'assets/RayenImportButton-fixture.js',
      'assets/ClinicalPanelDrawer-fixture.js',
      'assets/PatientDocumentManagerDialog-fixture.js',
      'assets/PatientHospitalizationReportsDialog-fixture.js',
      'assets/sendCensusEmailUseCases-fixture.js',
      'assets/vendor-dicom-fixture.js',
      'assets/DicomViewer-fixture.js',
      'assets/openjpegwasm_decode-abc.wasm',
    ]) {
      expect(isExcluded(asset), asset).toBe(true);
    }
  });

  it('never excludes the offline census, handoff, callable or offline library chunks', () => {
    for (const core of [
      'assets/App-fixture.js',
      'assets/app-authenticated-shell-fixture.js',
      'assets/census-view-fixture.js',
      'assets/CensusRouteView-fixture.js',
      'assets/dexieDailyRecordOutbox-fixture.js',
      'assets/syncQueueEngine-fixture.js',
      'assets/vendor-firebase-functions-fixture.js',
      'assets/shared-runtime-loaders-fixture.js',
      'assets/nursingPasswordPolicy-fixture.js',
      'assets/nursingAccountService-fixture.js',
      'assets/ClinicalLibraryDrawer-fixture.js',
      'assets/TransferCoverTool-fixture.js',
      'assets/CriticalMedicationsTool-fixture.js',
      'assets/ScoresTool-fixture.js',
    ]) {
      expect(isExcluded(core), core).toBe(false);
    }
  });

  it('turns each Workbox glob into a valid manifest pattern with a reason and no duplicates', () => {
    expect(globToPrecachePattern('**/assets/MoaCompanion-*.js')).toBe(
      '^assets/MoaCompanion-.*\\.js$'
    );
    expect(globToPrecachePattern('**/images/moa/**')).toBe('^images/moa/');
    expect(globToPrecachePattern('**/vendor/exceljs.bare.min.js')).toBe(
      '^vendor/exceljs\\.bare\\.min\\.js$'
    );
    expect(globToPrecachePattern('**/assets/Dicom*-*')).toBe('^assets/Dicom.*-.*$');
    expect(globToPrecachePattern('**/assets/pdf.worker-*.mjs')).toBe(
      '^assets/pdf\\.worker-.*\\.mjs$'
    );

    const wasm = ONLINE_ONLY_ASSETS.find(asset => asset.glob === '**/*.wasm');
    expect(wasm?.pattern).toBe('^assets/.*\\.wasm$');
    for (const asset of ONLINE_ONLY_ASSETS) {
      expect(asset.glob.startsWith('**/')).toBe(true);
      expect(asset.reason.trim().length).toBeGreaterThan(10);
    }
    expect(new Set(ONLINE_ONLY_ASSET_GLOBS).size).toBe(ONLINE_ONLY_ASSET_GLOBS.length);
    expect(ONLINE_ONLY_PRECACHE_PATTERNS).toHaveLength(ONLINE_ONLY_ASSET_GLOBS.length);
    for (const pattern of ONLINE_ONLY_PRECACHE_PATTERNS) {
      expect(() => new RegExp(pattern)).not.toThrow();
    }
  });

  it('names lazy admin, analytics and clinical-documents entry chunks consistently', () => {
    expect(chunkFileNameForChunk({ facadeModuleId: '/repo/src/features/admin/index.ts' })).toBe(
      'assets/admin-views-[hash].js'
    );
    expect(
      chunkFileNameForChunk({ facadeModuleId: '/repo/src/features/analytics/public.ts' })
    ).toBe('assets/analytics-view-[hash].js');
    expect(
      chunkFileNameForChunk({ facadeModuleId: '/repo/src/features/clinical-documents/index.ts' })
    ).toBe('assets/clinical-documents-entry-[hash].js');
    expect(chunkFileNameForChunk({ facadeModuleId: '/repo/src/features/handoff/index.ts' })).toBe(
      'assets/[name]-[hash].js'
    );
  });
});
