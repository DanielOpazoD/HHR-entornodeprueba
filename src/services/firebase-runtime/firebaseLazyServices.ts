import type { FirebaseApp } from 'firebase/app';
import type { FirebaseStorage } from 'firebase/storage';
import type { Functions } from 'firebase/functions';
import { loadFunctionsModule } from './functionsModuleLoader';
import { firebaseGateway } from './firebaseGateway';
import { parseEmulatorHost } from '@/services/firebase-runtime/firebaseEnvironmentPolicy';
import { firebaseLazyServicesLogger } from '@/services/firebase-runtime/firebaseRuntimeLoggers';

interface FirebaseLazyServicesState {
  storage?: FirebaseStorage;
  functions?: Functions;
  functionsEmulatorConnected: boolean;
  regionalFunctions: Map<string, Functions>;
  regionalFunctionsEmulatorConnected: Set<string>;
}

export const createFirebaseLazyServicesState = (): FirebaseLazyServicesState => ({
  storage: undefined,
  functions: undefined,
  functionsEmulatorConnected: false,
  regionalFunctions: new Map(),
  regionalFunctionsEmulatorConnected: new Set(),
});

export const resolveStorageInstance = async (
  app: FirebaseApp,
  state: FirebaseLazyServicesState
): Promise<FirebaseStorage> => {
  if (state.storage) return state.storage;

  const { getStorage } = await import('firebase/storage');
  const gateway = firebaseGateway(app.options?.projectId, 'storage');
  const storage = getStorage(app);
  if (gateway) {
    // The SDK exposes a host setter for its transport but omits it from FirebaseStorage.
    const transport = storage as FirebaseStorage & { host: string };
    transport.host = gateway.slice('https://'.length);
    if (transport.host !== gateway.slice('https://'.length))
      throw new Error('Storage sin pasarela');
  }
  state.storage = storage;
  return storage;
};

export const resolveFunctionsInstance = async (
  app: FirebaseApp,
  state: FirebaseLazyServicesState
): Promise<Functions> => {
  const sdk = await loadFunctionsModule();
  if (!state.functions) {
    const { getFunctions } = sdk;
    const gateway = firebaseGateway(app.options?.projectId, 'functions');
    state.functions = gateway ? getFunctions(app, gateway) : getFunctions(app);
  }

  if (import.meta.env.DEV && !state.functionsEmulatorConnected) {
    const functionsEmulatorHost = import.meta.env.VITE_FUNCTIONS_EMULATOR_HOST;
    if (functionsEmulatorHost) {
      const emulatorHost = parseEmulatorHost(functionsEmulatorHost);
      if (!emulatorHost) {
        firebaseLazyServicesLogger.warn(
          '[FirebaseConfig] Invalid functions emulator host:',
          functionsEmulatorHost
        );
        return state.functions;
      }
      const { connectFunctionsEmulator } = sdk;
      connectFunctionsEmulator(state.functions, emulatorHost.host, emulatorHost.port);
      state.functionsEmulatorConnected = true;
    }
  }

  return state.functions;
};

/**
 * Instancia de Functions fijada a una región distinta de la default. Las
 * callables de autoridad del censo viven junto a Firestore
 * (southamerica-west1) para no pagar un cruce de continente por operación.
 */
export const resolveRegionalFunctionsInstance = async (
  app: FirebaseApp,
  state: FirebaseLazyServicesState,
  region: string
): Promise<Functions> => {
  const sdk = await loadFunctionsModule();
  let instance = state.regionalFunctions.get(region);
  if (!instance) {
    const { getFunctions } = sdk;
    instance = getFunctions(app, firebaseGateway(app.options?.projectId, 'functions') ?? region);
    state.regionalFunctions.set(region, instance);
  }

  if (import.meta.env.DEV && !state.regionalFunctionsEmulatorConnected.has(region)) {
    const functionsEmulatorHost = import.meta.env.VITE_FUNCTIONS_EMULATOR_HOST;
    if (functionsEmulatorHost) {
      const emulatorHost = parseEmulatorHost(functionsEmulatorHost);
      if (!emulatorHost) {
        firebaseLazyServicesLogger.warn(
          '[FirebaseConfig] Invalid functions emulator host:',
          functionsEmulatorHost
        );
        return instance;
      }
      const { connectFunctionsEmulator } = sdk;
      connectFunctionsEmulator(instance, emulatorHost.host, emulatorHost.port);
      state.regionalFunctionsEmulatorConnected.add(region);
    }
  }

  return instance;
};
