import path from 'node:path';
import ts from 'typescript';
import { OFFLINE_BOOT_CHUNKS } from './pwaPrecacheGraph';

const GUARDED_TARGETS: Record<string, string> = {
  'src/app-shell/bootstrap/BootstrapCensusChrome': 'App',
  'src/app-shell/routing/CensusRouteView': 'CensusRouteView',
  'src/app-shell/runtime/AuthenticatedAppShell': 'app-authenticated-shell',
  'src/components/layout/app-content/AppContentOverlays': 'AppContentOverlays',
  'src/components/layout/NursingHandoffLogoutDialog': 'NursingHandoffLogoutDialog',
  'src/components/layout/NursingHandoffSessionNotice': 'NursingHandoffSessionNotice',
  'src/components/layout/date-strip/DateStripMonthNavigator': 'DateStripMonthNavigator',
  'src/components/layout/date-strip/DateStripQuickActions': 'DateStripQuickActions',
  'src/components/layout/date-strip/DateStripYearNavigator': 'DateStripYearNavigator',
  'src/components/ui/FunctionsRecoveryNotice': 'FunctionsRecoveryNotice',
  'src/context/StaffProvider': 'StaffProvider',
  'src/features/census/census-view': 'census-view',
  'src/features/census/components/CensusModals': 'CensusModals',
  'src/features/census/components/CensusRegisterContent': 'census-view',
  'src/features/census/components/CensusRegisterSections': 'CensusRegisterSections',
  'src/features/census/components/EmptyDayPrompt': 'EmptyDayPrompt',
  'src/features/census/components/patient-row/UpcClassificationWindow': 'UpcClassificationWindow',
  'src/features/clinical-library/quick-action': 'clinical-library-quick-action',
};

