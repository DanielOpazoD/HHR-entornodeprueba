import type { Rollup } from 'vite';

// Reserve the two public startup graphs before Rollup can put shared dependencies in the
// authenticated shell. The index entry itself stays in its own chunk for Vite's HTML integration.
const startupModulesByBuild = new WeakMap<
  Rollup.GetModuleInfo,
  { bootstrap: ReadonlySet<string>; login: ReadonlySet<string> }
>();

const staticImportsOf = (
  modules: Iterable<string>,
  importsOf: (id: string) => readonly string[]
): Set<string> => {
  const visited = new Set(modules);
  for (const id of visited) {
    for (const imported of importsOf(id)) visited.add(imported);
  }
  return visited;
};

const collectStartupModules = ({ getModuleIds, getModuleInfo }: Rollup.ManualChunkMeta) => {
  const known = startupModulesByBuild.get(getModuleInfo);
  if (known) return known;

  const importsOf = (id: string) => getModuleInfo(id)?.importedIds ?? [];
  const modules = [...getModuleIds()];
  const entries = modules.filter(id => getModuleInfo(id)?.isEntry).flatMap(importsOf);
  const bootstrap = staticImportsOf(entries.flatMap(importsOf), importsOf);
  for (const entry of entries) bootstrap.delete(entry);
  const login = staticImportsOf(
    modules.filter(id => /[/\\]src[/\\]App\.tsx$/.test(id)),
    importsOf
  );
  const startup = { bootstrap, login };
  startupModulesByBuild.set(getModuleInfo, startup);
  return startup;
};

// Dynamic barrel entries whose chunks are online-only. Naming them via chunkFileNames keeps
// Rollup's natural split intact while letting Workbox and the bundle budget identify them cleanly.
const NAMED_ONLINE_BARREL_CHUNKS: ReadonlyArray<readonly [string, string]> = [
  ['/src/features/admin/index.ts', 'admin-views'],
  ['/src/features/analytics/public.ts', 'analytics-view'],
  ['/src/features/backup/public.ts', 'backup-files-view'],
  ['/src/features/bookmarks/public.ts', 'bookmarks-bar'],
  ['/src/features/clinical-conflicts/public.ts', 'clinical-conflicts-action'],
  ['/src/features/reminders/public.ts', 'reminder-admin-view'],
  ['/src/features/clinical-documents/index.ts', 'clinical-documents-entry'],
  ['/src/features/clinical-library/quick-action.ts', 'clinical-library-quick-action'],
];

export const chunkFileNameForChunk = (
  chunkInfo: Pick<Rollup.PreRenderedChunk, 'facadeModuleId'> & {
    moduleIds?: readonly string[];
  }
): string => {
  const facadeId = chunkInfo.facadeModuleId?.replace(/\\/g, '/');
  if (facadeId) {
    const match = NAMED_ONLINE_BARREL_CHUNKS.find(([suffix]) => facadeId.endsWith(suffix));
    if (match) return `assets/${match[1]}-[hash].js`;
  }
  if (
    chunkInfo.moduleIds?.some(id => id.replace(/\\/g, '/').endsWith('/src/features/admin/index.ts'))
  ) {
    return 'assets/admin-views-[hash].js';
  }
  return 'assets/[name]-[hash].js';
};

// Folder-level online-only boundaries: modules imported solely from these trees never enter
// offline shared chunks or precache.
const ONLINE_ONLY_IMPORTER_PATTERN =
  /\/src\/features\/(?:admin|analytics|audit-documents|backup|bookmarks|clinical-conflicts|clinical-documents|document-scanner|laboratory|prescriptions|radiology|rayen-import|reminders|wound-care)\/|\/src\/features\/clinical-library\/components\/tools\/(?:MedifTool|ClinicalFormTool|pharmacy\/)|\/src\/features\/census\/components\/(?:movements\/transfer\/Transfer(?:Paperwork|RowPaperworkModal|ModalPaperworkSession)|TransferPaperworkSettingsPanel|clinical-explorer\/|patient-row\/(?:ClinicalPanel|PatientDocumentManagerDialog)|PatientHospitalizationReportsDialog)/;

