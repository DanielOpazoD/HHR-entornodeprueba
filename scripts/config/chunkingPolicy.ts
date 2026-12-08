import type { Rollup } from 'vite';

// Surviving modules of the former shared clinical-document chunk, measured from
// Rollup's generateBundle metadata before removing the template manager. Keep this
// boundary explicit: the feature also exports contracts used by census startup.
const clinicalDocumentsWorkspaceModules = new Set([
  '/src/features/clinical-documents/components/ClinicalDocumentImageEditor.tsx',
  '/src/features/clinical-documents/components/ClinicalDocumentIndicationsItems.tsx',
  '/src/features/clinical-documents/components/ClinicalDocumentIndicationsPanel.tsx',
  '/src/features/clinical-documents/components/ClinicalDocumentIndicationsPanelHeader.tsx',
  '/src/features/clinical-documents/components/ClinicalDocumentIndicationsTabSettings.tsx',
  '/src/features/clinical-documents/components/ClinicalDocumentPharmacyForms.tsx',
  '/src/features/clinical-documents/components/ClinicalDocumentPlanSection.tsx',
  '/src/features/clinical-documents/components/ClinicalDocumentRichTextEditor.tsx',
  '/src/features/clinical-documents/components/ClinicalDocumentSectionList.tsx',
  '/src/features/clinical-documents/components/ClinicalUpdateDateTimeHeader.tsx',
  '/src/features/clinical-documents/components/InlineEditableTitle.tsx',
  '/src/features/clinical-documents/components/clinicalDocumentSectionRendererRegistry.tsx',
  '/src/features/clinical-documents/contracts/clinicalDocumentAiImportContract.ts',
  '/src/features/clinical-documents/controllers/clinicalDocumentEditorInsertionController.ts',
  '/src/features/clinical-documents/controllers/clinicalDocumentEmptySectionTemplateController.ts',
  '/src/features/clinical-documents/controllers/clinicalDocumentFormattingContract.ts',
  '/src/features/clinical-documents/controllers/clinicalDocumentHtmlSanitizer.ts',
  '/src/features/clinical-documents/controllers/clinicalDocumentImageEditorController.ts',
  '/src/features/clinical-documents/controllers/clinicalDocumentIndentationController.ts',
  '/src/features/clinical-documents/controllers/clinicalDocumentIndicationsCatalogController.ts',
  '/src/features/clinical-documents/controllers/clinicalDocumentIndicationsCatalogModel.ts',
  '/src/features/clinical-documents/controllers/clinicalDocumentIndicationsController.ts',
  '/src/features/clinical-documents/controllers/clinicalDocumentMandatoryListShapeController.ts',
  '/src/features/clinical-documents/controllers/clinicalDocumentPasteController.ts',
  '/src/features/clinical-documents/controllers/clinicalDocumentPlanSectionController.ts',
  '/src/features/clinical-documents/controllers/clinicalDocumentPlanSectionDom.ts',
  '/src/features/clinical-documents/controllers/clinicalDocumentRichTextController.ts',
  '/src/features/clinical-documents/controllers/clinicalDocumentRichTextKeyboardController.ts',
  '/src/features/clinical-documents/controllers/clinicalDocumentSlashCommandController.ts',
  '/src/features/clinical-documents/domain/branding.ts',
  '/src/features/clinical-documents/domain/rules.ts',
  '/src/features/clinical-documents/hooks/useClinicalDocumentEditorHistory.ts',
  '/src/features/clinical-documents/hooks/useClinicalDocumentIndicationsCatalog.ts',
  '/src/features/clinical-documents/hooks/useClinicalDocumentRichTextEditorController.ts',
  '/src/features/clinical-documents/services/clinicalDocumentIndicationsCatalogOperations.ts',
  '/src/features/clinical-documents/services/clinicalDocumentIndicationsCatalogService.ts',
  '/src/features/clinical-documents/services/clinicalDocumentLoggers.ts',
  '/src/features/clinical-documents/services/clinicalDocumentPdfRenderService.ts',
  '/src/features/clinical-documents/services/clinicalDocumentPrintHtmlBuilder.ts',
  '/src/features/clinical-documents/services/clinicalDocumentPrintSupport.ts',
  '/src/features/clinical-documents/styles/clinicalDocumentSheet.css',
  '/src/features/clinical-documents/styles/clinicalDocumentSheet.css?raw',
  '/src/features/clinical-documents/services/clinicalAttachmentRuntime.ts',
  '/src/features/clinical-documents/services/ClinicalAttachmentRepository.ts',
  '/src/features/clinical-documents/controllers/clinicalAttachmentFilePolicy.ts',
  '/src/features/clinical-documents/controllers/clinicalAttachmentPathController.ts',
  '/src/features/clinical-documents/contracts/clinicalAttachmentRuntimeContracts.ts',
]);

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
    for (const imported of importsOf(id)) {
      visited.add(imported);
    }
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
// Rollup's natural split intact (avoiding manualChunks dependency capture) while letting Workbox
// and the bundle budget identify them unambiguously instead of generic index/public hashes.
const NAMED_ONLINE_BARREL_CHUNKS: ReadonlyArray<readonly [string, string]> = [
  ['/src/features/admin/index.ts', 'admin-views'],
  ['/src/features/admin/public.ts', 'admin-views'],
  ['/src/features/analytics/public.ts', 'analytics-view'],
  ['/src/features/backup/public.ts', 'backup-files-view'],
  ['/src/features/bookmarks/public.ts', 'bookmarks-bar'],
  ['/src/features/clinical-conflicts/public.ts', 'clinical-conflicts-action'],
  ['/src/features/reminders/public.ts', 'reminder-admin-view'],
  ['/src/features/clinical-documents/index.ts', 'clinical-documents-entry'],
  ['/src/features/clinical-documents/public.ts', 'clinical-documents-entry'],
  ['/src/features/clinical-library/quick-action.ts', 'clinical-library-quick-action'],
  ['/src/features/laboratory/quick-action.ts', 'laboratory-quick-action'],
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
  // Rollup clears facadeModuleId on admin's dynamic chunk when auditWorkbook shares exports with it.
  if (
    chunkInfo.moduleIds?.some(id => id.replace(/\\/g, '/').endsWith('/src/features/admin/index.ts'))
  ) {
    return 'assets/admin-views-[hash].js';
  }
  return 'assets/[name]-[hash].js';
};

