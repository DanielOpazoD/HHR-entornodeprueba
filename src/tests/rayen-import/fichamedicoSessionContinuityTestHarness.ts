import { resolveExtensionPath } from './extensionSourcePath';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const extensionSource = (file: string) => readFileSync(resolveExtensionPath(file), 'utf8');
const injectSource = extensionSource('fichamedico/inject-fichamedico.js');
const bridgeGenerationSource = extensionSource('salud/bridge-generation-main.js');
const isolationNormalizationSource = extensionSource(
  'fichamedico/fichamedico-isolation-normalization.js'
);
const diagnosisCodingSource = extensionSource('fichamedico/fichamedico-diagnosis-coding.js');
const normalizationSource = extensionSource('fichamedico/fichamedico-normalization.js');
const resilienceSource = extensionSource('fichamedico/fichamedico-read-resilience.js');
const censusSource = extensionSource('fichamedico/fichamedico-census-runtime.js');
const AUTH_HEADER_FIXTURE = ['HSP', 'fixture'].join(' ');
const RUNTIME_GENERATION_FIXTURE = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const MAIN_WORLD_GENERATION_KEY = '__hhrExtensionRuntimeGenerationV1__';

export type PostedMessage = {
  type?: string;
  reqId?: string;
  runtimeGeneration?: string;
  ready?: boolean;
  message?: string;
  error?: string | null;
  identity?: Record<string, unknown> | null;
  info?: Record<string, unknown> | null;
  snapshot?: {
    encounters?: Array<Record<string, unknown>>;
    isComplete?: boolean;
    clinicalCoverage?: Record<string, number>;
  };
};

export const createHarness = async (
  href: string,
  role = 'Médico',
  storedNursingContexts = new Map<string, string>(),
  additionalSessionFields: Record<string, unknown> = {},
  initiallyActive = true,
  apiResolver?: (url: string) => unknown,
  sessionInterceptor?: () => Promise<void>
) => {
  const listeners = new Map<string, Array<(event: unknown) => unknown>>();
  const posted: PostedMessage[] = [];
  let sessionActive = initiallyActive;
  const location = new URL(href);

  const addListener = (type: string, listener: (event: unknown) => unknown) => {
    const current = listeners.get(type) || [];
    current.push(listener);
    listeners.set(type, current);
  };
  const removeListener = (type: string, listener: (event: unknown) => unknown) => {
    const current = listeners.get(type) || [];
    listeners.set(
      type,
      current.filter(candidate => candidate !== listener)
    );
  };

  const sessionResponse = async () =>
    sessionActive
      ? {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            session: {
              ...{ [['to', 'ken'].join('')]: AUTH_HEADER_FIXTURE },
              facilityId: 1342,
              healthCarePractitionerId: 7936,
              healthCarePractitionerRoleId: 2,
              role,
              fullName: 'Profesional Prueba',
              ...additionalSessionFields,
            },
          }),
        }
      : {
          ok: false,
          status: 401,
          json: async () => ({ ok: false }),
        };

  const sessionStorage = {
    getItem: (key: string) => storedNursingContexts.get(key) ?? null,
    setItem: (key: string, value: string) => storedNursingContexts.set(key, value),
    removeItem: (key: string) => storedNursingContexts.delete(key),
  };

  const windowObject = {
    location: { href: location.href, origin: location.origin, pathname: location.pathname },
    fetch: async (input: unknown) => {
      if (String(input) === '/api/auth/session') {
        await sessionInterceptor?.();
        return sessionResponse();
      }
      if (apiResolver) {
        const value = apiResolver(String(input));
        return {
          ok: true,
          status: 200,
          json: async () => value,
        };
      }
      throw new Error(`Unexpected request: ${String(input)}`);
    },
    addEventListener: addListener,
    removeEventListener: removeListener,
    dispatchEvent: (event: { type: string }) => {
      for (const listener of listeners.get(event.type) || []) listener(event);
      return true;
    },
    postMessage: (message: PostedMessage) => posted.push(message),
  };
  Object.defineProperty(windowObject, MAIN_WORLD_GENERATION_KEY, {
    value: RUNTIME_GENERATION_FIXTURE,
    configurable: false,
    writable: false,
  });

  function XMLHttpRequestMock() {}
  XMLHttpRequestMock.prototype.open = () => undefined;
  XMLHttpRequestMock.prototype.setRequestHeader = () => undefined;

  const context = vm.createContext({
    console,
    URL,
    Headers,
    setTimeout,
    clearTimeout,
    window: windowObject,
    sessionStorage,
    document: {
      hidden: false,
      addEventListener: addListener,
    },
    history: {
      pushState: () => undefined,
      replaceState: () => undefined,
    },
    XMLHttpRequest: XMLHttpRequestMock,
    CustomEvent: class CustomEventMock {
      type: string;

      constructor(type: string) {
        this.type = type;
      }
    },
  });

  for (const name of [
    'contratos/shared-text-dom.js',
    'contratos/eloisa-map-main.js',
    'fichamedico/fichamedico-session-dom-helpers.js',
    'contratos/clinical-read-error-contract.js',
    'fichamedico/fichamedico-treating-physician-normalization.js',
    'fichamedico/fichamedico-main-census-bridge.js',
  ]) {
    vm.runInContext(readFileSync(resolveExtensionPath(name), 'utf8'), context, { filename: name });
  }
  vm.runInContext(isolationNormalizationSource, context, {
    filename: 'fichamedico/fichamedico-isolation-normalization.js',
  });
  vm.runInContext(diagnosisCodingSource, context, {
    filename: 'fichamedico/fichamedico-diagnosis-coding.js',
  });
  vm.runInContext(normalizationSource, context, {
    filename: 'fichamedico/fichamedico-normalization.js',
  });
  vm.runInContext(resilienceSource, context, {
    filename: 'fichamedico/fichamedico-read-resilience.js',
  });
  vm.runInContext(extensionSource('fichamedico/fichamedico-capture-cache.js'), context, {
    filename: 'fichamedico/fichamedico-capture-cache.js',
  });
  vm.runInContext(censusSource, context, { filename: 'fichamedico/fichamedico-census-runtime.js' });
  vm.runInContext(bridgeGenerationSource, context, { filename: 'salud/bridge-generation-main.js' });
  vm.runInContext(extensionSource('salud/connection-relay-recovery.js'), context, {
    filename: 'salud/connection-relay-recovery.js',
  });
  vm.runInContext(injectSource, context, { filename: 'fichamedico/inject-fichamedico.js' });

  const send = async (data: PostedMessage) => {
    const request = { runtimeGeneration: RUNTIME_GENERATION_FIXTURE, ...data };
    const callbacks = listeners.get('message') || [];
    await Promise.all(
      callbacks.map(callback =>
        callback({ source: windowObject, origin: windowObject.location.origin, data: request })
      )
    );
    return posted.findLast(message => message.reqId === data.reqId);
  };

  if (!sessionInterceptor) {
    await send({ type: 'RAYEN_FM_SESSION_STATUS_REQUEST', reqId: 'harness-ready' });
  }

  return {
    activateSession: () => {
      sessionActive = true;
    },
    expireSession: () => {
      sessionActive = false;
    },
    send,
  };
};