// Clinical documents entrypoints and independently lazy services stay outside the workspace chunk.
const CLINICAL_DOCUMENTS_NON_WORKSPACE_PATTERN =
  /\/src\/features\/clinical-documents\/(?:index\.ts|public\.ts|components\/ClinicalDocumentsModal\.tsx|contracts\/clinicalDocumentsPatientContract\.ts|services\/(?:ieehPdfService|clinicalDocumentPdfService)\.ts)|clinicalDocumentAi/;

// Offline clinical library calculators & shared tool frame (excludes drawer/quick-action barrels and online PDF/form tools).
const CLINICAL_LIBRARY_OFFLINE_PATTERN =
  /\/src\/features\/clinical-library\/components\/(?:LibraryExitConfirmation|tools\/(?:ToolFrame|ToolField|FluidBalanceDetail|TransferCoverTool|CriticalMedicationsTool|InfusionCalculatorTool|DosingCalculatorTool|ScoresTool))\.tsx$/;

const OFFLINE_SHARED_BUCKETS: ReadonlyArray<{
  chunk: string;
  prefixes: readonly string[];
}> = [
  {
    chunk: 'offline-shared-core',
    prefixes: [
      '/src/utils/',
      '/src/constants/',
      '/src/domain/',
      '/src/schemas/',
      '/src/shared/',
      '/src/types/',
      '/src/services/repositories/contracts/',
    ],
  },
  {
    // Leaf offline services strictly above Layer 0 and strictly below repositories/indexeddb/UI shell
    // (guarantees zero chunk cycles with local-record-store, firestoreDatabaseProvider, or app-authenticated-shell).
    chunk: 'offline-shared-services',
    prefixes: [
      '/src/services/utils/',
      '/src/services/calculations/',
      '/src/services/staff/',
      '/src/services/terminology/',
      '/src/services/print/',
      '/src/services/table/',
      '/src/services/observability/',
      '/src/services/session/',
      '/src/services/handoff/',
    ],
  },
  {
    chunk: 'offline-shared-ui',
    prefixes: ['/src/components/ui/', '/src/components/shared/'],
  },
];

// Modules inside shared folders that belong strictly to online-only flows or dedicated runtime boundaries.
const ONLINE_ONLY_SHARED_MODULE_PATTERN =
  /\/(?:clinicalDerived|clinicalCarryoverVerification|clinicalEnrichmentBatch|invalidClinicalEpisodePolicy|invalidEpisodePreviousDayCleanup|cudyrReport|cudyrRecovery|cudyrEssentialWorkbook|cudyrSourceWorkbook|cudyrArchiveQueue|documentaryCudyr|parseVitalSigns|concurrencyGate|radiology|mmrad|dicom|healthService|perfAuditReport|sendCensusEmail|censusEmail|auditWorkbook|clinicalForm|sicForm|medif|nursingAccount|nursingPassword|userSignature|signatureImageUtils|signaturePlacementUtils|DraggableSignatureBox|DraggableInlineSignatureItem|excelValidation|domain\/clinical-documents\/(?:versionHistory|runtimeContracts|compatibility)|services\/(?:backup|email|exporters|integrations|user-profile|auth\/auth|firebase-runtime\/)|application\/(?:backup-export|cudyr\/|handoff\/)|hooks\/use(?:CensusEmail|Signature|Backup|Laboratory|WoundCare|Prescription|ClinicalDocument|Reminder|Bookmark|Admin))/i;

const isOnlineOnlyImporter = (importerId: string): boolean =>
  ONLINE_ONLY_IMPORTER_PATTERN.test(importerId.replace(/\\/g, '/'));