const ONLINE_ONLY_ICON_OWNER_FRAGMENTS = [
  '/src/features/admin/',
  '/src/features/analytics/',
  '/src/features/audit-documents/',
  '/src/features/backup/',
  '/src/features/bookmarks/',
  '/src/features/clinical-conflicts/',
  '/src/features/clinical-documents/',
  '/src/features/document-scanner/',
  '/src/features/laboratory/',
  '/src/features/prescriptions/',
  '/src/features/radiology/',
  '/src/features/rayen-import/',
  '/src/features/reminders/',
  '/src/features/wound-care/',
  '/src/features/clinical-library/components/tools/MedifTool',
  '/src/features/clinical-library/components/tools/ClinicalFormTool',
  '/src/features/clinical-library/components/tools/pharmacy/',
  '/src/features/census/components/movements/transfer/TransferPaperwork',
  '/src/features/census/components/movements/transfer/TransferRowPaperworkModal',
  '/src/features/census/components/movements/transfer/TransferModalPaperworkSession',
  '/src/features/census/components/TransferPaperworkSettingsPanel',
  '/src/features/census/components/clinical-explorer/',
  '/src/features/census/components/patient-row/ClinicalPanel',
  '/src/features/census/components/patient-row/PatientDocumentManagerDialog',
  '/src/features/census/components/PatientHospitalizationReportsDialog',
] as const;

const OFFLINE_SHARED_LAYER0_PREFIXES = [
  '/src/utils/',
  '/src/constants/',
  '/src/domain/',
  '/src/schemas/',
  '/src/shared/',
  '/src/types/',
] as const;

