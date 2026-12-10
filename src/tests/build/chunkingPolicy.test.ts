import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { chunkForModule } from '../../../scripts/config/chunkingPolicy';
import { rewriteLucideNamedImports } from '../../../scripts/config/lucideDirectImportPlugin';
import { ONLINE_ONLY_PRECACHE_PATTERNS } from '../../../scripts/config/onlineOnlyAssets.mjs';

const readSource = (relativePath: string): string =>
  fs.readFileSync(path.resolve(process.cwd(), relativePath), 'utf8');

const assertDynamicBoundary = ({
  sourcePath,
  forbiddenStaticImport,
  requiredDynamicImport,
}: {
  sourcePath: string;
  forbiddenStaticImport: RegExp;
  requiredDynamicImport: string;
}) => {
  const source = readSource(sourcePath);

  expect(source, sourcePath).not.toMatch(forbiddenStaticImport);
  expect(source, sourcePath).toContain(requiredDynamicImport);
};

const directAuditWriterImportPattern =
  /import\s+\{[\s\S]*executeWriteAuditEvent[\s\S]*\}\s+from ['"][^'"]*application\/audit\/writeAuditEventUseCase(?:\.ts)?['"]/;

const collectProductionSourceFiles = (directory: string): string[] => {
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  return entries.flatMap(entry => {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'tests') {
        return [];
      }
      return collectProductionSourceFiles(absolutePath);
    }
    if (!/\.(ts|tsx)$/.test(entry.name)) {
      return [];
    }
    return [absolutePath];
  });
};

