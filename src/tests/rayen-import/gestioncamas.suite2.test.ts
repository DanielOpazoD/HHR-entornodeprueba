import '~/eloisa-extension/salud/connection-relay-recovery.js';
import '~/eloisa-extension/gestion-camas/gestion-camas-egreso-report-runtime.js';
import '~/eloisa-extension/gestion-camas/gestion-camas-health.js';
import '~/eloisa-extension/gestion-camas/gestion-camas-session-health.js';
import '~/eloisa-extension/salud/health-check.js';
import { resolveExtensionPath } from './extensionSourcePath';
import fs, { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('gestionCamasDischargeReportRuntime', () => {
  interface DownloadRuntime {
    create: (dependencies: Record<string, unknown>) => {
      download: (input: { encId: string }) => Promise<Record<string, unknown>>;
    };
  }
  interface EvidenceRuntime {
    create: (dependencies: Record<string, unknown>) => {
      read: (input: { encId: string; sender: object }) => Promise<Record<string, unknown>>;
    };
  }
  interface FetcherRuntime {
    create: (
      dependencies: Record<string, unknown>
    ) => (encId: string) => Promise<Record<string, unknown>>;
  }

  const context = vm.createContext({ URL });
  vm.runInContext(
    readFileSync(
      resolveExtensionPath('gestion-camas/gestion-camas-statistical-report-fetcher.js'),
      'utf8'
    ),
    context
  );
  vm.runInContext(
    readFileSync(
      resolveExtensionPath('gestion-camas/gestion-camas-discharge-report-runtime.js'),
      'utf8'
    ),
    context
  );
  vm.runInContext(
    readFileSync(
      resolveExtensionPath('gestion-camas/gestion-camas-statistical-evidence-runtime.js'),
      'utf8'
    ),
    context
  );
  const fetcherRuntime = (
    context as unknown as {
      HhrGestionCamasStatisticalReportFetcher: FetcherRuntime;
    }
  ).HhrGestionCamasStatisticalReportFetcher;
  const downloadRuntime = (
    context as unknown as {
      HhrGestionCamasDischargeReportRuntime: DownloadRuntime;
    }
  ).HhrGestionCamasDischargeReportRuntime;
  const evidenceRuntime = (
    context as unknown as {
      HhrGestionCamasStatisticalEvidenceRuntime: EvidenceRuntime;
    }
  ).HhrGestionCamasStatisticalEvidenceRuntime;

  describe('Gestión de Camas statistical-discharge report runtime', () => {
    it('downloads the exact episode PDF and revalidates the session', async () => {
      const record = {
        apiBase: 'https://hospbackend.rayensalud.cl/Hospitalizados/api/',
        token: 'secret',
      };
      const buffer = new ArrayBuffer(4);
      const fetchOfficialPdf = vi.fn(async () => ({ buffer }));
      const markSessionVerified = vi.fn(async () => true);
      const downloadPdfBuffer = vi.fn(async () => ({ downloaded: true }));
      const fetchReport = fetcherRuntime.create({
        resolveSession: vi.fn(async () => ({ record })),
        fetchOfficialPdf,
        markSessionVerified,
      });
      const operation = downloadRuntime.create({
        fetchReport,
        downloadPdfBuffer,
      });

      await expect(operation.download({ encId: '141704' })).resolves.toEqual({
        downloaded: true,
        ok: true,
      });
      expect(fetchOfficialPdf).toHaveBeenCalledWith({
        ...record,
        url: 'https://hospbackend.rayensalud.cl/Hospitalizados/api/report/Informe_Estadistico_Egreso_Hospitalario_CARTA.pdf?ENC_ID=141704',
        label: 'el informe estadístico de egreso',
      });
      expect(markSessionVerified).toHaveBeenCalledWith(record);
      expect(downloadPdfBuffer).toHaveBeenCalledWith({
        buffer,
        filename: 'Egreso_estadistico_141704.pdf',
      });
    });

    it('rejects invalid episodes and session changes without downloading', async () => {
      const downloadPdfBuffer = vi.fn();
      const invalidFetch = fetcherRuntime.create({
        resolveSession: vi.fn(),
        fetchOfficialPdf: vi.fn(),
        markSessionVerified: vi.fn(),
      });
      const invalid = downloadRuntime.create({
        fetchReport: invalidFetch,
        downloadPdfBuffer,
      });
      await expect(invalid.download({ encId: '../other' })).resolves.toMatchObject({
        error: expect.stringContaining('episodio válido'),
      });

      const changedFetch = fetcherRuntime.create({
        resolveSession: vi.fn(async () => ({
          record: { apiBase: 'https://example.test/api', token: 't' },
        })),
        fetchOfficialPdf: vi.fn(async () => ({ buffer: new ArrayBuffer(1) })),
        markSessionVerified: vi.fn(async () => false),
      });
      const changed = downloadRuntime.create({
        fetchReport: changedFetch,
        downloadPdfBuffer,
      });
      await expect(changed.download({ encId: '141704' })).resolves.toMatchObject({
        error: expect.stringContaining('sesión cambió'),
      });
      expect(downloadPdfBuffer).not.toHaveBeenCalled();
    });

    it('returns a controlled error when the stored API base is missing or invalid', async () => {
      const createFetch = (apiBase?: string) =>
        fetcherRuntime.create({
          resolveSession: vi.fn(async () => ({ record: { apiBase, token: 't' } })),
          fetchOfficialPdf: vi.fn(),
          markSessionVerified: vi.fn(),
        });

      await expect(createFetch()('141704')).resolves.toMatchObject({
        error: expect.stringContaining('Conecta Gestión de Camas'),
      });
      await expect(createFetch('no-es-una-url')('141704')).resolves.toMatchObject({
        error: expect.stringContaining('dirección válida'),
      });
    });

    it('returns base64 only for an exact episode authorized in the same HHR tab', async () => {
      const sender = { tab: { id: 44 }, origin: 'http://localhost:3000' };
      const buffer = Uint8Array.from([1, 2, 3]).buffer;
      const fetchReport = vi.fn(async () => ({ buffer }));
      const operation = evidenceRuntime.create({
        fetchReport,
        bufferToBase64: vi.fn(() => 'AQID'),
        isAuthorized: vi.fn((candidate, encId) => candidate === sender && encId === '142083'),
      });

      await expect(operation.read({ encId: '142083', sender })).resolves.toEqual({
        ok: true,
        base64: 'AQID',
      });
      await expect(operation.read({ encId: '142084', sender })).resolves.toEqual({
        error: 'El egreso individual no fue autorizado para esta sincronización.',
      });
      expect(fetchReport).toHaveBeenCalledOnce();
    });
  });
});

describe('gestionCamasEgresoReportRuntime', () => {
  type DownloadItem = { state?: string; filename?: string };
  type RuntimeFactory = {
    create: (dependencies: Record<string, unknown>) => {
      save: (args: { dateStart: string; dateEnd: string }) => Promise<Record<string, unknown>>;
    };
  };

  const factory = (
    globalThis as typeof globalThis & { HhrGestionCamasEgresoReportRuntime: RuntimeFactory }
  ).HhrGestionCamasEgresoReportRuntime;

  const createRuntime = (searchItems: () => DownloadItem[]) => {
    const downloads = {
      download: vi.fn(async () => 42),
      search: vi.fn((_query: object, callback: (items: DownloadItem[]) => void) => {
        callback(searchItems());
      }),
    };
    const runtime = factory.create({
      downloads,
      reportFile: 'reporte.xls',
      resolveSession: vi.fn(async () => ({
        record: { apiBase: 'https://gestion.test', facId: 1342, token: 'token' },
      })),
      classifyRejection: vi.fn(),
      markSessionVerified: vi.fn(async () => true),
      fetchWithTimeout: vi.fn(async () => ({
        ok: true,
        arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer,
      })),
      ensureSpreadsheet: vi.fn(),
      parseWorkbook: vi.fn(() => []),
      spreadsheet: {},
      bufferToBase64: vi.fn(() => 'AQID'),
    });
    return { runtime, downloads };
  };

  const range = { dateStart: '2026-07-24', dateEnd: '2026-07-25' };

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('Gestión de Camas egreso report runtime', () => {
    it('reports success only after Chrome confirms a completed download', async () => {
      const { runtime } = createRuntime(() => [
        { state: 'complete', filename: '/tmp/reporte.xls' },
      ]);

      await expect(runtime.save(range)).resolves.toMatchObject({
        ok: true,
        id: 42,
        path: '/tmp/reporte.xls',
        length: 3,
      });
    });

    it('returns an error when Chrome interrupts the download', async () => {
      const { runtime } = createRuntime(() => [{ state: 'interrupted' }]);

      await expect(runtime.save(range)).resolves.toEqual({
        error: 'La descarga del reporte se interrumpió. Reintenta la operación.',
      });
    });

    it('stops polling when Chrome never returns a terminal download state', async () => {
      vi.useFakeTimers();
      const { runtime, downloads } = createRuntime(() => []);
      const pending = runtime.save(range);

      await vi.advanceTimersByTimeAsync(30_200);

      await expect(pending).resolves.toEqual({
        error: 'La descarga del reporte no se completó a tiempo.',
      });
      expect(downloads.search).toHaveBeenCalled();
    });
  });
});

describe('gestionCamasHealthRelayRecovery', () => {
  const health = (
    globalThis as typeof globalThis & {
      HhrGestionCamasHealth: {
        create: (
          deps: Record<string, unknown>
        ) => (generation: string) => Promise<Record<string, unknown>>;
      };
      HhrExtensionHealth: Record<string, unknown>;
    }
  ).HhrGestionCamasHealth;

  const createCheck = (sendMessage: ReturnType<typeof vi.fn>) => {
    const recoverMissingReceiver = vi.fn(async () => ({ injected: true }));
    const readSession = vi.fn(async () => ({ sourceTabId: 7 }));
    const check = health.create({
      chromeApi: {
        tabs: {
          query: vi.fn(async () => [{ id: 7, url: 'https://hospitalizado.rayensalud.cl/#/bed' }]),
          sendMessage,
        },
      },
      extensionHealth: (
        globalThis as typeof globalThis & { HhrExtensionHealth: Record<string, unknown> }
      ).HhrExtensionHealth,
      session: {
        isUsable: () => true,
        isVerificationFresh: () => true,
        publicStatus: () => ({ status: 'ready', message: 'Sesión vigente.' }),
      },
      withTimeout: (promise: Promise<unknown>) => promise,
      healthProbeTimeoutMs: 5_000,
      recoverMissingReceiver,
      matchPattern: 'https://hospitalizado.rayensalud.cl/*',
      readSession,
      clearUnusableSession: vi.fn(),
      requestLiveSession: vi.fn(),
      verifySession: vi.fn(),
      readFichaScope: vi.fn(async () => '1342:3:5'),
      pairWithFicha: vi.fn(async (record: unknown) => ({ record })),
    });
    return { check, recoverMissingReceiver, readSession };
  };

  describe('Gestión de Camas health relay recovery', () => {
    it('reinjects a missing receiver in an already open tab and rechecks before reporting ready', async () => {
      const sendMessage = vi
        .fn()
        .mockRejectedValueOnce(
          new Error('Could not establish connection. Receiving end does not exist.')
        )
        .mockResolvedValueOnce({ ready: true, message: 'Gestión de Camas disponible.' });
      const { check, recoverMissingReceiver, readSession } = createCheck(sendMessage);

      await expect(check('generation')).resolves.toMatchObject({ status: 'ready' });
      expect(recoverMissingReceiver).toHaveBeenCalledExactlyOnceWith(7);
      expect(sendMessage).toHaveBeenCalledTimes(2);
      expect(readSession).toHaveBeenCalledOnce();
    });

    it('repairs a silent missing health listener without touching an authenticated session', async () => {
      const sendMessage = vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ ready: true, message: 'Gestión de Camas disponible.' });
      const { check, recoverMissingReceiver, readSession } = createCheck(sendMessage);

      await expect(check('generation')).resolves.toMatchObject({ status: 'ready' });
      expect(recoverMissingReceiver).toHaveBeenCalledExactlyOnceWith(7);
      expect(readSession).toHaveBeenCalledOnce();
      expect(sendMessage).toHaveBeenCalledTimes(2);
    });
  });
});

