import { resolveExtensionPath } from './extensionSourcePath';
import { readHhrBridgeSource } from './support/hhrOriginPolicyFixture';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { describe, expect, it, vi } from 'vitest';

const contentBridgeSource = readHhrBridgeSource('contenido/content-hhr.js');
const repairBridgeSource = readHhrBridgeSource('contenido/content-hhr-connection-repair.js');
const bridgeGenerationSource = readFileSync(
  resolveExtensionPath('salud/bridge-generation.js'),
  'utf8'
);
const healthPushOrderingSource = readFileSync(
  resolveExtensionPath('salud/health-push-ordering-runtime.js'),
  'utf8'
);

type PageMessage = { source: unknown; data: Record<string, unknown>; origin?: string };

const createHarness = (
  sendMessage: (message: Record<string, unknown>) => Promise<unknown>,
  { userActive = true }: { userActive?: boolean } = {}
) => {
  const pageListeners: Array<(event: PageMessage) => void> = [];
  let onRuntimeMessage:
    | ((
        message: Record<string, unknown>,
        sender: unknown,
        respond: (value: unknown) => void
      ) => unknown)
    | undefined;
  const postMessage = vi.fn();
  const windowObject = {
    location: { origin: 'http://localhost:3001' },
    addEventListener: vi.fn((type: string, listener: (event: PageMessage) => void) => {
      if (type === 'message') pageListeners.push(listener);
    }),
    postMessage,
  };
  const context = vm.createContext({
    window: windowObject,
    navigator: { userActivation: { isActive: userActive } },
    chrome: {
      runtime: {
        id: 'current-extension',
        sendMessage: (message: Record<string, unknown>, callback?: (value: unknown) => void) => {
          if (message.type === 'RAYEN_EXTENSION_RUNTIME_CONTEXT_REQUEST') {
            callback?.({
              version: '0.48.10',
              runtimeGeneration: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
            });
            return undefined;
          }
          return sendMessage(message);
        },
        getManifest: () => ({ version: '0.48.10' }),
        lastError: undefined,
        onMessage: {
          addListener: vi.fn(listener => {
            onRuntimeMessage = listener;
          }),
        },
      },
    },
    console,
    setTimeout,
    clearTimeout,
    HhrRayenMessageContract: {
      types: {
        HHR_SESSION_CHANGED: 'RAYEN_HHR_SESSION_CHANGED',
        EXTENSION_RUNTIME_CONTEXT_REQUEST: 'RAYEN_EXTENSION_RUNTIME_CONTEXT_REQUEST',
        EXTENSION_HEALTH_REQUEST: 'RAYEN_EXTENSION_HEALTH_REQUEST',
        GC_CONNECT_REQUEST: 'RAYEN_GC_CONNECT_REQUEST',
        CUDYR_CATEGORIES_REQUEST: 'RAYEN_CUDYR_CATEGORIES_REQUEST',
        CONNECTION_REPAIR_REQUEST: 'RAYEN_CONNECTION_REPAIR_REQUEST',
        EGRESO_LOOKUP_REQUEST: 'RAYEN_EGRESO_LOOKUP_REQUEST',
      },
    },
  });
  vm.runInContext(bridgeGenerationSource, context, { filename: 'salud/bridge-generation.js' });
  vm.runInContext(healthPushOrderingSource, context, {
    filename: 'salud/health-push-ordering-runtime.js',
  });
  vm.runInContext(repairBridgeSource, context, {
    filename: 'contenido/content-hhr-connection-repair.js',
  });
  vm.runInContext(
    readFileSync(resolveExtensionPath('salud/health-request-runtime.js'), 'utf8'),
    context,
    { filename: 'salud/health-request-runtime.js' }
  );
  vm.runInContext(contentBridgeSource, context, { filename: 'contenido/content-hhr.js' });
  return {
    onMessage: (event: PageMessage) =>
      pageListeners.forEach(listener =>
        listener({ origin: windowObject.location.origin, ...event })
      ),
    onRuntimeMessage,
    postMessage,
    windowObject,
    reinject: () =>
      vm.runInContext(contentBridgeSource, context, { filename: 'contenido/content-hhr.js' }),
  };
};

