import { resolveExtensionPath } from './extensionSourcePath';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { describe, expect, it } from 'vitest';

const loaderSource = readFileSync(resolveExtensionPath('salud/runtime-loader.js'), 'utf8');
const backgroundSource = readFileSync(resolveExtensionPath('background.js'), 'utf8');
const clinicalWriteRecoveryPolicySource = readFileSync(
  resolveExtensionPath('clinico/clinical-write-recovery-policy.js'),
  'utf8'
);
const patientContextSource = readFileSync(
  resolveExtensionPath('fichamedico/fichamedico-patient-context.js'),
  'utf8'
);
const clinicalScoreRuntimeSource = readFileSync(
  resolveExtensionPath('clinico/clinical-score-runtime.js'),
  'utf8'
);
const clinicalScoreWriteRuntimeSource = readFileSync(
  resolveExtensionPath('clinico/clinical-score-write-runtime.js'),
  'utf8'
);
const clinicalScoreWriteModelSource = readFileSync(
  resolveExtensionPath('clinico/clinical-score-write-model.js'),
  'utf8'
);
const clinicalHandoffRuntimeSource = readFileSync(
  resolveExtensionPath('clinico/clinical-handoff-runtime.js'),
  'utf8'
);
const clinicalBatchPrintRuntimeSource = readFileSync(
  resolveExtensionPath('clinico/clinical-batch-print-runtime.js'),
  'utf8'
);
const gestionCamasSource = readFileSync(
  resolveExtensionPath('gestion-camas/inject-gestioncamas.js'),
  'utf8'
);
const gestionCamasRuntimeSource = readFileSync(
  resolveExtensionPath('gestion-camas/gestion-camas-runtime.js'),
  'utf8'
);
const gestionCamasEgresoQuerySource = readFileSync(
  resolveExtensionPath('gestion-camas/gestion-camas-egreso-query-runtime.js'),
  'utf8'
);
const fichaMedicoTransportSource = readFileSync(
  resolveExtensionPath('fichamedico/fichamedico-transport-runtime.js'),
  'utf8'
);
const extensionManifest = JSON.parse(
  readFileSync(resolveExtensionPath('manifest.json'), 'utf8')
) as {
  content_scripts?: Array<{ matches?: string[]; js?: string[]; run_at?: string }>;
};
const healthBridgeSource = readFileSync(
  path.resolve('src/features/rayen-import/bridge/extensionHealthBridge.ts'),
  'utf8'
);
const extensionDirectory = resolveExtensionPath();
const offscreen = readFileSync(resolveExtensionPath('syslab-offscreen.html'), 'utf8');
const workerRoutes = readFileSync(resolveExtensionPath('salud/worker-routes.js'), 'utf8');
const deferred = readFileSync(resolveExtensionPath('contratos/center-bundle-contract.js'), 'utf8');