const resolveOfflineSharedChunk = (
  moduleId: string,
  normalizedId: string,
  graph: Rollup.ManualChunkMeta
): string | undefined => {
  const bucket = OFFLINE_SHARED_BUCKETS.find(({ prefixes }) =>
    prefixes.some(prefix => normalizedId.includes(prefix))
  );
  if (!bucket || ONLINE_ONLY_SHARED_MODULE_PATTERN.test(normalizedId)) return undefined;
  const info = graph.getModuleInfo(moduleId);
  if (
    !info ||
    info.isEntry ||
    (info.dynamicImporters?.length ?? 0) > 0 ||
    (info.importers?.length ?? 0) < 2
  ) {
    return undefined;
  }
  return info.importers.some(importer => !isOnlineOnlyImporter(importer))
    ? bucket.chunk
    : undefined;
};

const SHARED_RUNTIME_LOADERS = [
  '/src/services/pdf/pdfJsTextRuntime.ts',
  '/src/services/pdf/pdfTextExtractionRuntime.ts',
  '/src/services/transport/extensionRequestChannel.ts',
  '/src/utils/eloisaPersonName.ts',
  '/src/utils/htmlEscape.ts',
] as const;

const VENDOR_RULES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['vendor-charts-d3', ['/node_modules/d3-', '/node_modules/internmap/']],
  ['vendor-dicom-core', ['/node_modules/@cornerstonejs/core/']],
  ['vendor-dicom-tools', ['/node_modules/@cornerstonejs/tools/']],
  ['vendor-dicom-loader', ['/node_modules/@cornerstonejs/dicom-image-loader/']],
  [
    'vendor-dicom-vtk',
    [
      '/node_modules/@kitware/',
      '/node_modules/@cornerstonejs/',
      '/node_modules/dicom-parser/',
      '/node_modules/jpeg-lossless-decoder-js/',
      '/node_modules/gl-matrix/',
      '/node_modules/comlink/',
    ],
  ],
  [
    'vendor-react',
    [
      '/node_modules/clsx/',
      '/node_modules/react/',
      '/node_modules/react-dom/',
      '/node_modules/react-error-boundary/',
      '/node_modules/lucide-react/dist/esm/createLucideIcon',
      '/node_modules/lucide-react/dist/esm/defaultAttributes',
      '/node_modules/lucide-react/dist/esm/shared/',
    ],
  ],
  ['vendor-query', ['/node_modules/@tanstack/react-query/', '/node_modules/@tanstack/query-core/']],
  ['vendor-localdb', ['/node_modules/dexie/']],
  ['vendor-zod', ['/node_modules/zod/']],
  ['vendor-heic2any', ['/node_modules/heic2any/']],
  ['vendor-pdfjs', ['/node_modules/pdfjs-dist/']],
  ['vendor-pdf-pako', ['/node_modules/pdf-lib/node_modules/pako/']],
  ['vendor-pdf-lib', ['/node_modules/pdf-lib/', '/node_modules/@pdf-lib/']],
  [
    'vendor-excel-zip',
    [
      '/node_modules/jszip/',
      '/node_modules/pako/',
      '/node_modules/crc32-stream/',
      '/node_modules/compress-commons/',
    ],
  ],
  ['vendor-pdf-table', ['/node_modules/jspdf-autotable/']],
  ['vendor-pdf-core', ['/node_modules/jspdf/']],
];

