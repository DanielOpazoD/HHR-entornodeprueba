import { createHash } from 'node:crypto';
import type { Plugin, Rollup } from 'vite';

// Existing optional features are not an offline promise. These exceptions never
// apply to a dependency of the login screen or authenticated census shell.
export const PRECACHE_STATIC_IMPORT_EXCEPTIONS = [
  {
    name: 'replanRayenStructure',
    reason:
      'Both generated chunks hold online-only Eloisa/Rayen domain logic: historical reconstruction, and the import, enrichment and clinical-panel rules. Shared PDF, image and CUDYR loaders live in the precached shared-runtime-loaders chunk instead. Neither belongs to offline census startup.',
  },
  {
    name: 'RayenImportPreviewModal',
    reason: 'Review of an online Eloisa capture, opened on request.',
  },
  { name: 'RayenImportButton', reason: 'Eloisa import requires the online source and extension.' },
  { name: 'LineChart', reason: 'Optional laboratory trend viewer, opened from a report.' },
  { name: 'vendor-dicom-vtk', reason: 'Optional imaging renderer and codecs.' },
  { name: 'dicomTypes', reason: 'Shared runtime contracts for the optional imaging viewer.' },
  { name: 'vendor-excel-zip', reason: 'Optional Excel archive generation runtime.' },
  {
    name: 'clinical-documents-workspace',
    reason:
      'The clinical documents workspace opens on demand and needs the network for its documents; it is outside offline census startup.',
  },
  { name: 'healthService', reason: 'Optional operational diagnostics.' },
  { name: 'cudyrReportModel', reason: 'Optional historical CUDYR report.' },
  { name: 'CudyrReportExplorer', reason: 'Optional historical CUDYR explorer.' },
  { name: 'cudyrReportFacts', reason: 'Optional historical CUDYR facts.' },
  { name: 'cudyrReportLoader', reason: 'Historical CUDYR reads require server authority.' },
  { name: 'useCudyrReport', reason: 'Optional historical CUDYR report state.' },
  { name: 'ClinicalFormTool', reason: 'Optional network-loaded clinical forms.' },
  { name: 'ClinicalPanelDrawer', reason: 'Eloisa clinical drawer needs the online source.' },
  {
    name: 'useClinicalPanelSnapshot',
    reason:
      'Ficha Médico reader shared by the clinical drawer, its antecedents and the clinical explorer; all of them need Eloisa online.',
  },
];

// Static non-bundle assets required for the offline PWA shell and fallback page.
export const OFFLINE_STATIC_ASSETS: readonly string[] = [
  'index.html',
  'offline.html',
  'offline-retry.js',
  'manifest.webmanifest',
  'registerSW.js',
  'startup-surface.js',
  'app-chrome.css',
  'print.css',
  'images/logos/logo_HHR.png',
  'images/logos/logo_HHR.svg',
  'images/logos/logo_SSMO.jpg',
];

// Dynamic route boundaries and lazy mounts of the offline census (including
// toolbar, empty-day and deferred movement sections) are independent roots.
export const OFFLINE_BOOT_CHUNKS = [
  'App',
  'app-authenticated-shell',
  'CensusRouteView',
  'census-view',
  'CensusRegisterSections',
  'CensusModals',
  'EmptyDayPrompt',
  'AppContentOverlays',
  'clinical-library-quick-action',
  'FunctionsRecoveryNotice',
  // Closing a session with a pending nursing handoff must work offline.
  'NursingHandoffOverlays',
  'nursingHandoffSession',
  'sessionSyncQueuePreservation',
  // UPC classification round opens on demand from the census and must stay available offline.
  'UpcClassificationWindow',
  // Staff catalog runtime loads asynchronously after first paint and must stay available offline.
  'StaffProvider',
];