// Exact targets only. A new mount must declare its offline root or explain why it is optional.
const OPTIONAL_TARGETS: Record<string, string> = {
  'firebase/functions':
    'Firebase Functions SDK loads only for explicit online census actions with their own error fallback.',
  jspdf: 'PDF generator loads only when exporting an antecedent prescription on request.',
  'src/app-shell/runtime/CensusEmailRuntimeBridge':
    'Deferred census email runtime loads after first paint with a safe local fallback until ready.',
  'src/app-shell/runtime/HandoffExtensionConnection':
    'Extension handoff linking dialog mounts only on /conectar-entrega-turno.',
  'src/application/clinical-documents/clinicalDocumentUseCases':
    'Document presence lookup has its own loading/error state.',
  'src/application/ports/clinicalDocumentPort':
    'Document history reads start on patient selection.',
  'src/features/census/components/moa/MoaCompanion':
    'Moa has an isolated error boundary and explicit recovery action.',
  'src/features/bookmarks/public':
    'External links bookmark bar is online-only and isolated in an error boundary.',
  'src/features/clinical-conflicts/public':
    'Firestore conflict viewer is online-only and isolated in an error boundary.',
  'src/components/layout/NursingPasswordDialog': 'Password dialog opens from the user menu.',
  'src/components/layout/UserAvatarModal': 'Avatar editor opens on request.',
  'src/components/layout/UserMenuPanel': 'User menu opens on request.',
  'src/components/layout/UserSignatureDialog': 'Signature editor opens on request.',
  'src/components/layout/date-strip/actions/EmailDropdown':
    'Census email delivery is online-only and falls back to a disabled button inside an error boundary.',
  'src/components/layout/date-strip/actions/HandoffSaveDropdown':
    'Handoff toolbar belongs to another route.',
  'src/components/layout/navbar/MoaHelpButton':
    'Optional Moa help launcher is online-only and isolated in an error boundary.',
  'src/features/reminders/badge':
    'Online Firestore/Storage reminder badge is isolated in an error boundary.',
  'src/features/laboratory/quick-action':
    'Online Syslab laboratory quick action is isolated in an error boundary.',
  'src/features/wound-care/modal':
    'Audiovisual wound-care modal requires online Firebase Storage and loads on click inside an error boundary.',
  'src/features/census/components/CensusEmptyBedAdmissionModals':
    'Empty-bed admission dialogs open on demand when clicking an unoccupied bed.',
  'src/features/census/components/CensusLaboratoryMenuEntry':
    'Deferred census laboratory menu entry mounts after first paint for online Syslab actions.',
  'src/features/census/components/clinical-explorer/ClinicalExplorerMenuEntry':
    'Deferred clinical explorer toolbar entry mounts after first paint for online consultation mode.',
  'src/features/census/components/exam-orders/CensusExamOrderLauncher':
    'Deferred exam order launcher mounts after first paint for on-demand exam requests.',
  'src/features/census/components/device-selector/DeviceDateConfigModal':
    'Device date configuration dialog opens on request from the device menu.',
  'src/features/census/components/device-selector/DeviceMenu':
    'Device selector popover menu opens on demand when clicking a bed device cell.',
  'src/features/census/components/device-selector/DeviceRetireModal':
    'Device retirement confirmation dialog opens on request from the device menu.',
  'src/features/census/components/demographics/DemographicsModal':
    'Demographics dialog opens on request.',
  'src/features/census/components/eloisaAdmissionInput':
    'Manual Eloisa code admission builder loads only when confirming a manual code import.',
  'src/features/census/components/exam-request/ExamRequestModal': 'Exam form opens on request.',
  'src/features/census/components/imaging-request/ImagingRequestDialog':
    'Imaging form opens on request.',
  'src/features/census/components/imaging-request/imagingRequestPdfService':
    'Imaging request PDF generation loads only when printing or exporting an imaging request.',
  'src/features/census/components/PatientHistoryModal': 'History opens on request.',
  'src/features/radiology/components/RadiologyViewerModal':
    'Imaging viewer opens on request and needs online images.',
  'src/features/radiology/dicom-viewer/DicomViewerDialog':
    'DICOM viewer opens on request from the clinical explorer and needs online images.',
  'src/features/reminders/modal': 'Reminder editor opens on request.',
  'src/features/backup/components/ExcelViewerModal':
    'Shared census export preview opens on request.',
  'src/features/reminders/provider':
    'Deferred reminder provider has a local fallback if unavailable.',
  'src/features/census/components/FugaNotificationModal':
    'Fuga notification can mount on first paint; failures stay inside Altas del Día.',
  'src/features/census/controllers/invalidEpisodePreviousDayCleanup':
    'Previous-day cleanup runs after a «paciente no válido» mark; a failure is reported.',
  'src/features/census/controllers/patientDemographicsEpisodeSyncController':
    'Post-save demographics harmonization runs asynchronously after confirming the demographics dialog.',
  'src/features/census/email/controllers/censusEmailDeliveryRuntime':
    'Census email sending loads when a person presses send; a load failure shows in the send status.',
  'src/hooks/controllers/censusMasterExcelExportAction':
    'Master census Excel export orchestration loads on explicit export click.',
  'src/hooks/controllers/dailyRecordCopyPatientAction':
    'Cross-date patient copy orchestration loads on explicit copy confirmation.',
  'src/hooks/controllers/exportManagerActions':
    'PDF/Excel archive export actions load on explicit toolbar click.',
  'src/hooks/controllers/exportReadinessController':
    'Export readiness wait loads only when an operator starts an export.',
  'src/hooks/controllers/fileOperationsActions':
    'JSON/CSV import-export actions load on explicit toolbar click.',
  'src/features/census/email/controllers/censusEmailRecipientMutationActionController':
    'Recipient list create, rename and delete load on request; a load failure is reported.',
  'src/features/census/email/use-cases/censusRecipientListUseCases':
    'Recipient lists load after first paint; the default recipients stay until they arrive.',
  'src/services/repositories/PatientMasterRepository':
    'Master patient index loads on demand when searching patients from the census toolbar.',
  'src/features/census/components/PatientHospitalizationReportsDialog':
    'Reports open on request with a local error boundary.',
  'src/features/census/components/StaffShiftDetailsModal': 'Staff detail dialog opens on request.',
  'src/features/census/components/TransferPaperworkSettingsPanel':
    'Transfer paperwork settings open from the administrator configuration page in the pilot.',
  'src/features/census/components/movements/transfer/TransferModalPaperworkSession':
    'Transfer paperwork preparation opens on request from the transfer modal in the pilot.',
  'src/features/census/components/movements/transfer/TransferRowPaperworkModal':
    'Transfer paperwork dialog opens on request from a transfer row in the pilot.',
  'src/features/census/components/clinical-explorer/ClinicalExplorerLabTrends':
    'Laboratory trends load only when expanded inside the online clinical explorer.',
  'src/features/census/components/clinical-explorer/ClinicalExplorerView':
    'Consultation mode opens on request and reads online sources; the census stays mounted behind it.',
  'src/features/census/components/clinical-explorer/clinicalExplorerDownloadBundle':
    'The explorer download loads its PDF/ZIP tools only when a person presses «Descargar»; a failure is shown in its dialog.',
  'src/features/census/components/patient-row/ClinicalAccessRadialMenu':
    'Patient clinical access radial menu opens on click and preloads on hover/focus.',
  'src/features/census/components/patient-row/ClinicalAlertsModal':
    'Eloísa chart alerts open on request.',
  'src/features/census/components/patient-row/ClinicalPanelAntecedents':
    'Part of the online clinical drawer.',
  'src/features/census/components/patient-row/ClinicalPanelDrawer':
    'Online clinical drawer opens on request with a local boundary.',
  'src/features/census/components/patient-row/DeliveryRoutePopoverPanel':
    'Delivery route popover panel opens on demand for obstetrics rows.',
  'src/features/census/components/patient-row/DeviceHistoryModal':
    'Device history modal opens on request from the device cell.',
  'src/features/census/components/patient-row/PatientActionMenuPanel': 'Row menu opens on request.',
  'src/features/census/components/patient-row/PatientDocumentManagerDialog':
    'Document manager opens from the clinical drawer.',
  'src/features/census/components/patient-row/PatientRowModals':
    'Row dialogs mount only when a dialog is selected.',
  'src/features/census/components/patient-row/ScoresDetailModal': 'Score detail opens on request.',
  'src/features/census/components/patient-row/VitalsDetailModal': 'Vitals detail opens on request.',
  'src/features/census/components/specialty-round/SpecialtyRoundEntry':
    'Specialty dialog opens on request.',
  'src/features/census/components/specialty-round/SpecialtyRoundWindow':
    'Specialty round opens on request.',
  'src/features/census/components/specialty-round/SpecialtyRulesWindow':
    'Specialty rules open on request.',
  'src/features/admin/admission-audit':
    'Administrator admission audit opens explicitly and requires online census and Eloisa reads.',
  'src/features/census/public-components': 'Global search opens on request.',
  'src/features/clinical-documents': 'Clinical document dialogs/export open on request.',
  'src/features/cudyr': 'Monthly summary is an explicit alternate view.',
  'src/features/laboratory': 'Online laboratory viewer opens on request.',
  'src/features/laboratory/census-inbox':
    'Laboratory inbox opens explicitly from the census menu and reads the online Mac mini queue; the census remains mounted.',
  'src/features/laboratory/report-pdf':
    'Original Syslab PDF opens only on request from the online clinical explorer.',
  'src/features/rayen-import/RayenImportButton':
    'Online Eloisa import has an isolated toolbar fallback.',
  'src/features/rayen-import/census-status':
    'Hospitalization report lookup/download requires a live Eloísa session and loads on click.',
  'src/features/rayen-import/manual-import': 'Manual import dialog opens on request.',
  'src/hooks/admin/SystemHealthReporterBridge':
    'Optional deferred diagnostics are caught by their loader.',
  'src/services/auth/authAccessResolution':
    'Authorization lookup for an explicit specialty action.',
  'src/services/census/invalidClinicalEpisodeService':
    'The «paciente no válido» mark starts on request; without the server nothing is removed.',
  'src/services/clinical-checklists/checklistService':
    'The online checklist request starts when the clinician opens or submits an Eloísa form and reports errors in that form.',
  'src/services/exporters/censusMasterExport': 'Export starts only on request.',
  'src/services/exporters/censusMasterWorkbook':
    'The backup workbook is built only after a census email is sent.',
  'src/services/firebase-runtime/authRuntime':
    'Authorization lookup for an explicit specialty action.',
  'src/services/handoff/nursingHandoffConnectionService':
    'HHR authorizes the extension only when the professional confirms the online connection.',
  'src/features/census/services/patientHistoryService': 'History reads start on patient selection.',
  'src/features/census/services/patientUpcHistoryService':
    'UPC history has an independent loading/error state.',
  'src/features/census/services/antecedentPrescriptionPdf': 'PDF export starts only on request.',
  'src/services/repositories/dailyRecordClinicalDerivedReadService':
    'Vitals history has its own loading/error state.',
  'src/features/census/services/specialtyJevClient':
    'Online specialty dialog retains its manual assignment fallback.',
  'src/features/census/services/recoverCensusStaff':
    'Staff recovery loads only when the button is pressed and shows its own retry message.',
  'src/features/census/services/transfer-paperwork/download':
    'The transfer paperwork renderer loads on download and reports failures in the form dialog.',
  'src/services/storage/firestore/firestoreRecordQueries':
    'Online specialty rule reads have their own error state.',
  'src/services/storage/indexeddb/indexedDbLocalHygieneService':
    'Best-effort post-startup IndexedDB and legacy cache hygiene runs in idle time with its own error handler.',
  'src/services/storage/tableConfigTransfer':
    'Table config JSON import/export loads only on explicit admin action.',
};