const resolveVendorChunk = (
  moduleId: string,
  normalizedId: string,
  graph: Rollup.ManualChunkMeta | undefined
): string | undefined => {
  const has = (fragment: string): boolean => normalizedId.includes(fragment);

  for (const [chunkName, fragments] of VENDOR_RULES) {
    if (fragments.some(has)) return chunkName;
  }

  if (has('/node_modules/lucide-react/dist/esm/icons/') && graph) {
    const importers = graph.getModuleInfo(moduleId)?.importers ?? [];
    if (importers.length > 0) {
      const startup = collectStartupModules(graph);
      if (importers.some(imp => startup.bootstrap.has(imp) || startup.login.has(imp))) {
        return 'vendor-react';
      }
      // A shared icon must not pull one feature's entire workspace into another.
      // Icons used exclusively by online-only features stay out of offline precache.
      if (importers.length > 1) {
        return importers.every(isOnlineOnlyImporter)
          ? 'vendor-icons-online'
          : 'vendor-icons-workspace';
      }
    }
  }

  if (has('/node_modules/firebase/') || has('/node_modules/@firebase/')) {
    if (
      has('/node_modules/firebase/firestore') ||
      has('/node_modules/@firebase/firestore') ||
      has('/node_modules/@firebase/webchannel-wrapper')
    ) {
      return 'vendor-firebase-firestore';
    }
    if (has('/node_modules/firebase/functions') || has('/node_modules/@firebase/functions')) {
      return 'vendor-firebase-functions';
    }
    if (has('/node_modules/firebase/storage') || has('/node_modules/@firebase/storage')) {
      return 'vendor-firebase-aux';
    }
    if (has('/node_modules/firebase/app-check') || has('/node_modules/@firebase/app-check')) {
      return 'vendor-firebase-app-check';
    }
    // Keep app + auth together to avoid a vendor-firebase-core <-> vendor-firebase-auth cycle.
    return 'vendor-firebase-core';
  }

  return undefined;
};