// Lazy-loaded runtime workflow chunks guaranteed available offline (census modals,
// offline save/outbox/audit path, callable runtime, clinical library and local exports).
// Any new feature chunk NOT reachable from boot or this allowlist stays network-only by default.
export const OFFLINE_RUNTIME_WORKFLOW_CHUNKS: readonly string[] = [
  // Consolidated offline runtime workflow bundles
  'offline-census-modals',
  'clinical-library-offline',
  // Offline persistence, sync queue, audit and error log sinks (SAVE-01..SAVE-06)
  'dailyRecordRepositoryWriteService',
  'dailyRecordRepositoryReadService',
  'dailyRecordRepositorySyncService',
  'dailyRecordRepositoryInitializationService',
  'dailyRecordDeletionService',
  'dexieDailyRecordOutbox',
  'dexieSyncQueueAuthorityAck',
  'writeAuditEventUseCase',
  'indexedDbErrorLogService',
  'auditService',
  'publicSyncQueue',
  // Callable runtime & auth helpers (owner-approved offline precache to prevent failed-import stalls)
  'vendor-firebase-functions',
  'shared-runtime-loaders',
  'nursingPasswordPolicy',
  'nursingAccountService',
  // Offline Census modals, row actions and deferred providers
  'ConfirmDialogRenderer',
  'TableConfigProvider',
  'PatientRowModals',
  'CensusExamOrderLauncher',
  'ExamRequestModal',
  'PatientActionMenuPanel',
  'CensusEmptyBedAdmissionModals',
  'DeliveryRoutePopoverPanel',
  'DeviceHistoryModal',
  'DeviceMenu',
  'DeviceDateConfigModal',
  'DeviceRetireModal',
  'DemographicsModal',
  'VitalsDetailModal',
  'ScoresDetailModal',
  'ClinicalAlertsModal',
  'StaffShiftDetailsModal',
  'PatientHistoryModal',
  'UserMenuPanel',
  // Offline Clinical Library tools
  'ClinicalLibraryDrawer',
  'LibraryExitConfirmation',
  'TransferCoverTool',
  'CriticalMedicationsTool',
  'InfusionCalculatorTool',
  'DosingCalculatorTool',
  'ScoresTool',
];

// Source module suffixes whose owning emitted chunk (even if Rollup names it index-* or public-*)
// must be included in the offline precache allowlist together with its static JS/CSS closure.
export const OFFLINE_MODULE_ROOTS: readonly string[] = [
  '/src/features/handoff/index.ts',
  '/src/features/clinical-library/public.ts',
  '/src/features/clinical-library/components/ClinicalLibraryDrawer.tsx',
  '/src/features/clinical-library/components/LibraryExitConfirmation.tsx',
  '/src/services/repositories/dailyRecordRepositoryWriteService.ts',
  '/src/services/repositories/dailyRecordRepositoryReadService.ts',
  '/src/services/repositories/dailyRecordRepositorySyncService.ts',
  '/src/services/repositories/dailyRecordRepositoryInitializationService.ts',
  '/src/services/repositories/dailyRecordDeletionService.ts',
  '/src/services/storage/sync/dexieDailyRecordOutbox.ts',
  '/src/services/storage/sync/dexieSyncQueueAuthorityAck.ts',
  '/src/services/storage/indexeddb/indexedDbErrorLogService.ts',
  '/src/application/audit/writeAuditEventUseCase.ts',
];

type Chunk = Pick<Rollup.OutputChunk, 'fileName' | 'imports' | 'isEntry'> & {
  facadeModuleId?: string | null;
  moduleIds?: readonly string[];
  viteMetadata?: {
    importedCss?: Set<string>;
  };
};

