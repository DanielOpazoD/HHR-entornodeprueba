/**
 * High-level assets and runtimes excluded from Workbox's install-time precache before
 * `pwaPrecacheGraph.ts` applies its strict offline allowlist (`filterPrecacheManifestByAllowlist`).
 * Vite reads the globs for Workbox and `check-bundle-budget.mjs` reads the derived patterns.
 *
 * @typedef {{ glob: string, reason: string, pattern?: string }} OnlineOnlyAsset
 */

/** @type {readonly OnlineOnlyAsset[]} */
export const ONLINE_ONLY_ASSETS = Object.freeze([
  {
    glob: '**/images/moa/**',
    reason: 'Optional mascot artwork is cached on use by the image route.',
  },
  { glob: '**/avatars/**', reason: 'Optional profile icons are only opened on demand.' },
  { glob: '**/downloads/**', reason: 'Downloadable static packages are fetched on demand.' },
  { glob: '**/docs/**', reason: 'Reference PDFs and DOCX templates are fetched on demand.' },
  {
    glob: '**/vendor/exceljs.bare.min.js',
    reason: 'Heavy Excel runtime loaded on export request.',
  },
  {
    glob: '**/assets/exceljs.min-*.js',
    reason: 'Duplicate ExcelJS bundle forbidden from precache.',
  },
  { glob: '**/assets/pdf.worker*.mjs', reason: 'Heavy PDF.js worker loaded on demand.' },
  { glob: '**/assets/vendor-pdfjs-*.js', reason: 'Heavy PDF.js runtime loaded on demand.' },
  { glob: '**/assets/pdf-*.js', reason: 'Heavy PDF viewer chunks loaded on demand.' },
  { glob: '**/assets/vendor-pdf-*.js', reason: 'PDF vendor libraries loaded on demand.' },
  { glob: '**/assets/vendor-excel-*.js', reason: 'Excel export libraries loaded on demand.' },
  {
    glob: '**/assets/vendor-heic2any-*.js',
    reason: 'HEIC conversion runtime loaded on mobile upload.',
  },
  {
    glob: '**/assets/LineChart-*.js',
    reason: 'Recharts trend chart loaded by online analysis views.',
  },
  {
    glob: '**/assets/vendor-charts-d3-*.js',
    reason: 'Shared d3 scale/time helpers loaded on demand by charts and imaging.',
  },
  {
    glob: '**/assets/MoaCompanion-*.js',
    reason: 'Opt-in decorative companion has no clinical dependency.',
  },
  { glob: '**/assets/MoaCompanion-*.css', reason: 'Stylesheet for opt-in decorative companion.' },
  {
    glob: '**/assets/MedifTool-*.js',
    reason: 'MEDIF editor fetches its PDF template under docs/.',
  },
  { glob: '**/assets/MedifTool-*.css', reason: 'Stylesheet for on-demand MEDIF editor.' },
  { glob: '**/assets/ClinicalFormTool-*.js', reason: 'On-demand PDF/DOCX clinical form editors.' },
  {
    glob: '**/assets/ClinicalFormTool-*.css',
    reason: 'Stylesheet for on-demand clinical form editors.',
  },
  {
    glob: '**/assets/clinical-documents-workspace-*.js',
    reason: 'Clinical documents workspace requires network.',
  },
  { glob: '**/assets/admin-views-*.js', reason: 'Administration views are online-only.' },
  {
    glob: '**/assets/analytics-view-*.js',
    reason: 'Analytics view requires online data and LineChart.',
  },
  {
    glob: '**/assets/RayenImportButton-*.js',
    reason: 'Eloisa/Rayen import requires live extension session.',
  },
  {
    glob: '**/assets/replanRayenStructure-*.js',
    reason: 'Eloisa/Rayen historical reconciliation and enrichment logic is online-only.',
  },
  {
    glob: '**/assets/hospitalizationReportsBridge-*.js',
    reason: 'Hospitalization report downloads require live Eloisa extension.',
  },
  { glob: '**/assets/ClinicalPanelDrawer-*.js', reason: 'Clinical drawer reads live Eloisa data.' },
  {
    glob: '**/assets/PatientDocumentManagerDialog-*.js',
    reason: 'Patient document manager requires live Eloisa.',
  },
  {
    glob: '**/assets/PatientHospitalizationReportsDialog-*.js',
    reason: 'Official reports require live Eloisa.',
  },
  {
    glob: '**/assets/sendCensusEmailUseCases-*.js',
    reason: 'Census email delivery requires network.',
  },
  { glob: '**/assets/vendor-dicom-*.js', reason: 'DICOM imaging runtime is online-only.' },
  {
    glob: '**/assets/RadiologyViewerModal-*.js',
    reason: 'Imaging viewer requires online MMRAD studies.',
  },
  { glob: '**/assets/Dicom*-*', reason: 'DICOM viewer chunks are online-only.' },
  { glob: '**/assets/dicom*-*.js', reason: 'DICOM viewer helpers are online-only.' },
  { glob: '**/assets/decodeImageFrameWorker-*.js', reason: 'DICOM decoder worker is online-only.' },
  { glob: '**/assets/computeWorker-*.js', reason: 'DICOM compute worker is online-only.' },
  {
    glob: '**/assets/vendor-icons-online-*.js',
    reason: 'Lucide icons shared exclusively by online-only feature chunks.',
  },
  {
    glob: '**/assets/vendor-firebase-app-check-*.js',
    reason: 'App Check requires live attestation.',
  },
  {
    glob: '**/*.wasm',
    reason: 'WASM imaging codecs are online-only.',
    pattern: '^assets/.*\\.wasm$',
  },
]);

/** Workbox glob form, for `globIgnores`. */
export const ONLINE_ONLY_ASSET_GLOBS = Object.freeze(ONLINE_ONLY_ASSETS.map(asset => asset.glob));

/** `**\/assets/X-*.js` becomes `^assets/X-.*\.js$`; a directory glob becomes its prefix. */
export const globToPrecachePattern = glob => {
  const relative = glob.replace(/^\*\*\//, '');
  if (relative.endsWith('/**')) return `^${relative.slice(0, -3)}/`;
  const body = relative.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return `^${body}$`;
};

/** Regular-expression source strings over manifest URLs, for the budget check and the tests. */
export const ONLINE_ONLY_PRECACHE_PATTERNS = Object.freeze(
  ONLINE_ONLY_ASSETS.map(asset => asset.pattern ?? globToPrecachePattern(asset.glob))
);
