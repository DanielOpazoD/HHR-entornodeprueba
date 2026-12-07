import { resolveExtensionPath } from './extensionSourcePath';
// @vitest-environment jsdom
import { readHhrBridgeSource } from './support/hhrOriginPolicyFixture';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RAYEN_CUDYR_CATEGORIES_REQUEST_TYPE,
  RAYEN_CUDYR_CATEGORIES_RESULT_TYPE,
  requestCudyrCategories,
} from '@/features/rayen-import/bridge/rayenImportBridge';

const contentBridgeSource = readHhrBridgeSource('content-hhr.js');
const bridgeGenerationSource = readFileSync(resolveExtensionPath('bridge-generation.js'), 'utf8');

describe('CUDYR evidence contract', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('accepts CUDYR after a slow backend read instead of discarding it at 15 seconds', async () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'postMessage').mockImplementation(message => {
      const request = message as { reqId: string };
      setTimeout(
        () =>
          window.dispatchEvent(
            new MessageEvent('message', {
              source: window,
              origin: window.location.origin,
              data: {
                type: RAYEN_CUDYR_CATEGORIES_RESULT_TYPE,
                reqId: request.reqId,
                items: [],
                source: 'gestion_camas',
                historyAvailable: true,
              },
            })
          ),
        44_000
      );
    });
    const result = requestCudyrCategories();
    await vi.advanceTimersByTimeAsync(44_000);
    await expect(result).resolves.toMatchObject({
      source: 'gestion_camas',
      historyAvailable: true,
      error: undefined,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('still reports an unavailable source when the extension never answers', async () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'postMessage').mockImplementation(() => undefined);
    const result = requestCudyrCategories();
    await vi.runAllTimersAsync();
    await expect(result).resolves.toMatchObject({
      items: [],
      error: expect.stringContaining('espera agotado'),
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves official-history provenance from the page bridge', async () => {
    vi.spyOn(window, 'postMessage').mockImplementation(message => {
      const request = message as { reqId: string };
      if ((message as { type?: string }).type !== RAYEN_CUDYR_CATEGORIES_REQUEST_TYPE) return;
      queueMicrotask(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: window,
            origin: window.location.origin,
            data: {
              type: RAYEN_CUDYR_CATEGORIES_RESULT_TYPE,
              reqId: request.reqId,
              items: [],
              source: 'gestion_camas',
              historyAvailable: true,
              warning: 'metadatos opcionales incompletos',
            },
          })
        );
      });
    });

    await expect(requestCudyrCategories(100)).resolves.toEqual({
      items: [],
      source: 'gestion_camas',
      historyAvailable: true,
      warning: 'metadatos opcionales incompletos',
      error: undefined,
    });
  });

  it('forwards authority metadata from the extension worker into HHR', async () => {
    let onMessage:
      | ((event: { source: unknown; origin?: string; data: Record<string, unknown> }) => void)
      | undefined;
    const postMessage = vi.fn();
    const workerResponse = {
      items: [],
      source: 'ficha_medico',
      historyAvailable: false,
      warning: 'Gestión de Camas no disponible.',
    };
    const sendMessage = vi.fn(
      (message: { type?: string }, callback?: (response: Record<string, unknown>) => void) => {
        if (message.type === 'RAYEN_EXTENSION_RUNTIME_CONTEXT_REQUEST') {
          callback?.({
            version: '0.48.10',
            runtimeGeneration: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          });
          return Promise.resolve(undefined);
        }
        return Promise.resolve(workerResponse);
      }
    );
    const windowObject = {
      location: { origin: 'http://localhost:3000' },
      addEventListener: vi.fn((type: string, listener: typeof onMessage) => {
        if (type === 'message') onMessage = listener;
      }),
      postMessage,
    };
    const context = vm.createContext({
      window: windowObject,
      chrome: {
        runtime: {
          id: 'current-extension',
          sendMessage,
          getManifest: () => ({ version: '0.48.10' }),
          onMessage: { addListener: vi.fn() },
        },
      },
      console,
      setTimeout,
      clearTimeout,
      HhrRayenMessageContract: {
        types: {
          CUDYR_CATEGORIES_REQUEST: 'RAYEN_CUDYR_CATEGORIES_REQUEST',
          EXTENSION_RUNTIME_CONTEXT_REQUEST: 'RAYEN_EXTENSION_RUNTIME_CONTEXT_REQUEST',
        },
      },
    });
    vm.runInContext(bridgeGenerationSource, context, { filename: 'bridge-generation.js' });
    vm.runInContext(contentBridgeSource, context, { filename: 'content-hhr.js' });

    onMessage?.({
      source: windowObject,
      origin: windowObject.location.origin,
      data: { type: 'HHR_RAYEN_CUDYR_CATEGORIES_REQUEST', reqId: 'cudyr-contract-1' },
    });

    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({ type: 'RAYEN_CUDYR_CATEGORIES_REQUEST' })
    );
    expect(postMessage).toHaveBeenCalledWith(
      {
        type: 'HHR_RAYEN_CUDYR_CATEGORIES_RESULT',
        reqId: 'cudyr-contract-1',
        items: [],
        source: 'ficha_medico',
        historyAvailable: false,
        warning: 'Gestión de Camas no disponible.',
        error: undefined,
      },
      'http://localhost:3000'
    );

    onMessage?.({
      source: windowObject,
      origin: windowObject.location.origin,
      data: {
        type: 'HHR_RAYEN_CUDYR_CATEGORIES_REQUEST',
        reqId: 'cudyr-contract-2',
        expectedEncounterIds: ['901', 'invalid', '902'],
      },
    });
    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        type: 'RAYEN_CUDYR_CATEGORIES_REQUEST',
        expectedEncounterIds: ['901', '902'],
      })
    );
  });
});