const OFFLINE_SHARED_UI_PREFIXES = [
  '/src/components/ui/',
  '/src/components/shared/',
  '/src/components/modals/',
] as const;

const ONLINE_ONLY_SHARED_MODULE_FRAGMENTS = [
  '/clinicalDerived',
  '/clinicalCarryoverVerification',
  '/clinicalEnrichmentBatch',
  '/invalidClinicalEpisodePolicy',
  '/invalidEpisodePreviousDayCleanup',
  '/cudyrReport',
  '/cudyrRecovery',
  '/cudyrWorkbookSummary',
  '/cudyrEssentialWorkbook',
  '/cudyrSourceWorkbook',
  '/cudyrArchiveQueue',
  '/documentaryCudyr',
  '/parseVitalSigns',
  '/concurrencyGate',
  '/radiology',
  '/mmrad',
  '/dicom',
  '/terminologyService',
  '/fonasaDatabase',
  '/healthService',
  '/perfAuditReport',
  '/sendCensusEmail',
  '/auditWorkbook',
  '/clinicalForm',
  '/sicForm',
  '/medif',
  '/nursingAccount',
  '/nursingPassword',
  '/userSignature',
] as const;

const isOnlineOnlyIconImporter = (importerId: string): boolean => {
  const normalized = importerId.replace(/\\/g, '/');
  return ONLINE_ONLY_ICON_OWNER_FRAGMENTS.some(fragment => normalized.includes(fragment));
};

const isSharedOfflineModule = (
  moduleId: string,
  normalizedId: string,
  graph: Rollup.ManualChunkMeta | undefined,
  prefixes: readonly string[]
): boolean => {
  if (!graph || !prefixes.some(prefix => normalizedId.includes(prefix))) return false;
  if (ONLINE_ONLY_SHARED_MODULE_FRAGMENTS.some(fragment => normalizedId.includes(fragment))) {
    return false;
  }
  const info = graph.getModuleInfo(moduleId);
  if (!info || info.isEntry) return false;
  if ((info.dynamicImporters?.length ?? 0) > 0) return false;
  if (info.importers.length < 2) return false;
  return info.importers.some(importer => !isOnlineOnlyIconImporter(importer));
};