describe('content-hhr · relé de conexión de Gestión de Camas', () => {
  it('conserva el contrato y la cobertura de una captura CUDYR oficial', async () => {
    const capture = {
      items: [{ encId: '901', metadataComplete: true }],
      source: 'gestion_camas',
      historyAvailable: true,
      captureContract: 1,
      observedEpisodeIds: ['901'],
      metadataStatus: 'complete',
    };
    const relay = createHarness(vi.fn(async () => capture));
    relay.onMessage({
      source: relay.windowObject,
      data: { type: 'HHR_RAYEN_CUDYR_CATEGORIES_REQUEST', reqId: 'capture-1' },
    });
    await vi.waitFor(() =>
      expect(relay.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          ...capture,
          type: 'HHR_RAYEN_CUDYR_CATEGORIES_RESULT',
          reqId: 'capture-1',
        }),
        'http://localhost:3001'
      )
    );
  });

  it('forwards active source verification to the background health reader', async () => {
    const sendMessage = vi.fn().mockResolvedValue({ version: 'test' });
    const relay = createHarness(sendMessage);
    relay.onMessage({
      source: relay.windowObject,
      data: {
        type: 'HHR_RAYEN_EXTENSION_HEALTH_REQUEST',
        reqId: 'preflight',
        verifySessions: true,
      },
    });
    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        type: 'RAYEN_EXTENSION_HEALTH_REQUEST',
        verifySessions: true,
      })
    );
  });

  it('al reinyectarse reemplaza al listener anterior sin duplicar solicitudes', async () => {
    const sendMessage = vi.fn().mockResolvedValue({ version: '0.48.27' });
    const relay = createHarness(sendMessage);
    relay.reinject();

    relay.onMessage({
      source: relay.windowObject,
      data: { type: 'HHR_RAYEN_EXTENSION_HEALTH_REQUEST', reqId: 'health-after-update' },
    });
    await vi.waitFor(() => {
      expect(relay.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'HHR_RAYEN_EXTENSION_HEALTH_RESULT',
          reqId: 'health-after-update',
        }),
        'http://localhost:3001'
      );
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('no retransmite a HHR una publicación de salud anterior que llega tarde', () => {
    const { onRuntimeMessage, postMessage } = createHarness(vi.fn());

    onRuntimeMessage?.(
      {
        type: 'RAYEN_EXTENSION_HEALTH_PUSH',
        report: { version: '0.48.24' },
        publicationSequence: 12,
      },
      {},
      vi.fn()
    );
    onRuntimeMessage?.(
      {
        type: 'RAYEN_EXTENSION_HEALTH_PUSH',
        report: { version: '0.48.24' },
        publicationSequence: 11,
      },
      {},
      vi.fn()
    );

    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'HHR_RAYEN_EXTENSION_HEALTH_PUSH',
        publicationSequence: 12,
      }),
      'http://localhost:3001'
    );
  });

  it('conserva el reqId del egreso en runtime y acepta sólo su respuesta correlacionada', async () => {
    const results = [{ run: '17.752.753-1', dischargeDate: '2026-09-13' }];
    const sendMessage = vi.fn(async () => ({ reqId: 'egreso-1', results }));
    const { onMessage, postMessage, windowObject } = createHarness(sendMessage);

    onMessage?.({
      source: windowObject,
      origin: windowObject.location.origin,
      data: {
        type: 'HHR_RAYEN_EGRESO_LOOKUP_REQUEST',
        reqId: 'egreso-1',
        runs: ['17752753-1'],
        targets: [{ run: '17752753-1', encounterId: '141704' }],
      },
    });

    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        { type: 'HHR_RAYEN_EGRESO_LOOKUP_RESULT', reqId: 'egreso-1', results },
        'http://localhost:3001'
      )
    );
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'RAYEN_EGRESO_LOOKUP_REQUEST', reqId: 'egreso-1' })
    );
  });

  it('descarta una respuesta de egreso con reqId distinto', async () => {
    const sendMessage = vi.fn(async () => ({
      reqId: 'egreso-anterior',
      results: [{ run: '17.752.753-1', dischargeDate: '2026-09-12' }],
    }));
    const { onMessage, postMessage, windowObject } = createHarness(sendMessage);

    onMessage?.({
      source: windowObject,
      origin: windowObject.location.origin,
      data: { type: 'HHR_RAYEN_EGRESO_LOOKUP_REQUEST', reqId: 'egreso-2', runs: [] },
    });

    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        { type: 'HHR_RAYEN_EGRESO_LOOKUP_RESULT', reqId: 'egreso-2', results: [] },
        'http://localhost:3001'
      )
    );
  });

  it('traduce la petición de la página al runtime y devuelve el resultado', async () => {
    const sendMessage = vi.fn(async () => ({ ok: true }));
    const { onMessage, postMessage, windowObject } = createHarness(sendMessage);

    onMessage?.({
      source: windowObject,
      origin: windowObject.location.origin,
      data: { type: 'HHR_RAYEN_GC_CONNECT_REQUEST', reqId: 'req-1', renew: true },
    });
    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        { type: 'HHR_RAYEN_GC_CONNECT_RESULT', reqId: 'req-1', ok: true, error: undefined },
        'http://localhost:3001'
      )
    );
    expect(sendMessage).toHaveBeenCalledWith({ type: 'RAYEN_GC_CONNECT_REQUEST', renew: true });
  });

  it('degrada con ok:false cuando el runtime rechaza', async () => {
    const sendMessage = vi.fn(async () => {
      throw new Error('sin worker');
    });
    const { onMessage, postMessage, windowObject } = createHarness(sendMessage);

    onMessage?.({
      source: windowObject,
      origin: windowObject.location.origin,
      data: { type: 'HHR_RAYEN_GC_CONNECT_REQUEST', reqId: 'req-2' },
    });
    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'HHR_RAYEN_GC_CONNECT_RESULT',
          reqId: 'req-2',
          ok: false,
          error: expect.stringContaining('sin worker'),
        }),
        'http://localhost:3001'
      )
    );
  });

  it('reutiliza la reparación limpia del runtime y conserva la correlación de la página', async () => {
    const report = { version: '0.48.61', checkedAt: '2026-09-04T12:00:00.000Z' };
    const sendMessage = vi.fn(async () => ({
      ok: false,
      state: 'needs-login',
      requiresLogin: true,
      message: 'Completa el acceso.',
      report,
    }));
    const { onMessage, postMessage, windowObject } = createHarness(sendMessage);

    onMessage?.({
      source: windowObject,
      origin: windowObject.location.origin,
      data: { type: 'HHR_RAYEN_CONNECTION_REPAIR_REQUEST', reqId: 'repair-1' },
    });
    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        {
          type: 'HHR_RAYEN_CONNECTION_REPAIR_RESULT',
          reqId: 'repair-1',
          ok: false,
          state: 'needs-login',
          message: 'Completa el acceso.',
          error: undefined,
          requiresLogin: true,
          report,
        },
        'http://localhost:3001'
      )
    );
    expect(sendMessage).toHaveBeenCalledWith({ type: 'RAYEN_CONNECTION_REPAIR_REQUEST' });
  });

  it('degrada la reparación a error sin abrir pestañas desde la aplicación', async () => {
    const sendMessage = vi.fn(async () => {
      throw new Error('contexto invalidado');
    });
    const { onMessage, postMessage, windowObject } = createHarness(sendMessage);

    onMessage?.({
      source: windowObject,
      origin: windowObject.location.origin,
      data: { type: 'HHR_RAYEN_CONNECTION_REPAIR_REQUEST', reqId: 'repair-2' },
    });
    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'HHR_RAYEN_CONNECTION_REPAIR_RESULT',
          reqId: 'repair-2',
          ok: false,
          error: expect.stringContaining('contexto invalidado'),
        }),
        'http://localhost:3001'
      )
    );
  });

  it('comunica errores de otra pestaña mientras el relé actual sigue vigente', async () => {
    const sendMessage = vi.fn((_message: Record<string, unknown>): Promise<unknown> => {
      throw new Error('Extension context invalidated');
    });
    const { onMessage, postMessage, windowObject } = createHarness(sendMessage);

    onMessage?.({
      source: windowObject,
      origin: windowObject.location.origin,
      data: { type: 'HHR_RAYEN_CONNECTION_REPAIR_REQUEST', reqId: 'repair-sync-error' },
    });
    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          reqId: 'repair-sync-error',
          ok: false,
          error: 'Error: Extension context invalidated',
        }),
        'http://localhost:3001'
      )
    );
  });

  it('no permite abrir pestañas sin una activación real del usuario', async () => {
    const sendMessage = vi.fn(async () => ({ ok: true }));
    const { onMessage, postMessage, windowObject } = createHarness(sendMessage, {
      userActive: false,
    });

    onMessage?.({
      source: windowObject,
      origin: windowObject.location.origin,
      data: { type: 'HHR_RAYEN_CONNECTION_REPAIR_REQUEST', reqId: 'repair-without-gesture' },
    });
    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'HHR_RAYEN_CONNECTION_REPAIR_RESULT',
          reqId: 'repair-without-gesture',
          ok: false,
          error: expect.stringContaining('acción del usuario'),
        }),
        'http://localhost:3001'
      )
    );
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('confirma que el relé HHR pertenece a la versión y generación vigentes', async () => {
    const { onRuntimeMessage } = createHarness(vi.fn());
    const response = new Promise<Record<string, unknown>>(resolve => {
      const keepAlive = onRuntimeMessage?.(
        {
          type: 'RAYEN_EXTENSION_HHR_HEALTH_PING',
          runtimeGeneration: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        },
        {},
        value => resolve(value as Record<string, unknown>)
      );
      expect(keepAlive).toBe(true);
    });

    await expect(response).resolves.toMatchObject({
      ready: true,
      reason: 'connected',
      bridgeVersion: '0.48.10',
      bridgeGeneration: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    });
  });
});

it('forwards session revocation silently and rejects messages from another origin or window', async () => {
  const send = vi.fn().mockResolvedValue({ ok: true });
  const h = createHarness(send);
  h.onMessage({
    source: h.windowObject,
    data: { type: 'HHR_RAYEN_SESSION_CHANGED' },
    origin: 'https://untrusted.invalid',
  });
  h.onMessage({ source: {}, data: { type: 'HHR_RAYEN_SESSION_CHANGED' } });
  expect(send).not.toHaveBeenCalled();
  h.onMessage({ source: h.windowObject, data: { type: 'HHR_RAYEN_SESSION_CHANGED' } });
  await Promise.resolve();
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'RAYEN_HHR_SESSION_CHANGED' });
  expect(h.postMessage).not.toHaveBeenCalled();
});