const ALTERNATE_ROUTE_TARGETS: Record<string, string> = {
  'src/features/admin': 'Admin routes load on explicit navigation outside first-paint census.',
  'src/features/analytics/public':
    'Analytics route loads on explicit navigation outside first-paint census.',
  'src/features/audit-documents':
    'Audit documents route loads on explicit navigation outside first-paint census.',
  'src/features/backup/public':
    'Backup archive route loads on explicit navigation outside first-paint census.',
  'src/features/document-scanner':
    'Document scanner routes load on explicit navigation outside first-paint census.',
  'src/features/handoff':
    'Handoff route loads on navigation and is precached via OFFLINE_MODULE_ROOTS.',
  'src/features/prescriptions':
    'Prescription routes load on explicit navigation outside first-paint census.',
  'src/features/reminders/public':
    'Reminders admin route loads on explicit navigation outside first-paint census.',
};

const OPTIONAL_IMPORTS_BY_FILE: Record<string, Record<string, string>> = {
  'src/app-shell/bootstrap/BootstrapCensusChrome.tsx': {
    'src/services/admin/auditSession/auditConnectionTracker':
      'Loaded on demand only when the user initiates manual logout during pre-mount bootstrap; precached via app-authenticated-shell.',
    'src/services/auth/authBroadcastChannel':
      'Loaded on demand only when the user initiates manual logout during pre-mount bootstrap; precached via app-authenticated-shell.',
    'src/services/session/sessionScopedStorageService':
      'Loaded on demand only when the user initiates manual logout during pre-mount bootstrap; precached via app-authenticated-shell.',
    'src/services/auth/authSession':
      'Loaded on demand only when the user initiates manual logout during pre-mount bootstrap; precached via App.',
  },
  'src/app-shell/routing/LazyViews.ts': ALTERNATE_ROUTE_TARGETS,
  'src/app-shell/routing/moduleRoutePreloader.ts': ALTERNATE_ROUTE_TARGETS,
  'src/features/census/services/transfer-paperwork/policyStore.ts': {
    'firebase/firestore':
      'The transfer policy connects to Firestore only after an authorized user opens the pilot.',
    'src/services/storage/firestore/firestoreServiceRuntime':
      'The pilot initializes the policy store on demand and reports unavailable configuration.',
  },
};

