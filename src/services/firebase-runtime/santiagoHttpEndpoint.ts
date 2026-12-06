import { defaultFirebaseConfigRuntimeAdapter } from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';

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
  pathSuffix: string = ''
): string => {
  const projectId = resolveProjectId();
  return `https://southamerica-west1-${projectId}.cloudfunctions.net/${functionName}${pathSuffix}`;
};
