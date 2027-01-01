import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { chunkForModule, isOnlineOnlyImporter } from '../../../scripts/config/chunkingPolicy';
import { rewriteLucideNamedImports } from '../../../scripts/config/lucideDirectImportPlugin';
import { ONLINE_ONLY_PRECACHE_PATTERNS } from '../../../scripts/config/onlineOnlyAssets.mjs';
import { listProductionSources } from '../../../scripts/lib/sourceModules.mjs';

describe('chunkingPolicy', () => {
  it('keeps offline CUDYR calculations together without the online reports', () => {
    const folder = '/repo/src/services/cudyr/';
    expect(chunkForModule(folder + 'CudyrScoreUtils.ts')).toBe('cudyrSummary');
    expect(chunkForModule(folder + 'cudyrSummary.ts')).toBe('cudyrSummary');
    expect(chunkForModule('/repo/src/features/cudyr/services/cudyrReportLoader.ts')).not.toBe(
      'cudyrSummary'
    );
  });

  it('never assigns app-level source modules to manual chunks', () => {
    const appPaths = [
      '/repo/src/features/census/context/censusActionContexts.ts',
      '/repo/src/features/census/components/patient-row/PatientRow.tsx',
      '/repo/src/features/census/controllers/patientMovementController.ts',
      '/repo/src/features/clinical-documents/components/ClinicalDocumentsModal.tsx',
      '/repo/src/application/backup-export/backupExportArchiveUseCases.ts',
      '/repo/src/features/wound-care/services/backupStorageRuntimeSupport.ts',
    ];
    for (const p of appPaths) {
      expect(chunkForModule(p), `${p} should NOT be manually chunked`).toBeUndefined();
    }
  });

  it('allows a targeted manual chunk for the authenticated app shell tree', () => {
    expect(chunkForModule('/repo/src/app-shell/runtime/AuthenticatedAppShell.tsx')).toBe(
      'app-authenticated-shell'
    );
    expect(chunkForModule('/repo/src/app-shell/runtime/useAuthenticatedAppRuntime.ts')).toBe(
      'app-authenticated-shell'
    );
    expect(chunkForModule('/repo/src/components/layout/app-content/useAppContentRuntime.ts')).toBe(
      'app-authenticated-shell'
    );
  });

  it('keeps shared controls with their consumers and record events below the shell', () => {
    expect(chunkForModule('/repo/src/components/layout/date-strip/actions/EmailDropdown.tsx')).toBe(
      'toolbar-controls'
    );
    // The menu controls read the layer scale: left in the login bundle it closes a chunk cycle.
    expect(chunkForModule('/repo/src/shared/ui/layering.ts')).toBe('toolbar-controls');
    expect(chunkForModule('/repo/src/components/ui/Time24Input.tsx')).toBe('offline-shared-ui');
    expect(chunkForModule('/repo/src/features/census/controllers/controllerResult.ts')).toBe(
      'offline-shared-core'
    );
    for (const hook of ['useSyncQueueAlertCounts', 'useMoaVisibility']) {
      expect(chunkForModule(`/repo/src/hooks/${hook}.ts`)).toBe('app-authenticated-shell');
    }
    expect(chunkForModule('/repo/src/services/storage/indexeddb/indexedDbRecordEvents.ts')).toBe(
      'local-record-store'
    );
  });

  it('claims what the entry imports statically before a manual chunk can absorb it', () => {
    const importedIds: Record<string, string[]> = {
      '/repo/index.html': ['/repo/src/index.tsx'],
      '/repo/src/index.tsx': [
        '/repo/src/shared/runtime/perfAudit.ts',
        '/repo/node_modules/react/index.js',
      ],
      '/repo/src/shared/runtime/perfAudit.ts': [],
      '/repo/src/App.tsx': [
        '/repo/src/config/queryClient.ts',
        '/repo/src/services/runtime/createCachedRuntimeLoader.ts',
        '/repo/src/services/firebase-runtime/santiagoCallableRouter.ts',
      ],
      '/repo/src/config/queryClient.ts': [],
      '/repo/src/app-shell/runtime/AuthenticatedAppShell.tsx': [
        '/repo/src/shared/runtime/perfAudit.ts',
        '/repo/src/services/storage/sync/index.ts',
        '/repo/src/config/queryClient.ts',
      ],
    };
    const graph = {
      getModuleIds: () => Object.keys(importedIds).values(),
      getModuleInfo: (id: string) =>
        ({ isEntry: id === '/repo/index.html', importedIds: importedIds[id] ?? [] }) as never,
    };

    expect(chunkForModule('/repo/src/index.tsx', graph)).toBeUndefined();
    expect(chunkForModule('/repo/src/shared/runtime/perfAudit.ts', graph)).toBe('app-bootstrap');
    expect(chunkForModule('/repo/src/config/queryClient.ts', graph)).toBe('App');
    // The callable router imports functionsRuntime from App. Splitting it off creates a cycle.
    expect(
      chunkForModule('/repo/src/services/firebase-runtime/santiagoCallableRouter.ts', graph)
    ).toBe('App');
    expect(chunkForModule('/repo/src/services/runtime/createCachedRuntimeLoader.ts', graph)).toBe(
      'App'
    );
    expect(chunkForModule('/repo/node_modules/react/index.js', graph)).toBe('vendor-react');
    expect(chunkForModule('/repo/src/app-shell/runtime/AuthenticatedAppShell.tsx', graph)).toBe(
      'app-authenticated-shell'
    );
    expect(chunkForModule('/repo/src/services/storage/sync/index.ts', graph)).toBeUndefined();
  });

  it('keeps non-critical global overlays and domain providers outside the authenticated shell manual chunk', () => {
    expect(
      chunkForModule('/repo/src/components/layout/app-content/AppContentOverlays.tsx')
    ).toBeUndefined();
    expect(
      chunkForModule('/repo/src/features/reminders/context/ReminderCenterContext.tsx')
    ).toBeUndefined();
  });

  it('splits heavyweight vendor capabilities by runtime concern', () => {
    expect(chunkForModule('/repo/node_modules/firebase/auth/dist/index.esm.js')).toBe(
      'vendor-firebase-core'
    );
    expect(chunkForModule('/repo/node_modules/firebase/firestore/dist/index.mjs')).toBe(
      'vendor-firebase-firestore'
    );
    expect(
      chunkForModule(
        '/repo/node_modules/@firebase/webchannel-wrapper/dist/webchannel-blob/esm/webchannel_blob_es2018.js'
      )
    ).toBe('vendor-firebase-firestore');
    expect(chunkForModule('/repo/node_modules/@tanstack/react-query/build/modern/index.js')).toBe(
      'vendor-query'
    );
    expect(chunkForModule('/repo/node_modules/@tanstack/query-core/build/modern/index.js')).toBe(
      'vendor-query'
    );
    expect(chunkForModule('/repo/node_modules/firebase/storage/dist/index.mjs')).toBe(
      'vendor-firebase-aux'
    );
    expect(chunkForModule('/repo/node_modules/firebase/functions/dist/index.mjs')).toBe(
      'vendor-firebase-functions'
    );
    expect(chunkForModule('/repo/node_modules/firebase/app-check/dist/index.mjs')).toBe(
      'vendor-firebase-app-check'
    );
    for (const shared of [
      'src/services/pdf/pdfJsTextRuntime.ts',
      'src/services/pdf/pdfTextExtractionRuntime.ts',
      'src/services/transport/extensionRequestChannel.ts',
      'src/utils/eloisaPersonName.ts',
    ]) {
      expect(chunkForModule(`/repo/${shared}`), shared).toBe('shared-runtime-loaders');
    }
    expect(chunkForModule('/repo/node_modules/jspdf/dist/jspdf.es.min.js')).toBe('vendor-pdf-core');
    expect(chunkForModule('/repo/node_modules/pdfjs-dist/legacy/build/pdf.mjs')).toBe(
      'vendor-pdfjs'
    );
    expect(chunkForModule('/repo/node_modules/heic2any/dist/heic2any.min.js')).toBe(
      'vendor-heic2any'
    );
  });

  it('shares one runtime for the preload and CommonJS helpers, separate from React', () => {
    expect(chunkForModule('\u0000vite/preload-helper.js')).toBe('vendor-runtime');
    expect(chunkForModule('\u0000commonjsHelpers.js')).toBe('vendor-runtime');
    expect(chunkForModule('/repo/node_modules/.vite/deps/commonjsHelpers.js')).toBe(
      'vendor-runtime'
    );
    expect(
      chunkForModule('/repo/node_modules/react-error-boundary/dist/react-error-boundary.js')
    ).toBe('vendor-react');
  });

  it('isolates the clinical documents workspace without capturing census-facing document contracts', () => {
    for (const file of [
      'components/ClinicalDocumentRichTextEditor.tsx',
      'services/clinicalDocumentPdfRenderService.ts',
      'styles/clinicalDocumentSheet.css',
      'styles/clinicalDocumentSheet.css?raw',
    ]) {
      expect(chunkForModule(`/repo/src/features/clinical-documents/${file}`)).toBe(
        'clinical-documents-workspace'
      );
    }
    expect(chunkForModule('/repo/src/services/repositories/clinicalDocumentStore.ts')).toBe(
      'clinicalDocumentStore'
    );
    expect(chunkForModule('/repo/src/domain/clinical-documents/schema.ts')).toBe('census-view');
    expect(chunkForModule('/repo/src/domain/clinical-documents/definitions.ts')).toBe(
      'census-view'
    );
    expect(chunkForModule('/repo/src/utils/htmlEscape.ts')).toBe('shared-runtime-loaders');
    expect(
      chunkForModule('/repo/src/services/storage/firestore/firestoreDatabaseProvider.ts')
    ).toBe('firestoreDatabaseProvider');
    expect(chunkForModule('/repo/src/services/storage/firestore/FirestoreProvider.ts')).toBe(
      'firestoreDatabaseProvider'
    );
    expect(chunkForModule('/repo/src/services/storage/firestore/firestoreRecordQueries.ts')).toBe(
      'firestore-record-store'
    );
    expect(chunkForModule('/repo/src/services/storage/firestore/firestoreRecordWrites.ts')).toBe(
      'firestore-record-store'
    );
    expect(
      chunkForModule('/repo/src/services/storage/firestore/clinicalDerivedEpisodeReader.ts')
    ).toBeUndefined();
    for (const file of [
      'index.ts',
      'contracts/clinicalDocumentsPatientContract.ts',
      'components/ClinicalDocumentsModal.tsx',
    ]) {
      expect(chunkForModule(`/repo/src/features/clinical-documents/${file}`)).toBeUndefined();
    }

    const patterns = ONLINE_ONLY_PRECACHE_PATTERNS.map(pattern => new RegExp(pattern));
    expect(
      patterns.some(pattern => pattern.test('assets/clinical-documents-workspace-test.js'))
    ).toBe(true);
    expect(
      patterns.some(pattern => pattern.test('assets/clinical-documents-workspace-test.css'))
    ).toBe(false);
  });

  it('keeps icons shared by online-only features independent of either feature and out of offline precache', () => {
    const icon = '/repo/node_modules/lucide-react/dist/esm/icons/cloud-upload.js';
    const onlineImporters = [
      '/repo/src/features/rayen-import/components/RayenImportButton.tsx',
      '/repo/src/features/clinical-documents/components/ClinicalDocumentsModal.tsx',
    ];
    const onlineGraph = {
      getModuleIds: () => [icon, ...onlineImporters].values(),
      getModuleInfo: (id: string) =>
        ({
          isEntry: false,
          importedIds: [],
          importers: id === icon ? onlineImporters : [],
        }) as never,
    };
    expect(chunkForModule(icon, onlineGraph)).toBe('vendor-icons-online');

    const mixedImporters = [
      '/repo/src/features/census/components/CensusView.tsx',
      '/repo/src/features/clinical-documents/components/ClinicalDocumentsModal.tsx',
    ];
    const mixedGraph = {
      getModuleIds: () => [icon, ...mixedImporters].values(),
      getModuleInfo: (id: string) =>
        ({
          isEntry: false,
          importedIds: [],
          importers: id === icon ? mixedImporters : [],
        }) as never,
    };
    expect(chunkForModule(icon, mixedGraph)).toBe('vendor-icons-workspace');
  });

  it('takes as online-only importers exactly the areas and paths declared in the feature matrix', () => {
    const matrix: {
      onlineOnlyFeatures: string[];
      onlineOnlyPathsByOfflineFeature: Record<string, string[]>;
    } = JSON.parse(fs.readFileSync('scripts/feature-dependency-matrix.json', 'utf8'));
    const declaredOnlineOnly = (file: string): boolean => {
      const [, area, rest] = /^src\/features\/([^/]+)\/(.*)$/.exec(file) ?? [];
      if (area === undefined) return false;
      return (
        matrix.onlineOnlyFeatures.includes(area) ||
        (matrix.onlineOnlyPathsByOfflineFeature[area] ?? []).some(path => rest.startsWith(path))
      );
    };
    const files: string[] = listProductionSources('.', 'src');
    expect(files.filter(declaredOnlineOnly).length).toBeGreaterThan(0);
    expect(
      files.filter(file => isOnlineOnlyImporter(`/repo/${file}`) !== declaredOnlineOnly(file))
    ).toEqual([]);

    expect(isOnlineOnlyImporter('C:\\repo\\src\\features\\admin\\index.ts')).toBe(true);
    expect(
      isOnlineOnlyImporter('/repo/src/features/census/components/clinical-explorer/Any.tsx?raw')
    ).toBe(true);
    expect(isOnlineOnlyImporter('/repo/src/features/census/components/CensusView.tsx')).toBe(false);
    expect(isOnlineOnlyImporter('/repo/src/features/admin-next/index.ts')).toBe(false);
    expect(isOnlineOnlyImporter('/repo/src/services/admin/adminService.ts')).toBe(false);
  });

  it('keeps exactly the declared shared files out of the offline shared chunks', () => {
    const { sharedFilesOutsideOfflineBundles: declared }: Record<string, string[]> = JSON.parse(
      fs.readFileSync('scripts/feature-dependency-matrix.json', 'utf8')
    );
    // Imported twice by an offline view: nothing but the declaration can keep a file out.
    const offlineImporters = [
      '/repo/src/features/census/components/CensusView.tsx',
      '/repo/src/features/handoff/index.ts',
    ];
    const graph = {
      getModuleIds: () => [].values(),
      getModuleInfo: () => ({ isEntry: false, importedIds: [], importers: offlineImporters }),
    } as unknown as Parameters<typeof chunkForModule>[1];
    const isOfflineShared = (file: string): boolean =>
      chunkForModule(`/repo/${file}`, graph)?.startsWith('offline-shared-') ?? false;

    expect(declared.length).toBeGreaterThan(0);
    for (const file of declared) {
      expect(isOfflineShared(file), file).toBe(false);
      // Any other file of its folder is bundled, so the entry is not dead weight.
      expect(isOfflineShared(file.replace(/[^/]+$/, 'undeclared.ts')), file).toBe(true);
    }
  });

  it('fills the offline bundle of an area with exactly the files declared in the feature matrix', () => {
    const matrix: { offlineBundleFilesByOfflineFeature: Record<string, string[]> } = JSON.parse(
      fs.readFileSync('scripts/feature-dependency-matrix.json', 'utf8')
    );
    // The chunk name belongs to the policy. An area declared without one here has no bundle yet:
    // name its chunk in chunkingPolicy.ts and precache it in pwaPrecacheGraph.ts.
    const bundleChunkByArea: Record<string, string> = {
      'clinical-library': 'clinical-library-offline',
    };
    expect(Object.keys(matrix.offlineBundleFilesByOfflineFeature)).toEqual(
      Object.keys(bundleChunkByArea)
    );
    const declaredBundle = (file: string): string | undefined => {
      const [, area, rest] = /^src\/features\/([^/]+)\/(.*)$/.exec(file) ?? [];
      if (area === undefined) return undefined;
      return matrix.offlineBundleFilesByOfflineFeature[area]?.includes(rest)
        ? bundleChunkByArea[area]
        : undefined;
    };
    const graph = {
      getModuleIds: () => [].values(),
      getModuleInfo: () => null,
    } as unknown as Parameters<typeof chunkForModule>[1];
    const assignedBundle = (id: string): string | undefined => {
      const chunk = chunkForModule(id, graph);
      return chunk !== undefined && Object.values(bundleChunkByArea).includes(chunk)
        ? chunk
        : undefined;
    };
    const files: string[] = listProductionSources('.', 'src');
    const declared = files.filter(file => declaredBundle(file) !== undefined);
    expect(declared).toHaveLength(
      Object.values(matrix.offlineBundleFilesByOfflineFeature).flat().length
    );
    expect(declared.length).toBeGreaterThan(0);
    expect(files.filter(file => assignedBundle(`/repo/${file}`) !== declaredBundle(file))).toEqual(
      []
    );

    for (const file of declared) {
      const chunk = declaredBundle(file);
      expect(assignedBundle(`C:\\repo\\${file.replace(/\//g, '\\')}`), file).toBe(chunk);
      expect(assignedBundle(`/repo/${file}?raw`), file).toBe(chunk);
      expect(assignedBundle(file), file).toBeUndefined();
      expect(assignedBundle(`/repo/${file}x`), file).toBeUndefined();
      // A declared file is a whole path, not the start of one.
      expect(assignedBundle(`/repo/${file.replace(/(\.\w+)$/, 'Extra$1')}`), file).toBeUndefined();
      // The bundle needs the module graph of a real build.
      expect(chunkForModule(`/repo/${file}`), file).toBeUndefined();
    }
  });

  it('rewrites lucide-react named icon imports to direct icon ESM paths while preserving aliases and non-icon exports', () => {
    const exportMap = new Map([
      ['AlertCircle', 'lucide-react/dist/esm/icons/circle-alert.js'],
      ['X', 'lucide-react/dist/esm/icons/x.js'],
    ]);

    expect(
      rewriteLucideNamedImports(
        "import { AlertCircle, X as CloseIcon, createLucideIcon } from 'lucide-react';",
        exportMap
      )
    ).toBe(
      [
        "import AlertCircle from 'lucide-react/dist/esm/icons/circle-alert.js';",
        "import CloseIcon from 'lucide-react/dist/esm/icons/x.js';",
        "import { createLucideIcon } from 'lucide-react';",
      ].join('\n')
    );

    expect(rewriteLucideNamedImports("import React from 'react';", exportMap)).toBeNull();
  });

  it('shares only the inline signature controls needed by offline orders', () => {
    for (const path of [
      'hooks/useUserSignatureImage.ts',
      'hooks/useDocumentSignatureSelection.ts',
      'components/shared/DraggableInlineSignatureItem.tsx',
    ]) {
      expect(chunkForModule('/repo/src/' + path)).toBe('document-signature');
    }
  });

  it('keeps online-only signature, excel validation and clinical-document modules out of offline-shared chunks', () => {
    const graphWithSharedImporters = (id: string) =>
      ({
        getModuleIds: () => [id],
        getModuleInfo: (moduleId: string) =>
          moduleId === id
            ? {
                id,
                isEntry: false,
                importedIds: [],
                dynamicImporters: [],
                importers: [
                  '/repo/src/features/census/components/exam-request/ExamRequestForm.tsx',
                  '/repo/src/features/census/components/imaging-request/ImagingViewer.tsx',
                ],
              }
            : null,
      }) as unknown as Parameters<typeof chunkForModule>[1];

    for (const modulePath of [
      '/repo/src/utils/signatureImageUtils.ts',
      '/repo/src/utils/signaturePlacementUtils.ts',
      '/repo/src/utils/excelValidation.ts',
      '/repo/src/components/shared/DraggableSignatureBox.tsx',
      '/repo/src/domain/clinical-documents/versionHistory.ts',
      '/repo/src/domain/clinical-documents/runtimeContracts.ts',
      '/repo/src/domain/clinical-documents/compatibility.ts',
    ]) {
      expect(
        chunkForModule(modulePath, graphWithSharedImporters(modulePath)),
        modulePath
      ).toBeUndefined();
    }
  });
});