const normalizeManifestUrl = (url: string): string => url.replace(/^\//, '').split('?')[0];

const chunkMatchesModuleRoot = (chunk: Chunk, moduleRoots: readonly string[]): boolean => {
  const facade = chunk.facadeModuleId?.replace(/\\/g, '/');
  if (facade && moduleRoots.some(suffix => facade.endsWith(suffix))) return true;
  if (!chunk.moduleIds?.length) return false;
  return chunk.moduleIds.some(id => {
    const normalized = id.replace(/\\/g, '/');
    return moduleRoots.some(suffix => normalized.endsWith(suffix));
  });
};

export const collectAllowlistedPrecacheUrls = (
  chunks: readonly Chunk[],
  bootChunkNames: readonly string[] = OFFLINE_BOOT_CHUNKS,
  runtimeChunkNames: readonly string[] = OFFLINE_RUNTIME_WORKFLOW_CHUNKS,
  moduleRoots: readonly string[] = OFFLINE_MODULE_ROOTS,
  staticAssets: readonly string[] = OFFLINE_STATIC_ASSETS
): Set<string> => {
  const allowed = new Set<string>(staticAssets);
  const byName = new Map(chunks.map(chunk => [chunk.fileName, chunk]));
  const visited = new Set<string>();
  const chunkPrefixes = [...bootChunkNames, ...runtimeChunkNames];

  const visit = (fileName: string) => {
    if (visited.has(fileName)) return;
    visited.add(fileName);
    const chunk = byName.get(fileName);
    if (!chunk) return;
    allowed.add(chunk.fileName);
    if (chunk.viteMetadata?.importedCss) {
      for (const cssFile of chunk.viteMetadata.importedCss) {
        allowed.add(normalizeManifestUrl(cssFile));
      }
    }
    for (const dep of chunk.imports) {
      visit(dep);
    }
  };

  for (const chunk of chunks) {
    const isAllowedRoot =
      chunk.isEntry ||
      chunkPrefixes.some(name => chunk.fileName.startsWith(`assets/${name}-`)) ||
      chunkMatchesModuleRoot(chunk, moduleRoots);
    if (isAllowedRoot) {
      visit(chunk.fileName);
    }
  }

  return allowed;
};

export const filterPrecacheManifestByAllowlist = <Entry extends { url: string }>(
  chunks: readonly Chunk[],
  manifest: readonly Entry[],
  bootChunkNames: readonly string[] = OFFLINE_BOOT_CHUNKS,
  runtimeChunkNames: readonly string[] = OFFLINE_RUNTIME_WORKFLOW_CHUNKS,
  moduleRoots: readonly string[] = OFFLINE_MODULE_ROOTS,
  staticAssets: readonly string[] = OFFLINE_STATIC_ASSETS
): Entry[] => {
  const allowed = collectAllowlistedPrecacheUrls(
    chunks,
    bootChunkNames,
    runtimeChunkNames,
    moduleRoots,
    staticAssets
  );
  return manifest.filter(entry => allowed.has(normalizeManifestUrl(entry.url)));
};

export const assertPrecacheStaticImports = (
  chunks: readonly Chunk[],
  urls: readonly string[],
  bootChunkNames: readonly string[] = OFFLINE_BOOT_CHUNKS
) => {
  const missingRoots = bootChunkNames.filter(
    name => !chunks.some(chunk => chunk.fileName.startsWith(`assets/${name}-`))
  );
  if (missingRoots.length) {
    throw new Error(`Offline boot roots have no generated chunks: ${missingRoots.join(', ')}`);
  }
  const precached = new Set(urls.map(normalizeManifestUrl));
  const byName = new Map(chunks.map(chunk => [chunk.fileName, chunk]));
  const boot = new Set<string>();
  const visit = (name: string) => {
    if (boot.has(name)) return;
    boot.add(name);
    byName.get(name)?.imports.forEach(visit);
  };
  chunks
    .filter(
      chunk =>
        chunk.isEntry || bootChunkNames.some(name => chunk.fileName.startsWith(`assets/${name}-`))
    )
    .forEach(chunk => visit(chunk.fileName));
  const violations: string[] = [...boot]
    .filter(name => byName.has(name) && !precached.has(name))
    .map(name => `offline boot -> ${name}`);
  for (const chunk of chunks) {
    if (!precached.has(chunk.fileName)) continue;
    for (const dependency of chunk.imports) {
      if (!byName.has(dependency) || precached.has(dependency)) continue;
      const exception = PRECACHE_STATIC_IMPORT_EXCEPTIONS.find(entry =>
        dependency.startsWith(`assets/${entry.name}-`)
      );
      if (!exception || boot.has(chunk.fileName)) {
        violations.push(`${chunk.fileName} -> ${dependency}`);
      }
    }
  }
  if (violations.length) {
    throw new Error(
      `Precached chunks have uncached static imports. Precache them or defer their callers:\n${violations.join('\n')}`
    );
  }
};

export const createPrecacheGraphGuard = (
  bootChunkNames: readonly string[] = OFFLINE_BOOT_CHUNKS
) => {
  let chunks: Rollup.OutputChunk[] = [];
  const plugin: Plugin = {
    name: 'pwa-precache-static-import-guard',
    apply: 'build',
    generateBundle(_options, bundle) {
      chunks = Object.values(bundle).filter(output => output.type === 'chunk');
    },
  };
  const manifestTransform = async <Entry extends { url: string }>(manifest: Entry[]) => {
    const filteredManifest = filterPrecacheManifestByAllowlist(chunks, manifest, bootChunkNames);
    assertPrecacheStaticImports(
      chunks,
      filteredManifest.map(entry => entry.url),
      bootChunkNames
    );
    const scripts = new Map(chunks.map(chunk => [chunk.fileName, chunk.code]));
    const entries = filteredManifest.map(entry => {
      if (!/^assets\/[\w.-]+-[\w-]{8}\.js$/.test(entry.url)) return entry;
      const code = scripts.get(entry.url);
      if (!code) return entry;
      const references = Array.from(code.matchAll(/-([\w-]{8})\.js\b/g), match => match[1]);
      if (!references.length) return entry;
      return { ...entry, sha256: createHash('sha256').update(code).digest('base64'), references };
    });
    return { manifest: entries, warnings: [] };
  };
  return { plugin, manifestTransform };
};