describe('hhrRelayReinjection', () => {
  const ORIGIN = 'https://hhr-hospitalizados.app';

  const installTwice = (file: string) => {
    const source = fs.readFileSync(resolveExtensionPath(file), 'utf8');
    const listeners = new Set<(event: unknown) => void>();
    const sendMessage = vi.fn(() => new Promise(() => undefined));
    const windowObject = {
      location: { origin: ORIGIN },
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        if (type === 'message') listeners.add(listener);
      },
      removeEventListener: (type: string, listener: (event: unknown) => void) => {
        if (type === 'message') listeners.delete(listener);
      },
      postMessage: vi.fn(),
    };
    const types = new Proxy({}, { get: (_target, name) => String(name) });
    const context = vm.createContext({
      window: windowObject,
      chrome: {
        runtime: {
          id: 'current-extension',
          sendMessage,
          getManifest: () => ({ version: '0.0.0' }),
          onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
        },
      },
      console,
      HhrAppOrigins: new Set([ORIGIN]),
      HhrRayenMessageContract: { types },
    });
    vm.runInContext(source, context, { filename: file });
    vm.runInContext(source, context, { filename: file });
    return { listeners, sendMessage, windowObject };
  };

  describe('reinjecting the HHR page relays after the extension worker restarts', () => {
    it.each([
      'contenido/content-hhr-sync-bundle.js',
      'contenido/content-hhr-patient-flow.js',
      'contenido/content-hhr-epicrisis.js',
      'contenido/content-hhr-patient-documents.js',
      'contenido/content-hhr-statistical-discharge.js',
      'contenido/content-hhr-statistical-evidence.js',
      'contenido/content-hhr-syslab.js',
    ])('%s keeps a single page listener', file => {
      expect(installTwice(file).listeners.size).toBe(1);
    });

    it('starts one census capture per request after a reinjection', () => {
      const { listeners, sendMessage, windowObject } = installTwice(
        'contenido/content-hhr-sync-bundle.js'
      );
      listeners.forEach(listener =>
        listener({
          source: windowObject,
          origin: ORIGIN,
          data: {
            type: 'HHR_RAYEN_REQUEST_SYNC_BUNDLE',
            requestId: 'sintetico',
            dateStart: '2026-10-31',
            dateEnd: '2026-11-01',
          },
        })
      );
      expect(sendMessage).toHaveBeenCalledOnce();
    });
  });
});