describe('extension heavy runtime loading', () => {
  it('injects the Ficha Medico session bridge and operations UI on every route', () => {
    const fichaEntries = (extensionManifest.content_scripts || []).filter(entry =>
      entry.matches?.includes('https://fichamedico.rayensalud.cl/*')
    );
    const scripts = fichaEntries.flatMap(entry => entry.js || []);

    // MAIN inject + ISOLATED relay at document_start (session identity, health, reads); the
    // Centro HHR UI (~530 KB) at document_end so it never delays Ficha Médico's own boot.
    expect(fichaEntries).toHaveLength(3);
    const [mainEntry, relayEntry, uiEntry] = fichaEntries;
    expect(mainEntry?.run_at).toBe('document_start');
    expect(relayEntry?.run_at).toBe('document_start');
    expect(relayEntry?.js?.slice(0, 4)).toEqual([
      'contratos/message-contract.js',
      'contratos/eloisa-map.js',
      'salud/bridge-generation.js',
      'contenido/content-fichamedico.js',
    ]);
    expect(uiEntry?.run_at).toBe('document_end');
    expect(uiEntry?.js?.slice(0, 3)).toEqual([
      'contratos/shared-text-dom.js',
      'contratos/clinical-formatters.js',
      'contratos/center-bundle-contract.js',
    ]);
    expect(scripts.indexOf('fichamedico/fichamedico-treating-physician-dom.js')).toBeLessThan(
      scripts.indexOf('fichamedico/inject-fichamedico.js')
    );
    expect(scripts).toContain('fichamedico/inject-fichamedico.js');
    expect(scripts).toContain('contenido/content-fichamedico.js');
    expect(scripts).not.toContain('centro/hhr-center-styles.js');
    expect(deferred).toContain('centro/hhr-center-styles.js');
    expect(backgroundSource).toContain('centro/exam-request-print.js');
    expect(deferred).toContain('contenido/content-exam-request-print.js');
    expect(scripts).toContain('centro/hhr-discharge-actions-runtime.js');
    expect(scripts).toContain('centro/hhr-medication-actions-runtime.js');
    expect(scripts).toContain('contenido/content-prescription-print.js');
    expect(scripts.indexOf('centro/hhr-discharge-actions-runtime.js')).toBeLessThan(
      scripts.indexOf('contenido/content-prescription-print.js')
    );
    expect(scripts.indexOf('centro/hhr-medication-actions-runtime.js')).toBeLessThan(
      scripts.indexOf('contenido/content-prescription-print.js')
    );
  });

  it('keeps clinical writes tied to a verified nursing or medical session role', () => {
    const identityGuards = [
      ...[backgroundSource, clinicalScoreRuntimeSource, clinicalHandoffRuntimeSource].flatMap(
        source => [...source.matchAll(/const identityReady = Boolean\(([\s\S]*?)\n {2,6}\);/g)]
      ),
    ].map(match => match[1]);

    expect(identityGuards).toHaveLength(2);
    identityGuards.forEach(guard => {
      expect(guard).toContain('info.identityVerified');
      expect(guard).not.toContain('info.isNursing');
      expect(guard).not.toContain('info.listSource');
    });
    expect(identityGuards.filter(guard => guard.includes('&& handoffKind'))).toHaveLength(2);
    const scoresGuard = clinicalScoreRuntimeSource.match(
      /const scoresIdentityReady = info => Boolean\(([\s\S]*?)\);/
    )?.[1];
    expect(scoresGuard).toContain('info.identityVerified');
    expect(scoresGuard).toContain('info.practitionerId');
    expect(scoresGuard).toContain('info.practitionerRoleId');
    expect(scoresGuard).not.toContain('info.isNursing');
    expect(scoresGuard).not.toContain('info.listSource');
    expect(clinicalScoreRuntimeSource).toContain(
      'if (!scoresIdentityReady(info) || !clinicalRoleKind)'
    );
  });

  it('reserves PDF and spreadsheet vendors for the offscreen document', () => {
    const startup = backgroundSource.slice(0, backgroundSource.indexOf('const REPORT_FILE'));

    expect(startup).toContain("'salud/runtime-loader.js'");
    for (const vendor of ['jspdf.umd.min.js', 'pdf-lib.min.js', 'xlsx.full.min.js']) {
      expect(startup).not.toContain(vendor);
      expect(offscreen).toContain(`src="vendor/${vendor}"`);
    }
    expect(startup).toContain("'gestion-camas/gestion-camas-runtime.js'");
    expect(startup).toContain("'fichamedico/fichamedico-transport-runtime.js'");
    expect(startup).toContain("'clinico/clinical-score-runtime.js'");
    expect(startup).toContain("'clinico/clinical-write-recovery-policy.js'");
    expect(startup.indexOf("'clinico/clinical-write-recovery-policy.js'")).toBeLessThan(
      startup.indexOf("'clinico/clinical-write-runtime.js'")
    );
    expect(startup).toContain('!self.HhrClinicalWriteRecoveryPolicy ||');
    expect(clinicalWriteRecoveryPolicySource).toContain(
      'root.HhrClinicalWriteRecoveryPolicy = Object.freeze({'
    );
    expect(startup).toContain('No se pudo cargar el runtime de lectura de Scores.');
    expect(startup).toContain("'clinico/clinical-score-write-runtime.js'");
    expect(startup).toContain("'clinico/clinical-score-write-model.js'");
    expect(startup).toContain('!self.HhrClinicalScoreWriteModel ||');
    expect(clinicalScoreWriteModelSource).toContain(
      'root.HhrClinicalScoreWriteModel = Object.freeze({'
    );
    expect(startup).toContain('No se pudo cargar el runtime de escritura de Scores.');
    expect(clinicalScoreWriteRuntimeSource).toContain(
      'root.HhrClinicalScoreWriteRuntime = Object.freeze({ create, buildClinicalAge });'
    );
    expect(startup).toContain("'clinico/clinical-batch-print-runtime.js'");
    expect(startup).toContain('No se pudo cargar el runtime batch de documentos hospitalizados.');
    expect(clinicalBatchPrintRuntimeSource).toContain(
      'root.HhrClinicalBatchPrintRuntime = Object.freeze({ create });'
    );
  });

  it('only verifies already-registered runtimes and never performs a late import', () => {
    const context = vm.createContext({
      HhrPrescriptionPdf: {},
      HhrPdfPrint: {},
      HhrExamRequestPrintUi: {},
      HhrExamRequestPdf: {},
      XLSX: {},
      RayenReportParser: {},
    });
    vm.runInContext(loaderSource, context);
    const runtime = context.HhrExtensionRuntime as {
      ensurePdf: () => void;
      ensureSpreadsheet: () => void;
    };

    runtime.ensurePdf();
    runtime.ensureSpreadsheet();
    const executableSource = loaderSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(executableSource).not.toMatch(/\bimportScripts\s*\(/);
  });

  it('fails with a reload instruction when startup registration is incomplete', () => {
    const context = vm.createContext({});
    vm.runInContext(loaderSource, context);
    const runtime = context.HhrExtensionRuntime as { ensurePdf: () => void };

    expect(() => runtime.ensurePdf()).toThrow(/Recarga la extensión/);
  });

  it('evaluates the complete classic service worker with every declared startup runtime', () => {
    const localStorage = {
      get: async () => ({}),
      set: async () => undefined,
      remove: async () => undefined,
    };
    const context = vm.createContext({
      console,
      crypto: globalThis.crypto,
      TextEncoder,
      TextDecoder,
      AbortController,
      fetch: globalThis.fetch,
      URL,
      Blob,
      atob,
      btoa,
      setTimeout,
      clearTimeout,
      chrome: {
        runtime: {
          getManifest: () => ({ version: '0.23.1' }),
          getURL: (value: string) => `chrome-extension://test/${value}`,
          onMessage: { addListener: () => undefined },
        },
        storage: { local: localStorage, session: localStorage },
        // A Chrome MV3 worker always exposes chrome.permissions; optional APIs such as cookies do not.
        permissions: { contains: async () => false, onAdded: { addListener: () => undefined } },
        tabs: {
          onRemoved: { addListener: () => undefined },
          query: async () => [],
          sendMessage: async () => undefined,
          update: async () => undefined,
          create: async () => undefined,
        },
        windows: {
          create: async () => undefined,
          update: async () => undefined,
        },
        downloads: {},
      },
    });
    Object.assign(context, {
      self: context,
      importScripts: (...files: string[]) => {
        for (const file of files) {
          vm.runInContext(readFileSync(path.join(extensionDirectory, file), 'utf8'), context, {
            filename: file,
          });
        }
      },
    });

    vm.runInContext(backgroundSource, context, { filename: 'background.js' });

    const globals: {
      jspdf?: { jsPDF?: unknown };
      PDFLib?: { PDFDocument?: unknown };
      HhrPrescriptionPdf?: unknown;
      HhrExamRequestPrintUi?: unknown;
      HhrExamRequestPdf?: unknown;
      HhrPdfPrint?: unknown;
      XLSX?: unknown;
    } = context;

    expect(globals.jspdf).toBeUndefined();
    expect(globals.PDFLib).toBeUndefined();
    expect(globals.XLSX).toBeUndefined();
    expect(globals.HhrExamRequestPrintUi).toBeDefined();
    for (const script of [
      'centro/prescription-pdf.js',
      'centro/exam-request-pdf.js',
      'documentos/pdf-print.js',
    ]) {
      expect(offscreen).toContain(`src="${script}"`);
    }
    expect(patientContextSource).toContain('firstTruthy(header.birthDate)');
    expect(patientContextSource).toContain('formatAgeLabel');
  });

  it('bounds backend and tab communication and settles every asynchronous message branch', () => {
    expect(backgroundSource).toContain('BACKEND_REQUEST_TIMEOUT_MS = 45_000');
    expect(backgroundSource).toContain('TAB_MESSAGE_TIMEOUT_MS = 50_000');
    expect(backgroundSource).toContain('HEALTH_PROBE_TIMEOUT_MS = 5_000');
    expect(fichaMedicoTransportSource).toContain('sendMessage: sendRawMessage, withTimeout');
    expect(fichaMedicoTransportSource).toContain('timeoutMs: tabMessageTimeoutMs');
    expect(fichaMedicoTransportSource).toContain('sendMessage: sendHealthProbe');
    expect(gestionCamasRuntimeSource).toContain('extensionHealth.orderTabs(tabs)');
    expect(fichaMedicoTransportSource).toContain('response && !response.error');
    expect(backgroundSource).toContain('self.HhrExtensionRuntime.fetchWithTimeout(');
    expect(loaderSource.match(/await fetch\(/g) || []).toHaveLength(1);
    expect(backgroundSource).not.toContain('.then(sendResponse)');
  });

  it('keeps the retained Gestion de Camas session verified and facility-bound', () => {
    expect(gestionCamasSource).toContain(
      "const sessionKey = [auth, base, facId, connectionAttemptId].join('|')"
    );
    expect(gestionCamasSource).toContain('!/^\\d+$/.test(facId)');
    expect(gestionCamasSource).toContain('auth !== capturedAuth');
    expect(gestionCamasSource).toContain('d.rehydrated === true');
    expect(gestionCamasSource).toContain('capturedAuthConnectionAttemptId');
    expect(gestionCamasSource).toContain(
      'this.__gcConnectionAttemptId = activeConnectionAttemptId'
    );
    expect(gestionCamasSource).not.toContain('verified: Boolean(verified)');
    expect(gestionCamasRuntimeSource).toContain('sameGestionCamasSession(current, record)');
    expect(gestionCamasRuntimeSource).toContain('record.sourceTabId = normalizedSourceTabId');
    // La captura adelantada al handshake adopta el id del intento pendiente;
    // cualquier otra conserva el id con el que llegó.
    expect(gestionCamasRuntimeSource).toContain(
      "matchesPendingAttempt && pending ? String(pending.attemptId || '') : suppliedAttemptId"
    );
    expect(gestionCamasRuntimeSource).toContain('attemptId: crypto.randomUUID()');
    expect(gestionCamasRuntimeSource).toContain('RAYEN_GC_SET_CONNECTION_ATTEMPT');
    expect(workerRoutes).toContain('[M.GC_DOCUMENT_READY]: runtimeRoute(');
    expect(gestionCamasRuntimeSource).toContain('CONNECTION_CONTROL_STORAGE_KEY');
    expect(gestionCamasRuntimeSource).toContain('CLOSING_WINDOW_STORAGE_KEY');
    expect(gestionCamasRuntimeSource).toContain('clearUnusableGestionCamasSession');
    expect(gestionCamasRuntimeSource).toContain(
      'const verified = await verifyGestionCamasSession(candidate, verificationTimeoutMs)'
    );
    expect(gestionCamasRuntimeSource).toContain(
      'if (verified.record) return { record: verified.record }'
    );
    expect(gestionCamasRuntimeSource).toContain('isClosingGestionCamasWindow(closing, windowId)');
    expect(gestionCamasRuntimeSource).toContain('return { replaced: true }');
    expect(gestionCamasRuntimeSource).toMatch(
      /mutateGestionCamasSession\(async \(\) => \{\s+const pending = await readPendingGestionCamasConnection\(\)/
    );
    expect(gestionCamasEgresoQuerySource).toContain('if (!(await markSessionVerified(record)))');
    expect(gestionCamasRuntimeSource).toContain("? 'expired' : 'changed'");
    expect(gestionCamasRuntimeSource).toContain('if (response.status === 401)');
    expect(gestionCamasRuntimeSource).toContain("if (response.status === 403) return 'forbidden'");
    expect(gestionCamasRuntimeSource).not.toContain(
      'response.status === 401 || response.status === 403'
    );
  });

  it('keeps the application and extension health protocol versions aligned', () => {
    const extensionVersion = backgroundSource.match(
      /\bEXTENSION_PROTOCOL_VERSION\s*=\s*(\d+)/
    )?.[1];
    const applicationVersion = healthBridgeSource.match(
      /\bRAYEN_EXTENSION_PROTOCOL_VERSION\s*=\s*(\d+)/
    )?.[1];

    expect(extensionVersion).toBeDefined();
    expect(applicationVersion).toBe(extensionVersion);
  });
});
