import { defaultFirebaseConfigRuntimeAdapter } from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';
import { parseEmulatorHost } from '@/services/firebase-runtime/firebaseEnvironmentPolicy';
import { firebaseGateway } from './firebaseGateway';

const FIREBASE_PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const DEFAULT_FIREBASE_PROJECT_ID = 'hhr-pruebas';

const resolveProjectId = (): string => {
  const runtimeProjectId =
    defaultFirebaseConfigRuntimeAdapter.getOptionalApp()?.options.projectId?.trim() ?? '';
  if (FIREBASE_PROJECT_ID.test(runtimeProjectId)) {
    return runtimeProjectId;
  }

  const envProjectId = String(import.meta.env.VITE_FIREBASE_PROJECT_ID || '').trim();
  if (FIREBASE_PROJECT_ID.test(envProjectId)) {
    return envProjectId;
  }

  return DEFAULT_FIREBASE_PROJECT_ID;
};

export const resolveSantiagoHttpEndpoint = (
  functionName: string,
  pathSuffix: string = '',
  { allowLocalEmulator = false } = {}
): string => {
  const projectId = resolveProjectId();
  if (import.meta.env.DEV && allowLocalEmulator) {
    const emulator = parseEmulatorHost(import.meta.env.VITE_FUNCTIONS_EMULATOR_HOST || '');
    if (
      emulator &&
      /^(localhost|127\.0\.0\.1)$/.test(emulator.host) &&
      Number.isInteger(emulator.port) &&
      emulator.port > 0 &&
      emulator.port <= 65_535
    ) {
      return `http://${emulator.host}:${emulator.port}/${projectId}/southamerica-west1/${functionName}${pathSuffix}`;
    }
  }
  const endpoint =
    firebaseGateway(projectId, 'functions') ??
    `https://southamerica-west1-${projectId}.cloudfunctions.net`;
  return `${endpoint}/${functionName}${pathSuffix}`;
};