describe('chunkingPolicy', () => {
  it('never assigns app-level source modules to manual chunks', () => {
    // App source must NOT be forced into named chunks — this caused circular
    // vendor↔feature dependencies that crashed production (createContext undefined).
    const appPaths = [
      '/repo/src/features/census/context/censusActionContexts.ts',
      '/repo/src/features/census/components/patient-row/PatientRow.tsx',
      '/repo/src/features/census/controllers/patientMovementController.ts',
      '/repo/src/features/clinical-documents/components/ClinicalDocumentsModal.tsx',
      '/repo/src/application/backup-export/backupExportService.ts',
      '/repo/src/services/backup/censusStorageService.ts',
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

  it('claims what the entry imports statically before a manual chunk can absorb it', () => {
    const importedIds: Record<string, string[]> = {
      '/repo/index.html': ['/repo/src/index.tsx'],
      '/repo/src/index.tsx': [
        '/repo/src/shared/runtime/perfAudit.ts',
        '/repo/node_modules/react/index.js',
      ],
      '/repo/src/shared/runtime/perfAudit.ts': [],
      '/repo/src/App.tsx': ['/repo/src/config/queryClient.ts'],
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

    // The entry module stays in the entry chunk; Vite drops an entry chunk left with only CSS.
    expect(chunkForModule('/repo/src/index.tsx', graph)).toBeUndefined();
    expect(chunkForModule('/repo/src/shared/runtime/perfAudit.ts', graph)).toBe('app-bootstrap');
    expect(chunkForModule('/repo/src/config/queryClient.ts', graph)).toBe('App');
    expect(chunkForModule('/repo/node_modules/react/index.js', graph)).toBe('vendor-react');
    expect(chunkForModule('/repo/src/app-shell/runtime/AuthenticatedAppShell.tsx', graph)).toBe(
      'app-authenticated-shell'
    );
    expect(chunkForModule('/repo/src/services/storage/sync/index.ts', graph)).toBeUndefined();
  });

  it('keeps non-critical global overlays outside the authenticated shell manual chunk', () => {
    expect(
      chunkForModule('/repo/src/components/layout/app-content/AppContentOverlays.tsx')
    ).toBeUndefined();
  });

  it('loads global overlays through a lazy boundary instead of the static shell graph', () => {
    const appContentSource = readSource('src/components/layout/AppContent.tsx');

    expect(appContentSource).not.toMatch(
      /import\s+\{\s*AppContentOverlays\s*\}\s+from ['"]@\/components\/layout\/app-content\/AppContentOverlays['"]/
    );
    expect(appContentSource).toContain(
      "import('@/components/layout/app-content/AppContentOverlays')"
    );
  });

  it('does not force domain providers into the authenticated shell budget', () => {
    expect(
      chunkForModule('/repo/src/features/reminders/context/ReminderCenterContext.tsx')
    ).toBeUndefined();
  });

  it('keeps the reminder center provider and UI out of the static authenticated shell import graph', () => {
    const appContentSource = readSource('src/components/layout/AppContent.tsx');
    const authShellSource = readSource('src/app-shell/runtime/AuthenticatedAppShell.tsx');
    const navbarSource = readSource('src/components/layout/Navbar.tsx');
    const reminderContractSource = readSource('src/context/reminderCenterContextContract.ts');

    expect(appContentSource).not.toContain('@/features/reminders/');
    expect(appContentSource).not.toContain('<ReminderCenterProvider');
    expect(navbarSource).not.toContain('@/features/reminders/');
    expect(reminderContractSource).not.toContain('@/features/reminders/');
    expect(authShellSource).not.toMatch(
      /import\s+\{[^}]*ReminderCenterProvider[^}]*\}\s+from ['"]@\/features\/reminders\//
    );
    expect(authShellSource).toContain("import('@/features/reminders/provider')");
    expect(authShellSource).toContain("import('@/features/reminders/badge')");
    expect(authShellSource).toContain("import('@/features/reminders/modal')");
  });

  it('keeps the census email hook tree out of the static authenticated shell import graph', () => {
    const runtimeSource = readSource('src/app-shell/runtime/useAuthenticatedAppRuntime.ts');
    const deferredSource = readSource('src/app-shell/runtime/useDeferredCensusEmail.ts');

    expect(runtimeSource).not.toMatch(/from ['"]@\/features\/census\/email\//);
    expect(runtimeSource).toContain("from '@/app-shell/runtime/useDeferredCensusEmail'");
    expect(deferredSource).not.toMatch(
      /import\s+(?!type\b)[^;]+from ['"]@\/features\/census\/email\//
    );
    expect(deferredSource).toContain("import('@/app-shell/runtime/CensusEmailRuntimeBridge')");
  });

  it('keeps the staff catalog runtime and CatalogRepository out of the static authenticated shell graph', () => {
    const appProvidersSource = readSource('src/components/AppProviders.tsx');
    const staffContextSource = readSource('src/context/StaffContext.tsx');
    const deferredStaffSource = readSource('src/context/DeferredStaffProvider.tsx');
    const repositoryContextSource = readSource('src/context/RepositoryContext.tsx');

    expect(appProvidersSource).not.toMatch(/from ['"]@\/context\/StaffProvider['"]/);
    expect(appProvidersSource).not.toMatch(/from ['"]@\/context\/StaffContext['"]/);
    expect(appProvidersSource).toContain("from '@/context/DeferredStaffProvider'");

    expect(staffContextSource).not.toMatch(/from ['"]@\/hooks\/useStaff/);
    expect(staffContextSource).not.toMatch(/from ['"]@\/services\/repositories\/CatalogRepository/);
    expect(deferredStaffSource).not.toMatch(
      /import\s+(?!type\b)[^;]+from ['"]@\/context\/StaffProvider['"]/
    );
    expect(deferredStaffSource).toContain("import('@/context/StaffProvider')");

    expect(repositoryContextSource).not.toContain('CatalogRepository');
  });

  it('keeps TableConfigProvider and tableConfigService out of the static authenticated shell graph', () => {
    const appProvidersSource = readSource('src/components/AppProviders.tsx');
    const tableConfigContextSource = readSource('src/context/TableConfigContext.tsx');
    const deferredTableConfigSource = readSource('src/context/DeferredTableConfigProvider.tsx');

    expect(appProvidersSource).not.toMatch(/from ['"]@\/context\/TableConfigProvider['"]/);
    expect(appProvidersSource).not.toMatch(/from ['"]@\/context\/TableConfigContext['"]/);
    expect(appProvidersSource).toContain("from '@/context/DeferredTableConfigProvider'");

    expect(tableConfigContextSource).not.toMatch(
      /from ['"]@\/services\/storage\/tableConfigService['"]/
    );
    expect(deferredTableConfigSource).not.toMatch(
      /import\s+(?!type\b)[^;]+from ['"]@\/context\/TableConfigProvider['"]/
    );
    expect(deferredTableConfigSource).toContain("import('@/context/TableConfigProvider')");
  });

  it('keeps detailed staff presentation and Eloísa identity helpers out of dailyRecordStaffing', () => {
    const staffingSource = readSource('src/services/staff/dailyRecordStaffing.ts');

    expect(staffingSource).not.toContain('dailyRecordDetailedStaffing');
    expect(staffingSource).not.toContain('staffSelectionPresentation');
    expect(staffingSource).not.toContain('eloisaStaffIdentity');
  });

  it('keeps route-specific handoff, movement and staffing hooks out of useDailyRecord', () => {
    const dailyRecordHookSource = readSource('src/hooks/useDailyRecord.ts');

    expect(dailyRecordHookSource).not.toMatch(
      /from ['"]@\/(?:hooks\/(?:useHandoffManagement|usePatientDischarges|usePatientTransfers|useCMA|useShiftStaffManagement)|features\/handoff\/hooks\/useHandoffManagement|features\/census\/hooks\/(?:usePatientDischarges|usePatientTransfers|useCMA|useShiftStaffManagement))['"]/
    );
  });

  it('keeps user avatar editing modal out of the static authenticated shell import graph', () => {
    const navbarSource = readSource('src/components/layout/Navbar.tsx');

    expect(navbarSource).not.toMatch(
      /import\s+\{[^}]*UserAvatarModal[^}]*\}\s+from ['"]\.\/UserAvatarModal['"]/
    );
    expect(navbarSource).toContain("import('./UserAvatarModal')");
    expect(navbarSource).toContain("from '@/components/ui/lazyWithRetry'");
  });

  it('keeps user avatar image processing helpers out of the static authenticated shell import graph', () => {
    const navbarSource = readSource('src/components/layout/Navbar.tsx');

    expect(navbarSource).not.toContain('@/components/layout/userAvatarImageController');
  });

  it('loads online-only Rayen clinical authority through dynamic boundaries', () => {
    assertDynamicBoundary({
      sourcePath: 'src/features/rayen-import/hooks/useRayenClinicalFill.ts',
      forbiddenStaticImport: /from ['"]\.\/applyClinicalEnrichmentBatch['"]/,
      requiredDynamicImport: "import('./applyClinicalEnrichmentBatch')",
    });
    assertDynamicBoundary({
      sourcePath: 'src/features/rayen-import/hooks/useRayenClinicalFill.ts',
      forbiddenStaticImport:
        /import\s+\{[^}]*runClinicalFill[^}]*\}\s+from ['"]\.\.\/clinicalFillRunner['"]/,
      requiredDynamicImport: "import('../clinicalFillRunner')",
    });
    assertDynamicBoundary({
      sourcePath: 'src/features/rayen-import/hooks/useRayenClinicalFill.ts',
      forbiddenStaticImport: /from ['"]\.\.\/bridge\/clinicalFillReaders['"]/,
      requiredDynamicImport: "import('../bridge/clinicalFillReaders')",
    });
    assertDynamicBoundary({
      sourcePath: 'src/features/rayen-import/hooks/useRayenImport.ts',
      forbiddenStaticImport:
        /import\s+\{[^}]*useRayenImportEngine[^}]*\}\s+from ['"]\.\/useRayenImportEngine['"]/,
      requiredDynamicImport: "import('./RayenImportEngineHost')",
    });
    assertDynamicBoundary({
      sourcePath: 'src/features/rayen-import/hooks/applyHistoricalCudyr.ts',
      forbiddenStaticImport: /from ['"]\.\/applyClinicalEnrichmentBatch['"]/,
      requiredDynamicImport: "import('./applyClinicalEnrichmentBatch')",
    });
    assertDynamicBoundary({
      sourcePath: 'src/features/rayen-import/hooks/useHistoricalCudyrPersistence.ts',
      forbiddenStaticImport: /from ['"]\.\/applyHistoricalCudyr['"]/,
      requiredDynamicImport: "import('./applyHistoricalCudyr')",
    });
  });

  it('loads the online-only patient document dialog through a dynamic boundary', () => {
    const drawerSource = readSource(
      'src/features/census/components/patient-row/ClinicalPanelDrawer.tsx'
    );
    expect(drawerSource).not.toMatch(
      /import\s+\{\s*PatientDocumentManagerDialog\s*\}\s+from ['"]\.\/PatientDocumentManagerDialog['"]/
    );
    expect(drawerSource).toContain("import('./PatientDocumentManagerDialog')");
  });

  it('loads the online-only clinical panel through a dynamic boundary', () => {
    const triggerSource = readSource(
      'src/features/census/components/patient-row/ClinicalPanelTrigger.tsx'
    );
    expect(triggerSource).not.toMatch(
      /import\s+\{\s*ClinicalPanelDrawer\s*\}\s+from ['"]\.\/ClinicalPanelDrawer['"]/
    );
    expect(triggerSource).toContain("import('./ClinicalPanelDrawer')");
  });

  it.each([
    {
      label: 'user avatar remote profile service',
      sourcePath: 'src/hooks/useUserAvatarProfile.ts',
      forbiddenStaticImport: /from ['"]@\/services\/user-profile\/userAvatarProfileService['"]/,
      requiredDynamicImport: "import('@/services/user-profile/userAvatarProfileService')",
    },
    {
      label: 'census email delivery runtime',
      sourcePath: 'src/features/census/email/hooks/useCensusEmailDeliveryActions.ts',
      forbiddenStaticImport:
        /from ['"]@\/features\/census\/email\/(?:use-cases\/sendCensusEmailUseCases|controllers\/censusEmailDeliveryRuntime)['"]/,
      requiredDynamicImport:
        "import('@/features/census/email/controllers/censusEmailDeliveryRuntime')",
    },
    {
      label: 'DateStrip HandoffSaveDropdown',
      sourcePath: 'src/components/layout/DateStrip.tsx',
      forbiddenStaticImport: /from ['"]\.\/date-strip\/actions\/HandoffSaveDropdown['"]/,
      requiredDynamicImport: "import('./date-strip/actions/HandoffSaveDropdown')",
    },
    {
      label: 'DateStrip EmailDropdown',
      sourcePath: 'src/components/layout/DateStrip.tsx',
      forbiddenStaticImport: /from ['"]\.\/date-strip\/actions\/EmailDropdown['"]/,
      requiredDynamicImport: "import('./date-strip/actions/EmailDropdown')",
    },
    {
      label: 'DateStrip year navigator',
      sourcePath: 'src/components/layout/DateStrip.tsx',
      forbiddenStaticImport:
        /from ['"]@\/components\/layout\/date-strip\/DateStripYearNavigator['"]/,
      requiredDynamicImport: "import('@/components/layout/date-strip/DateStripYearNavigator')",
    },
    {
      label: 'DateStrip month navigator',
      sourcePath: 'src/components/layout/DateStrip.tsx',
      forbiddenStaticImport:
        /from ['"]@\/components\/layout\/date-strip\/DateStripMonthNavigator['"]/,
      requiredDynamicImport: "import('@/components/layout/date-strip/DateStripMonthNavigator')",
    },
  ])('keeps $label out of the static shell import graph', boundary => {
    assertDynamicBoundary(boundary);
  });

  it('keeps authenticated shell runtime off the hooks barrel to avoid pulling feature hooks into startup', () => {
    const guardedFiles = [
      'src/app-shell/runtime/useAuthenticatedAppRuntime.ts',
      'src/app-shell/bootstrap/useAppBootstrapState.ts',
    ];

    for (const file of guardedFiles) {
      expect(readSource(file), file).not.toMatch(/from ['"]@\/hooks['"]/);
    }
  });

  it('keeps pre-login bootstrap chrome off AuthProvider and trims census-internal public exports', () => {
    for (const file of [
      'src/app-shell/bootstrap/BootstrapCensusChrome.tsx',
      'src/app-shell/bootstrap/useAppBootstrapState.ts',
      'src/components/layout/Navbar.tsx',
      'src/components/layout/NavbarMenu.tsx',
      'src/components/layout/UserMenu.tsx',
      'src/context/AuthContext.tsx',
    ]) {
      const source = readSource(file);
      expect(source, file).not.toMatch(/from ['"]@\/context\/AuthProvider['"]/);
      expect(source, file).not.toMatch(/from ['"]@\/hooks\/useAuthState['"]/);
    }

    const censusPublicSource = readSource('src/features/census/index.ts');
    expect(censusPublicSource).not.toContain('censusStaffHeaderController');
    expect(censusPublicSource).not.toContain('censusEmailRecipientsController');
  });

  it('keeps authenticated shell providers off the broad context barrel', () => {
    const guardedFiles = [
      'src/components/AppProviders.tsx',
      'src/app-shell/runtime/AuthenticatedAppShell.tsx',
      'src/app-shell/runtime/useAuthenticatedAppRuntime.ts',
    ];

    for (const file of guardedFiles) {
      expect(readSource(file), file).not.toMatch(/from ['"]@\/context['"]/);
    }
  });

  it('keeps backup export use cases out of the initial authenticated shell import graph', () => {
    const guardedFiles = ['src/hooks/useExportManager.ts', 'src/hooks/useBackupArchiveStatus.ts'];

    for (const file of guardedFiles) {
      expect(readSource(file), file).not.toMatch(
        /import\s+(?:\{[\s\S]*?\}|\*\s+as\s+\w+|\w+)\s+from ['"]@\/application\/backup-export\/backupExport(?:UseCases|ArchiveUseCases|StorageUseCases)['"]/
      );
    }
  });

  it('keeps backup export presentation helpers out of the initial authenticated shell import graph', () => {
    const exportManagerSource = readSource('src/hooks/useExportManager.ts');
    const exportManagerActionsSource = readSource('src/hooks/controllers/exportManagerActions.ts');
    const archiveStatusSource = readSource('src/hooks/useBackupArchiveStatus.ts');
    const fileOperationsSource = readSource('src/hooks/useFileOperations.ts');
    const fileOperationsActionsSource = readSource(
      'src/hooks/controllers/fileOperationsActions.ts'
    );

    expect(exportManagerSource).not.toMatch(
      /import\s+\{[\s\S]*(?:presentBackupExportOutcome|dispatchExportManagerNotice|buildBackupHandoffConfirmDescriptor)[\s\S]*\}\s+from ['"]@\/hooks\/controllers\//
    );
    expect(exportManagerSource).toContain("import('@/hooks/controllers/exportManagerActions')");
    expect(exportManagerActionsSource).toContain(
      "import('@/hooks/controllers/backupExportOutcomeController')"
    );
    expect(exportManagerActionsSource).toContain(
      "import('@/hooks/controllers/exportManagerConfirmController')"
    );
    expect(archiveStatusSource).not.toMatch(
      /import\s+\{[\s\S]*presentBackupLookupOutcome[\s\S]*\}\s+from ['"]@\/hooks\/controllers\/backupStorageOutcomeController['"]/
    );
    expect(archiveStatusSource).toContain(
      "import('@/hooks/controllers/backupStorageOutcomeController')"
    );
    expect(fileOperationsSource).not.toMatch(
      /import\s+[\s\S]*\s+from ['"]@\/services\/exporters\/exportService['"]/
    );
    expect(fileOperationsSource).not.toMatch(
      /import\s+\{[\s\S]*executeImportJsonBackup[\s\S]*\}\s+from ['"]@\/application\/backup-export\/backupExportMaintenanceUseCases['"]/
    );
    expect(fileOperationsSource).not.toMatch(
      /import\s+\{[\s\S]*presentBackupExportOutcome[\s\S]*\}\s+from ['"]@\/hooks\/controllers\/backupExportOutcomeController['"]/
    );
    expect(fileOperationsSource).not.toMatch(
      /import\s+\{[\s\S]*buildJsonImportNotifications[\s\S]*\}\s+from ['"]@\/hooks\/controllers\/fileImportFeedbackController['"]/
    );
    expect(fileOperationsSource).toContain("import('@/hooks/controllers/fileOperationsActions')");
    expect(fileOperationsActionsSource).toContain("import('@/services/exporters/exportService')");
    expect(fileOperationsActionsSource).toContain(
      "import('@/application/backup-export/backupExportMaintenanceUseCases')"
    );
    expect(fileOperationsActionsSource).toContain(
      "import('@/hooks/controllers/fileImportFeedbackController')"
    );
  });

  it('keeps audit write/fetch use cases out of the authenticated shell startup path', () => {
    const useAuditSource = readSource('src/hooks/useAudit.ts');

    expect(useAuditSource).not.toMatch(
      /import\s+\{[\s\S]*execute(?:WriteAuditEvent|FetchAuditLogs)[\s\S]*\}\s+from ['"]@\/application\/audit\//
    );
  });

  it('routes audit writer defaults through the lazy use-case loader instead of value-importing the use case', () => {
    const sourceFiles = collectProductionSourceFiles(path.resolve(process.cwd(), 'src'));
    const allowedFiles = new Set([
      path.resolve(process.cwd(), 'src/application/audit/writeAuditEventUseCase.ts'),
      path.resolve(process.cwd(), 'src/application/audit/writeAuditEventUseCaseLoader.ts'),
    ]);
    const offenders = sourceFiles
      .filter(file => !allowedFiles.has(file))
      .filter(file =>
        readSource(path.relative(process.cwd(), file)).match(directAuditWriterImportPattern)
      )
      .map(file => path.relative(process.cwd(), file));

    expect(offenders).toEqual([]);
  });

  it('detects direct audit writer imports even when they use a relative module path', () => {
    expect(
      "import { executeWriteAuditEvent } from '../../application/audit/writeAuditEventUseCase';"
    ).toMatch(directAuditWriterImportPattern);
  });

  it('keeps census runtime hooks off legacy audit services during startup', () => {
    const guardedFiles = [
      'src/hooks/useBedAudit.ts',
      'src/features/census/hooks/usePatientMovementAudit.ts',
    ];

    for (const file of guardedFiles) {
      expect(readSource(file), file).not.toMatch(
        /from ['"]@\/services\/admin\/audit(?:Service|DomainLoggers)['"]/
      );
    }
  });

  it('loads the initial census route from a dedicated view entrypoint instead of the modal-heavy public-components barrel', () => {
    const lazyViewsSource = readSource('src/app-shell/routing/LazyViews.ts');
    const censusLoaderSource = readSource('src/app-shell/routing/censusRouteLoader.ts');
    const censusRouteSource = readSource('src/app-shell/routing/CensusRouteView.tsx');
    const censusPublicSource = readSource('src/features/census/index.ts');
    const censusViewBlock = lazyViewsSource.slice(
      lazyViewsSource.indexOf('export const CensusView'),
      lazyViewsSource.indexOf('export const CensusEmailConfigModal')
    );

    expect(censusViewBlock).toContain('lazyWithRetry(loadCensusRouteView)');
    expect(censusLoaderSource).toContain("import('./CensusRouteView')");
    expect(censusViewBlock).not.toContain('@/features/census/public-components');
    expect(censusRouteSource).toContain('@/features/census/census-view');
    expect(censusRouteSource).toContain('@/features/handoff/medical-handoff-spreadsheet');
    expect(censusRouteSource).not.toMatch(/from ['"]@\/features\/handoff['"]/);
    expect(censusPublicSource).not.toContain('./components/CensusView');
    expect(censusPublicSource).not.toContain("import('./public-components')");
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
      'src/services/runtime/createCachedRuntimeLoader.ts',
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

  it('keeps HEIC conversion behind its dedicated loader boundary', () => {
    const compressionConsumers = [
      'src/features/prescriptions/services/prescriptionImageCompressionService.ts',
      'src/features/wound-care/utils/imageCompression.ts',
      'src/features/clinical-documents/controllers/clinicalAttachmentImageCompressionController.ts',
    ];
    const sharedCompressionSource = readSource('src/services/images/clientImageCompression.ts');
    const heicConverterSource = readSource('src/services/images/highEfficiencyImageConverter.ts');
    const heicLoaderSource = readSource('src/services/images/heicConverterLoader.ts');

    for (const consumerPath of compressionConsumers) {
      const source = readSource(consumerPath);
      expect(source, consumerPath).not.toContain("import('heic2any')");
      expect(source, consumerPath).toContain("from '@/services/images/clientImageCompression'");
    }

    expect(sharedCompressionSource).not.toContain("import('heic2any')");
    expect(sharedCompressionSource).toContain(
      "from '@/services/images/highEfficiencyImageConverter'"
    );
    expect(heicConverterSource).not.toContain("import('heic2any')");
    expect(heicConverterSource).toContain("from './heicConverterLoader'");
    expect(heicLoaderSource).toContain("import('heic2any')");
  });

  it('keeps the node-only ExcelJS loader invisible to the browser bundler', () => {
    const browserLoaderSource = readSource('src/services/exporters/excelJsModuleLoader.ts');
    const nodeLoaderSource = readSource('src/services/exporters/excelJsModuleLoader.node.ts');
    const viteConfigSource = readSource('vite.config.ts');

    expect(browserLoaderSource).toContain('/vendor/exceljs.bare.min.js');
    expect(browserLoaderSource).not.toMatch(/await\s+import\(['"]exceljs['"]\)/);
    expect(browserLoaderSource).not.toContain('excelJsModuleLoader.node');
    expect(viteConfigSource).toContain('__ENABLE_NODE_EXCEL_LOADER__');
    expect(nodeLoaderSource).toContain('importExcelJsForNode');
  });

  it('keeps server-only Google APIs out of browser-facing source imports', () => {
    const sourceFiles = collectProductionSourceFiles(path.resolve(process.cwd(), 'src'));

    const offenders = sourceFiles
      .filter(file => {
        const source = readSource(path.relative(process.cwd(), file));
        return (
          /from ['"]googleapis(?:\/[^'"]+)?['"]/.test(source) ||
          /import\(['"]googleapis(?:\/[^'"]+)?['"]\)/.test(source) ||
          source.includes('gmailClient')
        );
      })
      .map(file => path.relative(process.cwd(), file));

    expect(offenders).toEqual([]);
  });

  it('isolates shared commonjs helpers from feature-labelled vendor chunks', () => {
    expect(chunkForModule('\u0000commonjsHelpers.js')).toBe('vendor-cjs-helpers');
    expect(chunkForModule('/repo/node_modules/.vite/deps/commonjsHelpers.js')).toBe(
      'vendor-cjs-helpers'
    );
  });

  it('keeps the error-boundary context with the shared React runtime', () => {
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
    expect(chunkForModule('/repo/src/domain/clinical-documents/schema.ts')).toBe('census-view');
    expect(chunkForModule('/repo/src/domain/clinical-documents/definitions.ts')).toBe(
      'census-view'
    );
    expect(chunkForModule('/repo/src/utils/htmlEscape.ts')).toBe('shared-runtime-loaders');
    expect(chunkForModule('/repo/src/components/ui/Time24Input.tsx')).toBe('Time24Input');
    expect(
      chunkForModule('/repo/src/services/storage/firestore/firestoreDatabaseProvider.ts')
    ).toBe('firestoreDatabaseProvider');
    expect(chunkForModule('/repo/src/services/storage/firestore/FirestoreProvider.ts')).toBe(
      'firestoreDatabaseProvider'
    );
    for (const file of [
      'public.ts',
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
      '/repo/src/components/shared/DraggableInlineSignatureItem.tsx',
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