export const chunkForModule = (
  moduleId: string,
  graph?: Rollup.ManualChunkMeta
): string | undefined => {
  const normalizedId = moduleId.replace(/\\/g, '/');
  const inNodeModules = normalizedId.includes('/node_modules/');
  const startup =
    graph && !inNodeModules && /\/src\/[^?]+\.tsx?(\?|$)/.test(normalizedId)
      ? collectStartupModules(graph)
      : undefined;
  if (startup?.bootstrap.has(moduleId)) return 'app-bootstrap';
  // Both delayed readers also serve the authenticated census. Give their shared storage code an
  // offline chunk of its own so a role-cache read does not have to load the application shell.
  if (
    normalizedId.endsWith('/src/services/storage/indexeddb/indexedDbRecordService.ts') ||
    normalizedId.endsWith('/src/services/storage/indexeddb/indexedDbSettingsService.ts')
  )
    return 'local-record-store';
  if (
    clinicalDocumentsWorkspaceModules.has(normalizedId.slice(normalizedId.lastIndexOf('/src/')))
  ) {
    return 'clinical-documents-workspace';
  }
  // These dependencies belonged to precached chunks before this workspace split.
  // Reserve their existing owners so Rollup cannot absorb them into an online-only chunk.
  if (
    normalizedId.endsWith('/src/domain/clinical-documents/schema.ts') ||
    normalizedId.endsWith('/src/domain/clinical-documents/definitions.ts')
  )
    return 'census-view';
  if (normalizedId.endsWith('/src/components/ui/Time24Input.tsx')) return 'Time24Input';
  if (
    normalizedId.endsWith('/src/services/storage/firestore/firestoreDatabaseProvider.ts') ||
    normalizedId.endsWith('/src/services/infrastructure/db/FirestoreProvider.ts')
  ) {
    return 'firestoreDatabaseProvider';
  }
  const has = (fragment: string): boolean => normalizedId.includes(fragment);

  // Small runtime loaders and the shared extension bridge channel. Left to Rollup they
  // landed inside the online-only Rayen reconstruction chunk, so offline precached chunks
  // depended on it. Keep them in their own tiny shared chunk.
  if (
    has('/src/services/runtime/createCachedRuntimeLoader.ts') ||
    has('/src/services/firebase-runtime/santiagoCallableRouter.ts') ||
    has('/src/services/pdf/pdfJsTextRuntime.ts') ||
    has('/src/services/pdf/pdfTextExtractionRuntime.ts') ||
    has('/src/services/transport/extensionRequestChannel.ts') ||
    has('/src/utils/eloisaPersonName.ts') ||
    has('/src/utils/htmlEscape.ts')
  ) {
    return 'shared-runtime-loaders';
  }

  // Historical evidence is online-only, like its structural reconstruction owner.
  // Keep the shared resolver in that existing lazy chunk, outside offline census startup.
  if (
    has('/src/features/rayen-import/domain/enrichReportOnlyDischarges.ts') ||
    has('/src/features/rayen-import/domain/historicalReportEpisodeRecovery.ts') ||
    // Both daily and monthly recovery acquire documentary evidence only while Eloisa is online.
    has('/src/services/cudyr/cudyrMonthlyReportCapture.ts')
  ) {
    return 'replanRayenStructure';
  }

  // The audit download needs Eloísa and the extension online; it stays out of offline startup.
  if (has('/src/features/audit-documents/')) return 'audit-documents';

  if (startup?.login.has(moduleId)) return 'App';

  if (
    has('/src/components/layout/app-content/AppContentOverlays.tsx') ||
    has('/src/components/layout/app-content/appContentOverlaysController.ts')
  ) {
    return undefined;
  }

  if (
    has('/src/app-shell/runtime/AuthenticatedAppShell.tsx') ||
    has('/src/app-shell/runtime/useAuthenticatedAppRuntime.ts') ||
    has('/src/components/layout/AppContent.tsx') ||
    has('/src/components/layout/app-content/') ||
    has('/src/components/AppProviders.tsx') ||
    has('/src/context/CensusContext.tsx')
  ) {
    return 'app-authenticated-shell';
  }

  // Collapse multi-importer shared offline modules along the codebase's strict layer DAG
  // (Layer 0 pure core + Layer 4 shared UI) so high-RTT satellite links do not install/fetch
  // dozens of 0.1-3 KiB micro-chunks while guaranteeing zero circular chunks and zero
  // online-only capture.
  if (!inNodeModules && graph) {
    if (isSharedOfflineModule(moduleId, normalizedId, graph, OFFLINE_SHARED_LAYER0_PREFIXES)) {
      return 'offline-shared-core';
    }
    if (isSharedOfflineModule(moduleId, normalizedId, graph, OFFLINE_SHARED_UI_PREFIXES)) {
      return 'offline-shared-ui';
    }
  }

  if (
    normalizedId.includes('vite/preload-helper') ||
    normalizedId.includes('\u0000vite/preload-helper') ||
    normalizedId.includes('vite/modulepreload-polyfill') ||
    normalizedId.includes('\u0000vite/modulepreload-polyfill')
  ) {
    return 'vendor-preload';
  }

  if (
    normalizedId.includes('commonjsHelpers.js') ||
    normalizedId.includes('\u0000commonjsHelpers.js') ||
    normalizedId.includes('commonjs-dynamic-modules')
  ) {
    return 'vendor-cjs-helpers';
  }

  if (inNodeModules) {
    // Imaging is explicitly opened; keep its renderer, parser and codecs out of census startup.
    if (has('/node_modules/@cornerstonejs/core/')) return 'vendor-dicom-core';
    if (has('/node_modules/@cornerstonejs/tools/')) return 'vendor-dicom-tools';
    if (has('/node_modules/@kitware/')) return 'vendor-dicom-vtk';
    if (has('/node_modules/@cornerstonejs/dicom-image-loader/')) return 'vendor-dicom-loader';
    if (
      has('/node_modules/@cornerstonejs/') ||
      has('/node_modules/dicom-parser/') ||
      has('/node_modules/jpeg-lossless-decoder-js/') ||
      has('/node_modules/gl-matrix/') ||
      has('/node_modules/comlink/')
    )
      return 'vendor-dicom-vtk';
    // React + error-boundary context + tiny lucide-react icon factory live together in
    // vendor-react. Individual icons (`lucide-react/dist/esm/icons/*.js`, rewritten by
    // lucideDirectImportPlugin) are placed by importer tier:
    // - startup/login icons stay in vendor-react (tiny ~5 KiB, zero extra startup requests)
    // - shared offline workspace icons group into vendor-icons-workspace (prevents both
    //   dozens of tiny 300 B files and absorption into online-only manual chunks like
    //   clinical-documents-workspace)
    // - single-consumer and online-only icons stay undefined so Rollup colocates them with
    //   their consumer chunks, keeping admin/DICOM/clinical-doc icons out of precache.
    if (
      has('/node_modules/react/') ||
      has('/node_modules/react-dom/') ||
      has('/node_modules/react-error-boundary/') ||
      has('/node_modules/lucide-react/dist/esm/createLucideIcon') ||
      has('/node_modules/lucide-react/dist/esm/defaultAttributes') ||
      has('/node_modules/lucide-react/dist/esm/shared/')
    ) {
      return 'vendor-react';
    }

    if (has('/node_modules/lucide-react/dist/esm/icons/') && graph) {
      const importers = graph.getModuleInfo(moduleId)?.importers ?? [];
      if (importers.length > 0) {
        const startupModules = collectStartupModules(graph);
        if (
          importers.some(
            importer => startupModules.bootstrap.has(importer) || startupModules.login.has(importer)
          )
        ) {
          return 'vendor-react';
        }
        if (
          importers.length > 1 &&
          importers.some(importer => !isOnlineOnlyIconImporter(importer))
        ) {
          return 'vendor-icons-workspace';
        }
      }
    }

    if (has('/node_modules/@tanstack/react-query/') || has('/node_modules/@tanstack/query-core/')) {
      return 'vendor-query';
    }

    if (has('/node_modules/dexie/')) {
      return 'vendor-localdb';
    }

    if (has('/node_modules/zod/')) {
      return 'vendor-zod';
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

      // Keep app + auth together. Splitting them created a vendor↔vendor cycle
      // in production (`vendor-firebase-core` <-> `vendor-firebase-auth`) that
      // crashed Netlify before the app could paint.
      return 'vendor-firebase-core';
    }

    if (has('/node_modules/heic2any/')) {
      return 'vendor-heic2any';
    }

    if (has('/node_modules/pdfjs-dist/')) {
      return 'vendor-pdfjs';
    }

    if (
      has('/node_modules/jszip/') ||
      has('/node_modules/pako/') ||
      has('/node_modules/crc32-stream/') ||
      has('/node_modules/compress-commons/')
    ) {
      return 'vendor-excel-zip';
    }
    if (has('/node_modules/pdf-lib/')) {
      return 'vendor-pdf-lib';
    }

    if (has('/node_modules/jspdf-autotable/')) {
      return 'vendor-pdf-table';
    }

    if (has('/node_modules/jspdf/')) {
      return 'vendor-pdf-core';
    }

    // jsPDF imports its SVG renderer (canvg, with its core-js polyfills) and DOMPurify only from
    // addSvgAsImage() and html(), which HHR never calls. Unnamed, they became generic chunks
    // (index.es, purify.es) in the install-time precache, although their only importer is the
    // online-only jsPDF chunk. The vendor-pdf- prefix keeps them online-only with jsPDF.
    if (has('/node_modules/canvg/')) {
      return 'vendor-pdf-canvg';
    }

    if (has('/node_modules/dompurify/')) {
      return 'vendor-pdf-purify';
    }
  }

  return undefined;
};
