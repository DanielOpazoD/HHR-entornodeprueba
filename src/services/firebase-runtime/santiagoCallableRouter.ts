import type { Functions } from 'firebase/functions';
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
  /** Optional header validator run synchronously right before the HTTP dispatch leaves. */
  validateDispatchHeaders?: (headers: Record<string, string>) => void;
  /** Optional observer invoked with raw server data before post-response `checkSession` runs. */
  onResponse?: (data: unknown) => void;
  runtime?: Pick<FunctionsRuntime, 'getFunctions'> &
    Partial<Pick<FunctionsRuntime, 'getRegionalFunctions'>>;
  authRuntime?: Pick<AuthRuntime, 'getCurrentUser'>;
}

const normalizeHeadersRecord = (headers: HeadersInit | undefined): Record<string, string> => {
  const normalized: Record<string, string> = {};
  if (!headers) return normalized;
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    headers.forEach((value, key) => {
      normalized[key.toLowerCase()] = value;
    });
    return normalized;
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) {
      normalized[String(key).toLowerCase()] = String(value);
    }
    return normalized;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined) normalized[key.toLowerCase()] = String(value);
  }
  return normalized;
};

type InternalFunctionsLike = Functions & {
  fetchImpl?: typeof fetch;
  contextProvider?: {
    getContext: (limitedUseAppCheckTokens?: boolean) => Promise<unknown>;
  };
};

/**
 * Wraps the SDK Functions instance per call so session & credential checks run right after
 * Firebase's internal async `makeAuthHeaders()` and synchronously before `fetchImpl` sends bytes.
 */
const wrapDispatchGuardedFunctions = (
  functionsRuntime: Functions,
  options: {
    checkSession?: () => void;
    validateDispatchHeaders?: (headers: Record<string, string>) => void;
    authRuntime: Pick<AuthRuntime, 'getCurrentUser'>;
    onGuardError: (error: unknown) => void;
  }
): Functions => {
  const { checkSession, validateDispatchHeaders, authRuntime, onGuardError } = options;
  if (!checkSession && !validateDispatchHeaders) return functionsRuntime;
  const raw = functionsRuntime as InternalFunctionsLike;
  const hasFetchImpl = typeof raw.fetchImpl === 'function';
  const hasContextProvider = typeof raw.contextProvider?.getContext === 'function';
  if (!hasFetchImpl && !hasContextProvider) return functionsRuntime;

  const overrides: Partial<InternalFunctionsLike> = {};

  if (hasContextProvider && raw.contextProvider) {
    const originalProvider = raw.contextProvider;
    const originalGetContext = originalProvider.getContext.bind(originalProvider);
    overrides.contextProvider = Object.assign(
      Object.create(Object.getPrototypeOf(originalProvider)),
      originalProvider,
      {
        getContext: async (limitedUseAppCheckTokens?: boolean) => {
          try {
            checkSession?.();
            const userBefore = authRuntime.getCurrentUser();
            const ctx = await originalGetContext(limitedUseAppCheckTokens);
            checkSession?.();
            if (userBefore && authRuntime.getCurrentUser() !== userBefore) {
              throw new Error('La sesión cambió antes de enviar la solicitud.');
            }
            return ctx;
          } catch (caught) {
            onGuardError(caught);
            throw caught;
          }
        },
      }
    );
  }

  if (hasFetchImpl && raw.fetchImpl) {
    const originalFetch = raw.fetchImpl;
    overrides.fetchImpl = (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        checkSession?.();
        if (validateDispatchHeaders) {
          validateDispatchHeaders(normalizeHeadersRecord(init?.headers));
        }
      } catch (caught) {
        onGuardError(caught);
        throw caught;
      }
      return originalFetch(input, init);
    };
  }

  return Object.assign(Object.create(Object.getPrototypeOf(raw)), raw, overrides);
};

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
    validateDispatchHeaders,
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
  let dispatchGuardError: unknown = null;
  const guardedRuntime = wrapDispatchGuardedFunctions(functionsRuntime, {
    checkSession,
    validateDispatchHeaders,
    authRuntime,
    onGuardError: err => {
      if (!dispatchGuardError) dispatchGuardError = err;
    },
  });
  const callable = callableOptions
    ? httpsCallable<Request, Result>(guardedRuntime, name, callableOptions)
    : httpsCallable<Request, Result>(guardedRuntime, name);
  const call = () => (payload === undefined ? callable() : callable(payload));

  checkSession?.();
  try {
    const response = await call();
    if (dispatchGuardError) throw dispatchGuardError;
    onResponse?.(response.data);
    checkSession?.();
    return response.data;
  } catch (error) {
    if (dispatchGuardError) throw dispatchGuardError;
    if (!isUnauthenticatedCallableError(error)) throw error;
    checkSession?.();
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
    try {
      const retryResponse = await call();
      if (dispatchGuardError) throw dispatchGuardError;
      onResponse?.(retryResponse.data);
      checkSession?.();
      return retryResponse.data;
    } catch (retryError) {
      if (dispatchGuardError) throw dispatchGuardError;
      throw retryError;
    }
  }
};
