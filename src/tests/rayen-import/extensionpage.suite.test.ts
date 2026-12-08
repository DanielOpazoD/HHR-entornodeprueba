import '~/eloisa-extension/bridge-generation.js';
import '~/eloisa-extension/fichamedico-device-evidence-runtime.js';
import { resolveExtensionPath } from './extensionSourcePath';
import {
  fichaMedicoActivityStampInRapaNui,
  fichaMedicoHistoryStampInRapaNui,
} from '@/features/rayen-import/mapping/fichaMedicoHistoryClock';
import fs, { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('extensionPageBridgeOriginGuard', () => {
  /**
   * Cada puente `window.postMessage` de la extensión (MAIN e ISOLATED) es la frontera entre la
   * página y el service worker. Validar solo `event.source === window` deja pasar cualquier
   * mensaje de la misma ventana sin importar su origen; desde ahora todos exigen además
   * `event.origin === window.location.origin`. Y la lectura de diagnósticos ya no sustituye el
   * identificador del profesional por uno fijo.
   */

  const extensionDir = resolveExtensionPath();
  const read = (file: string) => fs.readFileSync(path.join(extensionDir, file), 'utf8');

  const pageBridges = fs
    .readdirSync(extensionDir)
    .filter(file => /^(content-|inject-)[a-z-]+\.js$/.test(file))
    .filter(file => read(file).includes("addEventListener('message'"));

  describe('extension page bridges validate the message origin', () => {
    it('covers every content and inject script that listens to page messages', () => {
      expect(pageBridges.length).toBeGreaterThanOrEqual(8);
    });

    it.each(pageBridges)('%s never accepts a page message on source alone', file => {
      const source = read(file);
      expect(source).not.toMatch(/if \(event\.source !== window\) return;/);
      const guardsOrigin =
        /event\.origin !== window\.location\.origin/.test(source) ||
        /event\.origin === window\.location\.origin/.test(source);
      expect(guardsOrigin).toBe(true);
    });
  });

  describe('diagnosis reads fail closed without the practitioner id', () => {
    it('does not fall back to a hardcoded healthCarePractitionerId', () => {
      const inject = read('inject-fichamedico.js');
      expect(inject).not.toMatch(/\|\|\s*'7941'/);
      expect(inject).toContain('no expone el identificador del profesional');
    });
  });
});

describe('extensionRepairAndHandshakeHardening', () => {
  /**
   * Tres endurecimientos de la extensión que salieron de la revisión del 10-09:
   *  1. La reparación de conexión debe sondear las pestañas que acaba de abrir, no la caché de 3 s.
   *  2. El handshake de generación reintenta si el service worker estaba dormido en document_start.
   *  3. Los hooks `RAYEN_*_TEST_*` que permitían a cualquier script de la página disparar descargas
   *     y guardados privilegiados ya no existen en producción.
   */

  const read = (file: string) => fs.readFileSync(resolveExtensionPath(file), 'utf8');

  type Relay = {
    context: Promise<{ runtimeGeneration: string } | null>;
    getContext: () => Promise<{ runtimeGeneration: string } | null>;
    isCurrent: (data: Record<string, unknown>, runtimeGeneration: string) => boolean;
  };
  type BridgeGeneration = {
    createRelay: (input: Record<string, unknown>) => Relay;
  };
  const bridge = (globalThis as typeof globalThis & { HhrBridgeGeneration: BridgeGeneration })
    .HhrBridgeGeneration;

  const createChrome = (responses: Array<{ runtimeGeneration: string } | null>) => {
    let lastError: { message: string } | undefined;
    const sendMessage = vi.fn((_message: unknown, callback: (value: unknown) => void) => {
      const next = responses.shift();
      lastError = next
        ? undefined
        : { message: 'Could not establish connection. Receiving end does not exist.' };
      callback(next ?? undefined);
    });
    return {
      runtime: {
        sendMessage,
        get lastError() {
          return lastError;
        },
      },
    };
  };

  describe('generation handshake retries while the service worker wakes up', () => {
    afterEach(() => vi.useRealTimers());

    it('recovers after exhausted startup attempts and coalesces concurrent callers', async () => {
      let now = 0;
      const chromeApi = createChrome([null, null, null, { runtimeGeneration: 'recovered' }]);
      const relay = bridge.createRelay({
        chromeApi,
        runtimeMessages: {},
        extensionVersion: 'test',
        delay: async () => undefined,
        now: () => now,
      });
      await expect(relay.context).resolves.toBeNull();
      await expect(relay.getContext()).resolves.toBeNull();
      expect(chromeApi.runtime.sendMessage).toHaveBeenCalledTimes(3);
      now = 1000;
      const first = relay.getContext();
      expect(relay.getContext()).toBe(first);
      await expect(first).resolves.toEqual({ runtimeGeneration: 'recovered' });
      await expect(relay.getContext()).resolves.toEqual({ runtimeGeneration: 'recovered' });
      expect(chromeApi.runtime.sendMessage).toHaveBeenCalledTimes(4);
    });

    it('bounds a missing callback and ignores a late reply from a timed-out attempt', async () => {
      vi.useFakeTimers();
      const callbacks: Array<(value: unknown) => void> = [];
      const chromeApi = { runtime: { sendMessage: vi.fn((_m, cb) => callbacks.push(cb)) } };
      const relay = bridge.createRelay({
        chromeApi,
        runtimeMessages: {},
        maxAttempts: 1,
        requestTimeoutMs: 100,
        recoveryDelayMs: 100,
      });
      await vi.advanceTimersByTimeAsync(100);
      await expect(relay.context).resolves.toBeNull();
      await vi.advanceTimersByTimeAsync(100);
      const retry = relay.getContext();
      callbacks[0]({ runtimeGeneration: 'late' });
      callbacks[1]({ runtimeGeneration: 'current' });
      await expect(retry).resolves.toEqual({ runtimeGeneration: 'current' });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('ignores a callback delivered after Chrome invalidates the old extension runtime', async () => {
      let callback: ((value: unknown) => void) | undefined;
      const runtime = {
        sendMessage: vi.fn((_message: unknown, next: (value: unknown) => void) => {
          callback = next;
        }),
        get lastError(): undefined {
          throw new Error('Extension context invalidated.');
        },
      };
      const relay = bridge.createRelay({
        chromeApi: { runtime },
        runtimeMessages: {
          EXTENSION_RUNTIME_CONTEXT_REQUEST: 'RAYEN_EXTENSION_RUNTIME_CONTEXT_REQUEST',
        },
        extensionVersion: '0.48.27',
        maxAttempts: 1,
      });

      expect(() => callback?.({ runtimeGeneration: 'stale' })).not.toThrow();
      await expect(relay.context).resolves.toBeNull();
    });

    it('resolves with the context obtained on a later attempt', async () => {
      const chromeApi = createChrome([null, null, { runtimeGeneration: 'gen-b' }]);
      const delay = vi.fn(async (_ms: number) => undefined);
      const relay = bridge.createRelay({
        chromeApi,
        runtimeMessages: {
          EXTENSION_RUNTIME_CONTEXT_REQUEST: 'RAYEN_EXTENSION_RUNTIME_CONTEXT_REQUEST',
        },
        extensionVersion: '0.48.19',
        delay,
      });

      await expect(relay.context).resolves.toEqual({ runtimeGeneration: 'gen-b' });
      expect(chromeApi.runtime.sendMessage).toHaveBeenCalledTimes(3);
      // Backoff grows with the attempt: 250 ms, then 500 ms.
      expect(delay.mock.calls.map(call => call[0])).toEqual([250, 500]);
    });

    it('gives up after the bounded attempts and reports no context', async () => {
      const chromeApi = createChrome([null, null, null, null]);
      const relay = bridge.createRelay({
        chromeApi,
        runtimeMessages: {
          EXTENSION_RUNTIME_CONTEXT_REQUEST: 'RAYEN_EXTENSION_RUNTIME_CONTEXT_REQUEST',
        },
        extensionVersion: '0.48.19',
        maxAttempts: 2,
        delay: async () => undefined,
      });

      await expect(relay.context).resolves.toBeNull();
      expect(chromeApi.runtime.sendMessage).toHaveBeenCalledTimes(2);
    });
  });

  describe('compatible extension updates keep existing MAIN readers connected', () => {
    it.each(['0.48.25', '0.48.26'])(
      'accepts pre-protocol reader %s only with the same browser-session generation',
      legacyVersion => {
        const relay = bridge.createRelay({
          chromeApi: createChrome([]),
          runtimeMessages: {},
          extensionVersion: '0.48.27',
        });

        expect(
          relay.isCurrent(
            {
              injectVersion: legacyVersion,
              bridgeGeneration: 'generation-current',
            },
            'generation-current'
          )
        ).toBe(true);
        expect(
          relay.isCurrent(
            {
              injectVersion: legacyVersion,
              bridgeGeneration: 'generation-old',
            },
            'generation-current'
          )
        ).toBe(false);
      }
    );

    it('uses the bridge protocol after migration and rejects unknown legacy readers', () => {
      const relay = bridge.createRelay({
        chromeApi: createChrome([]),
        runtimeMessages: {},
        extensionVersion: '0.48.28',
      });

      expect(
        relay.isCurrent(
          {
            injectVersion: '0.48.27',
            bridgeProtocolVersion: 1,
            bridgeGeneration: 'generation-current',
          },
          'generation-current'
        )
      ).toBe(true);
      expect(
        relay.isCurrent(
          {
            injectVersion: '0.48.24',
            bridgeGeneration: 'generation-current',
          },
          'generation-current'
        )
      ).toBe(false);
    });
  });

  describe('connection repair probes the freshly opened tabs', () => {
    it('bypasses the short health cache and forwards the tab ids', () => {
      const background = read('background.js');
      expect(background).toContain('readHealth: targets => readExtensionHealthUncached(targets),');
      expect(background).not.toMatch(
        /HhrConnectionRepairRuntime\.create\(\{[^}]*readHealth: handleExtensionHealth/s
      );
    });
  });

  describe('no page-triggered privileged diagnostics in production', () => {
    it.each(['content-fichamedico.js', 'content-gestioncamas.js'])(
      '%s has no RAYEN_*_TEST_* hooks',
      file => {
        expect(read(file)).not.toMatch(/RAYEN_(FM|GC)_TEST_/);
      }
    );
  });

  describe('release checker keeps both MAIN-world injects in lockstep with the manifest', () => {
    it('validates inject-gestioncamas.js as well as inject-fichamedico.js', () => {
      const checker = fs.readFileSync(
        path.resolve('scripts/check-rayen-extension-release.mjs'),
        'utf8'
      );
      expect(checker).toContain("'inject-gestioncamas.js'");
      expect(checker).toContain('inject-gestioncamas.js declara INJECT_VERSION');
      const manifest = JSON.parse(read('manifest.json')) as { version: string };
      expect(read('inject-gestioncamas.js')).toContain(
        `const INJECT_VERSION = '${manifest.version}';`
      );
    });
  });
});

describe('fichaMedicoHistoryClock', () => {
  describe('Ficha Médico history times, read on the hospital clock', () => {
    it.each([
      [
        'summer time (mainland UTC-3, Rapa Nui UTC-5)',
        '2026-11-02T10:15:00',
        '2026-11-02T08:15:00',
      ],
      [
        'winter time (mainland UTC-4, Rapa Nui UTC-6)',
        '2026-07-13T07:30:00.123',
        '2026-07-13T05:30:00',
      ],
      ['a stamp written with a space', '2026-11-02 21:05', '2026-11-02T19:05:00'],
      [
        'early morning, which still belongs to the previous Rapa Nui day',
        '2026-10-15T01:20:00',
        '2026-10-14T23:20:00',
      ],
      [
        'the night summer time began (mainland 01:30 after the jump)',
        '2026-09-06T01:30:00',
        '2026-09-05T23:30:00',
      ],
    ])('converts %s', (_case, raw, rapaNui) => {
      expect(fichaMedicoHistoryStampInRapaNui(raw)).toBe(rapaNui);
    });

    it('converts a value that carries its own offset from its instant', () => {
      expect(fichaMedicoHistoryStampInRapaNui('2026-11-02T10:15:00-03:00')).toBe(
        '2026-11-02T08:15:00'
      );
    });

    it.each(['', 'sin fecha', '2026-02-30T10:00:00', '2026-11-02T25:00:00'])(
      'refuses %j instead of guessing',
      raw => {
        expect(fichaMedicoHistoryStampInRapaNui(raw)).toBeNull();
      }
    );

    it('leaves vital signs, which Ficha Médico already writes in Rapa Nui time, unchanged', () => {
      expect(fichaMedicoActivityStampInRapaNui('2026-11-02T09:10:00', 'vital-signs')).toBe(
        '2026-11-02T09:10:00'
      );
      expect(fichaMedicoActivityStampInRapaNui('2026-11-02T09:10:00', 'evolution')).toBe(
        '2026-11-02T07:10:00'
      );
    });
  });
});

describe('fichamedicoDeviceEvidenceRuntime', () => {
  type DeviceRuntimeFactory = {
    create: (dependencies: Record<string, unknown>) => {
      fetchDeviceEvidence: (input: Record<string, unknown>) => Promise<Record<string, unknown>>;
    };
  };

  const factory = (
    globalThis as typeof globalThis & {
      HhrFichaMedicoDeviceEvidenceRuntime: DeviceRuntimeFactory;
    }
  ).HhrFichaMedicoDeviceEvidenceRuntime;

  describe('Ficha Médico device evidence runtime', () => {
    const info = { role: 'Médico', practitionerId: '81' };
    const buffer = Uint8Array.from([0x25, 0x50, 0x44, 0x46]).buffer;
    let resolveSession: ReturnType<typeof vi.fn>;
    let readJson: ReturnType<typeof vi.fn>;
    let fetchDeviceReportBuffer: ReturnType<typeof vi.fn>;
    let clinicalDayAt: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      resolveSession = vi.fn().mockResolvedValue({ info });
      readJson = vi.fn();
      fetchDeviceReportBuffer = vi.fn().mockResolvedValue({ buffer });
      clinicalDayAt = vi.fn().mockReturnValue('2026-07-28');
    });

    const create = () =>
      factory.create({ resolveSession, readJson, fetchDeviceReportBuffer, clinicalDayAt });

    const backgroundRoute = () => {
      const source = readFileSync(resolveExtensionPath('background.js'), 'utf8');
      const start = source.indexOf('[RUNTIME_MESSAGES.DEVICE_REPORT_REQUEST]: runtimeRoute(');
      const end = source.indexOf('[RUNTIME_MESSAGES.PATIENT_FLOW_REPORT_REQUEST]', start);
      const runtime = create();
      const context = vm.createContext({
        RUNTIME_MESSAGES: { DEVICE_REPORT_REQUEST: 'device' },
        runtimeRoute: (handle: unknown) => handle,
        handleDeviceReportRequest: runtime.fetchDeviceEvidence,
      });
      return vm.runInContext('({' + source.slice(start, end) + '})', context).device;
    };

    it.each([
      { acceptEntries: true, fecha: '2026-07-28', source: 'json' },
      { acceptEntries: false, fecha: '2026-07-28', source: 'pdf' },
      { acceptEntries: undefined, fecha: '2026-07-28', source: 'pdf' },
      { acceptEntries: 'true', fecha: '2026-07-28', source: 'pdf' },
      { acceptEntries: true, fecha: '2026-07-27', source: 'pdf' },
    ])(
      'negotiates $source through the actual background route with $acceptEntries on $fecha',
      async entry => {
        readJson.mockResolvedValue({ data: [] });
        const result = await backgroundRoute()({
          encId: '141336',
          fecha: entry.fecha,
          acceptEntries: entry.acceptEntries,
        });
        expect(result.source).toBe(entry.source);
        if (entry.source === 'json') {
          expect(result.entries).toEqual([]);
          expect(readJson).toHaveBeenCalledTimes(1);
          expect(fetchDeviceReportBuffer).not.toHaveBeenCalled();
        } else {
          expect(readJson).not.toHaveBeenCalled();
          expect(fetchDeviceReportBuffer).toHaveBeenCalledTimes(1);
        }
      }
    );

    it('keeps the PDF fallback if a negotiated current-day JSON read fails through background', async () => {
      readJson.mockRejectedValue(new Error('synthetic offline'));
      const result = await backgroundRoute()({
        encId: '141336',
        fecha: '2026-07-28',
        acceptEntries: true,
      });
      expect(result).toEqual({ buffer, source: 'pdf' });
      expect(readJson).toHaveBeenCalledTimes(1);
      expect(fetchDeviceReportBuffer).toHaveBeenCalledTimes(1);
    });

    it.each([[null], [{ name: '' }], [false]])(
      'falls back to PDF on malformed rows without certifying absence (%j)',
      async data => {
        readJson.mockResolvedValue({ data });
        expect(
          await create().fetchDeviceEvidence({
            encId: 'synthetic-episode',
            fecha: '2026-07-28',
            info,
            acceptEntries: true,
          })
        ).toEqual({ buffer, source: 'pdf' });
      }
    );

    it('prefers the direct JSON projection without leaking extra patient fields', async () => {
      readJson.mockResolvedValue({
        data: [
          {
            name: 'Vía venosa periférica',
            location: 'Brazo derecho',
            measuredNumber: 20,
            installationDatetime: '2026-07-28T09:30:00-06:00',
            expirationDatetime: '2026-08-01T09:30:00-06:00',
            removedDatetime: null,
            archived: false,
            deleted: false,
            patientName: 'no debe salir del adaptador',
          },
        ],
      });

      await expect(
        create().fetchDeviceEvidence({
          encId: '141336',
          fecha: '2026-07-28',
          info,
          acceptEntries: true,
        })
      ).resolves.toEqual({
        source: 'json',
        entries: [
          {
            name: 'Vía venosa periférica',
            location: 'Brazo derecho',
            measuredNumber: 20,
            installationDatetime: '2026-07-28T09:30:00-06:00',
            expirationDatetime: '2026-08-01T09:30:00-06:00',
            removedDatetime: null,
            archived: false,
            deleted: false,
          },
        ],
      });
      expect(readJson).toHaveBeenCalledWith(
        expect.objectContaining({
          path: '/api/encounter/entrySummary/invasiveDeviceEntry/141336/1/81',
        })
      );
      expect(fetchDeviceReportBuffer).not.toHaveBeenCalled();
    });

    it('keeps the PDF response for page clients that did not negotiate JSON entries', async () => {
      await expect(
        create().fetchDeviceEvidence({ encId: '141336', fecha: '2026-07-28', info })
      ).resolves.toEqual({ buffer, source: 'pdf' });
      expect(readJson).not.toHaveBeenCalled();
      expect(fetchDeviceReportBuffer).toHaveBeenCalledTimes(1);
    });

    it('uses the PDF when the session role cannot select a role-specific JSON feed', async () => {
      resolveSession.mockResolvedValue({ info: { ...info, role: 'Paramédico' } });

      await expect(
        create().fetchDeviceEvidence({
          encId: '141336',
          fecha: '2026-07-28',
          info,
          acceptEntries: true,
        })
      ).resolves.toEqual({ buffer, source: 'pdf' });
      expect(readJson).not.toHaveBeenCalled();
      expect(fetchDeviceReportBuffer).toHaveBeenCalledTimes(1);
    });

    it('falls back to the daily PDF when the direct endpoint is unavailable', async () => {
      readJson.mockRejectedValue(new Error('HTTP 404'));

      await expect(
        create().fetchDeviceEvidence({
          encId: '141336',
          fecha: '2026-07-28',
          info,
          acceptEntries: true,
        })
      ).resolves.toEqual({ buffer, source: 'pdf' });
      expect(fetchDeviceReportBuffer).toHaveBeenCalledWith({
        encId: '141336',
        fecha: '2026-07-28',
        info,
      });
    });

    it('falls back to the daily PDF when the direct endpoint returns a malformed envelope', async () => {
      readJson.mockResolvedValue({ data: { items: [] } });

      await expect(
        create().fetchDeviceEvidence({
          encId: '141336',
          fecha: '2026-07-28',
          info,
          acceptEntries: true,
        })
      ).resolves.toEqual({ buffer, source: 'pdf' });
      expect(fetchDeviceReportBuffer).toHaveBeenCalledWith({
        encId: '141336',
        fecha: '2026-07-28',
        info,
      });
    });

    it('uses the date-aware PDF directly for a historical census', async () => {
      clinicalDayAt.mockReturnValue('2026-07-29');

      await expect(
        create().fetchDeviceEvidence({ encId: '141336', fecha: '2026-07-28', info })
      ).resolves.toEqual({ buffer, source: 'pdf' });
      expect(readJson).not.toHaveBeenCalled();
      expect(fetchDeviceReportBuffer).toHaveBeenCalledTimes(1);
    });
  });
});