export const chunkForModule = (
  moduleId: string,
  graph?: Rollup.ManualChunkMeta
): string | undefined => {
  const normalizedId = moduleId.replace(/\\/g, '/');
  const inNodeModules = normalizedId.includes('/node_modules/');
  const has = (fragment: string): boolean => normalizedId.includes(fragment);

  const startup =
    graph && !inNodeModules && /\/src\/[^?]+\.tsx?(\?|$)/.test(normalizedId)
      ? collectStartupModules(graph)
      : undefined;
  if (startup?.bootstrap.has(moduleId)) return 'app-bootstrap';

  if (
    normalizedId.endsWith('/src/services/storage/indexeddb/indexedDbRecordEvents.ts') ||
    normalizedId.endsWith('/src/services/storage/indexeddb/indexedDbRecordService.ts') ||
    normalizedId.endsWith('/src/services/storage/indexeddb/indexedDbSettingsService.ts')
  ) {
    return 'local-record-store';
  }

  const normalizedWithoutQuery = normalizedId.split('?')[0];
  if (
    normalizedWithoutQuery.endsWith('/src/hooks/useDocumentSignatureSelection.ts') ||
    normalizedWithoutQuery.endsWith('/src/hooks/useUserSignatureImage.ts') ||
    normalizedWithoutQuery.endsWith('/src/components/shared/DraggableInlineSignatureItem.tsx')
  )
    return 'document-signature';

  if (
    normalizedWithoutQuery.includes('/src/features/clinical-documents/') &&
    !CLINICAL_DOCUMENTS_NON_WORKSPACE_PATTERN.test(normalizedWithoutQuery)
  ) {
    return 'clinical-documents-workspace';
  }

  // The census reads badge counts before anyone opens the document editor.
  if (normalizedId.endsWith('/src/services/repositories/clinicalDocumentStore.ts'))
    return 'clinicalDocumentStore';

  if (
    normalizedId.endsWith('/src/domain/clinical-documents/schema.ts') ||
    normalizedId.endsWith('/src/domain/clinical-documents/definitions.ts')
  ) {
    return 'census-view';
  }
  if (normalizedId.endsWith('/src/components/ui/Time24Input.tsx')) return 'offline-shared-ui';
  if (
    normalizedId.endsWith('/src/features/census/controllers/controllerResult.ts') ||
    normalizedId.endsWith('/src/utils/strictIsoInstant.ts')
  )
    return 'offline-shared-core';
  if (
    normalizedId.endsWith('/src/services/storage/syncErrorCatalog.ts') ||
    normalizedId.endsWith('/src/services/repositories/conflictResolutionUtils.ts') ||
    normalizedId.endsWith('/src/services/repositories/conflictResolutionMovementMergePolicy.ts') ||
    normalizedId.endsWith('/src/services/repositories/dailyRecordClinicalDomainService.ts') ||
    normalizedId.endsWith('/src/services/repositories/dailyRecordClinicalAuthorityPolicy.ts')
  ) {
    return 'offline-shared-services';
  }
  if (
    normalizedId.endsWith('/src/services/storage/firestore/firestoreDatabaseProvider.ts') ||
    normalizedId.endsWith('/src/services/storage/firestore/FirestoreProvider.ts') ||
    normalizedId.endsWith('/src/services/storage/firestore/firestoreServiceRuntime.ts')
  ) {
    return 'firestoreDatabaseProvider';
  }
  if (normalizedId.endsWith('/src/services/storage/firestore/firestoreCatalogService.ts')) {
    return 'firestoreCatalogService';
  }
  if (
    normalizedWithoutQuery.includes('/src/services/storage/firestore/') &&
    !normalizedWithoutQuery.endsWith('/clinicalDerivedEpisodeReader.ts')
  ) {
    return 'firestore-record-store';
  }
  if (SHARED_RUNTIME_LOADERS.some(has)) return 'shared-runtime-loaders';
  // Share a single request for the small rules needed at capture time.
  if (
    has('/src/features/rayen-import/contracts/clinicalReadError.ts') ||
    has('/src/features/rayen-import/domain/rayenSyncHistory.ts') ||
    has('/src/features/rayen-import/domain/cmaAdmissionReview.ts')
  )
    return 'rayenSyncRules';
  if (
    has('/src/features/rayen-import/domain/enrichReportOnlyDischarges.ts') ||
    has('/src/features/rayen-import/domain/historicalReportEpisodeRecovery.ts') ||
    has('/src/services/cudyr/cudyrMonthlyReportCapture.ts')
  ) {
    return 'replanRayenStructure';
  }
  // The offline handoff needs both calculations, independently of the CUDYR screens.
  if (has('/src/services/cudyr/CudyrScoreUtils.ts') || has('/src/services/cudyr/cudyrSummary.ts'))
    return 'cudyrSummary';
  if (has('/src/features/audit-documents/')) return 'audit-documents';
  // Keep the menu controls shared by both shells independent of the login bundle.
  if (
    has('/src/components/layout/date-strip/actions/') ||
    has('/src/components/layout/date-strip/DateStripButtonControls.tsx') ||
    has('/src/components/layout/date-strip/CensusOptionsMenu.tsx') ||
    has('/src/hooks/useDropdownMenu.ts') ||
    has('/src/hooks/usePortalPopoverRuntime.ts')
  )
    return 'toolbar-controls';
  if (startup?.login.has(moduleId)) return 'App';
  if (has('/src/components/layout/app-content/AppContentOverlays.tsx')) return undefined;

  if (
    has('/src/app-shell/runtime/AuthenticatedAppShell.tsx') ||
    has('/src/app-shell/runtime/useAuthenticatedAppRuntime.ts') ||
    has('/src/components/layout/AppContent.tsx') ||
    has('/src/components/layout/app-content/') ||
    has('/src/components/AppProviders.tsx') ||
    has('/src/hooks/useMoaVisibility.ts') ||
    has('/src/hooks/useSyncQueueAlertCounts.ts') ||
    has('/src/context/CensusContext.tsx')
  ) {
    return 'app-authenticated-shell';
  }

  if (!inNodeModules && graph) {
    if (CLINICAL_LIBRARY_OFFLINE_PATTERN.test(normalizedWithoutQuery)) {
      return 'clinical-library-offline';
    }
    const shared = resolveOfflineSharedChunk(moduleId, normalizedId, graph);
    if (shared) return shared;
  }

  // Keep the small bundler helpers together, independent of React and feature chunks.
  if (
    has('vite/preload-helper') ||
    has('vite/modulepreload-polyfill') ||
    has('commonjsHelpers.js') ||
    has('commonjs-dynamic-modules')
  )
    return 'vendor-runtime';

  return inNodeModules ? resolveVendorChunk(moduleId, normalizedId, graph) : undefined;
};
