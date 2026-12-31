import { defaultAuthRuntime, type AuthRuntime } from '@/services/firebase-runtime/authRuntime';
import {
  defaultFunctionsRuntime,
  type FunctionsRuntime,
} from '@/services/firebase-runtime/functionsRuntime';

export const SANTIAGO_FUNCTIONS_REGION = 'southamerica-west1';

export interface SantiagoCallableOptions {
  /** Gen 2 callable exported in `southamerica-west1`. */
  name: string;
  timeoutMs?: number;
  /** Authoring session guard asserted before and after every async boundary. */
  checkSession?: () => void;
  /** Optional observer invoked with raw server data before post-response `checkSession` runs. */
  onResponse?: (data: unknown) => void;
  runtime?: Pick<FunctionsRuntime, 'getFunctions'> &
    Partial<Pick<FunctionsRuntime, 'getRegionalFunctions'>>;
  authRuntime?: Pick<AuthRuntime, 'getCurrentUser'>;
}

const getErrorCode = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code || '').toLowerCase()
    : '';

const isUnauthenticatedCallableError = (error: unknown): boolean => {
  const code = getErrorCode(error);
  return code === 'unauthenticated' || code === 'functions/unauthenticated';
};

const isAuthRefreshNetworkError = (error: unknown): boolean => {
  const code = getErrorCode(error);
  if (
    code === 'auth/network-request-failed' ||
    code === 'unavailable' ||
    code === 'deadline-exceeded'
  ) {
    return true;
  }
  return typeof navigator !== 'undefined' && navigator.onLine === false;
};

let functionsModulePromise: Promise<typeof import('firebase/functions')> | null = null;

const loadFirebaseFunctionsModule = (): Promise<typeof import('firebase/functions')> => {
  if (!functionsModulePromise) {
    functionsModulePromise = import('firebase/functions').catch(error => {
      functionsModulePromise = null;
      throw error;
    });
  }
  return functionsModulePromise;
};

export const invokeSantiagoCallable = async <Request, Result>(
  payload: Request,
  options: SantiagoCallableOptions
): Promise<Result> => {
  const {
    name,
    timeoutMs,
    checkSession,
    onResponse,
    runtime = defaultFunctionsRuntime,
    authRuntime = defaultAuthRuntime,
  } = options;
  const callableOptions = timeoutMs ? { timeout: timeoutMs } : undefined;

  checkSession?.();
  const functionsRuntime =
    typeof runtime.getRegionalFunctions === 'function'
      ? await runtime.getRegionalFunctions(SANTIAGO_FUNCTIONS_REGION)
      : await runtime.getFunctions();
  checkSession?.();
  const { httpsCallable } = await loadFirebaseFunctionsModule();
  checkSession?.();
  const callable = callableOptions
    ? httpsCallable<Request, Result>(functionsRuntime, name, callableOptions)
    : httpsCallable<Request, Result>(functionsRuntime, name);
  const call = () => (payload === undefined ? callable() : callable(payload));

  checkSession?.();
  try {
    const response = await call();
    onResponse?.(response.data);
    checkSession?.();
    return response.data;
  } catch (error) {
    if (!isUnauthenticatedCallableError(error)) throw error;
    const currentUser = authRuntime.getCurrentUser();
    if (!currentUser || typeof currentUser.getIdToken !== 'function') throw error;
    checkSession?.();
    try {
      await currentUser.getIdToken(true);
    } catch (refreshError) {
      if (isAuthRefreshNetworkError(refreshError)) {
        throw Object.assign(
          new Error(
            'No se pudo renovar la sesión por falta de conexión. Se reintentará al reconectar.'
          ),
          { code: 'unavailable', cause: refreshError }
        );
      }
      throw error;
    }
    checkSession?.();
    const retryResponse = await call();
    onResponse?.(retryResponse.data);
    checkSession?.();
    return retryResponse.data;
  }
};