export interface FirstPaintSource {
  file: string;
  source: string;
}

const resolveModuleSpecifier = (file: string, target: string): string =>
  target.startsWith('@/')
    ? path.posix.normalize(`src/${target.slice(2)}`)
    : target.startsWith('.')
      ? path.posix.normalize(path.posix.join(path.posix.dirname(file), target))
      : target;

const stripTsExtension = (file: string): string => file.replace(/\.tsx?$/, '');

export const assertFirstPaintLazyCoverage = (sources: readonly FirstPaintSource[]) => {
  const violations: string[] = [];
  const parsedSources = sources.map(({ file, source }) => {
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const declarations = new Map<string, ts.Node>();
    const imports = new Map<string, { moduleKey: string; exportedName: string }>();
    const index = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        declarations.set(node.name.text, node.initializer);
      }
      if (ts.isFunctionDeclaration(node) && node.name) declarations.set(node.name.text, node);
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteralLike(node.moduleSpecifier) &&
        node.importClause?.namedBindings &&
        ts.isNamedImports(node.importClause.namedBindings)
      ) {
        const moduleKey = resolveModuleSpecifier(file, node.moduleSpecifier.text);
        for (const spec of node.importClause.namedBindings.elements) {
          imports.set(spec.name.text, {
            moduleKey,
            exportedName: spec.propertyName?.text ?? spec.name.text,
          });
        }
      }
      ts.forEachChild(node, index);
    };
    index(ast);
    return { file, ast, declarations, imports };
  });

  const byModuleKey = new Map(parsedSources.map(entry => [stripTsExtension(entry.file), entry]));

  const importTargets = (
    entry: (typeof parsedSources)[number],
    node: ts.Node,
    seen = new Set<ts.Node>()
  ): Array<{ ownerFile: string; target: string }> => {
    if (seen.has(node)) return [];
    seen.add(node);
    if (ts.isIdentifier(node)) {
      const declaration = entry.declarations.get(node.text);
      if (declaration) return importTargets(entry, declaration, seen);
      const imported = entry.imports.get(node.text);
      const targetEntry = imported ? byModuleKey.get(imported.moduleKey) : undefined;
      const exportedDecl =
        imported && targetEntry ? targetEntry.declarations.get(imported.exportedName) : undefined;
      if (targetEntry && exportedDecl) {
        return importTargets(targetEntry, exportedDecl, seen);
      }
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const target = node.arguments[0];
      return target && ts.isStringLiteralLike(target)
        ? [{ ownerFile: entry.file, target: target.text }]
        : [{ ownerFile: entry.file, target: '<nonliteral import>' }];
    }
    const targets: Array<{ ownerFile: string; target: string }> = [];
    ts.forEachChild(node, child => {
      targets.push(...importTargets(entry, child, seen));
    });
    return targets;
  };

  for (const entry of parsedSources) {
    const { file, ast } = entry;
    const classify = (ownerFile: string, target: string, node: ts.Node) => {
      const resolved = resolveModuleSpecifier(ownerFile, target);
      const root = GUARDED_TARGETS[resolved];
      if (root && OFFLINE_BOOT_CHUNKS.includes(root)) return;
      const optionalReason =
        OPTIONAL_IMPORTS_BY_FILE[file]?.[resolved] ??
        OPTIONAL_IMPORTS_BY_FILE[ownerFile]?.[resolved] ??
        OPTIONAL_TARGETS[resolved];
      if (optionalReason?.trim()) return;
      const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
      violations.push(
        `${file}:${line}: ${target}. Configure an offline guard root or an optional mount with a reason.`
      );
    };
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          importTargets(entry, node).forEach(({ ownerFile, target }) =>
            classify(ownerFile, target, node)
          );
        } else {
          const name = ts.isIdentifier(node.expression)
            ? node.expression.text
            : ts.isPropertyAccessExpression(node.expression)
              ? node.expression.name.text
              : '';
          if (name === 'lazy' || name === 'lazyWithRetry') {
            const targets = node.arguments[0] ? importTargets(entry, node.arguments[0]) : [];
            if (!targets.length) classify(file, '<unclassified lazy loader>', node);
            targets.forEach(({ ownerFile, target }) => classify(ownerFile, target, node));
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
  }
  if (violations.length)
    throw new Error(
      `Unclassified first-paint lazy mounts:\n${[...new Set(violations)].join('\n')}`
    );
};
