import {
  defaultFunctionsRuntime,
  type FunctionsRuntime,
} from '@/services/firebase-runtime/functionsRuntime';

export const SANTIAGO_FUNCTIONS_REGION = 'southamerica-west1';

const SANTIAGO_FALLBACK_COOLDOWN_MS = 5 * 60 * 1000;

const RECOVERABLE_ENDPOINT_CODES = new Set(['unavailable', 'internal']);

const santiagoFallbackUntilByEndpoint = new Map<string, number>();

export const resetSantiagoCallableCooldownsForTest = (): void => {
  santiagoFallbackUntilByEndpoint.clear();
};

export const shouldPreferSantiagoForRegionEnv = (
  requested: string | undefined,
  runtimeProjectId?: string
): boolean => {
  const normalized = requested?.trim();
  if (normalized) {
    return normalized === SANTIAGO_FUNCTIONS_REGION;
  }
  const activeProjectId = runtimeProjectId?.trim() || import.meta.env.VITE_FIREBASE_PROJECT_ID;
  return activeProjectId === 'hhr-pruebas';
};

export const shouldPreferSantiagoFunctions = (runtimeProjectId?: string): boolean =>
  shouldPreferSantiagoForRegionEnv(
    import.meta.env.VITE_CLINICAL_FUNCTIONS_REGION,
    runtimeProjectId
  );

const normalizeCallableErrorCode = (error: unknown): string =>
  String((error as { code?: unknown } | null)?.code ?? '')
    .trim()
    .toLowerCase()
    .replace(/^functions\//, '');

const hasStructuredHandlerDetails = (error: unknown): boolean => {
  const details = (error as { details?: unknown } | null)?.details;
  return Boolean(details && typeof details === 'object');
};

/**
 * Only treat transport/availability faults as candidates for falling back from a
 * Gen 2 Santiago callable to its legacy Gen 1 twin. Authoritative denials,
 * validation/CAS rejections, timeouts (`deadline-exceeded`, where the server
 * may have committed) and structured handler errors never trigger a second call.
 */
export const isRecoverableSantiagoEndpointError = (error: unknown): boolean => {
  if (globalThis.navigator?.onLine === false) return false;
  const code = normalizeCallableErrorCode(error);
  if (code) {
    if (!RECOVERABLE_ENDPOINT_CODES.has(code)) return false;
    // A structured details payload proves our server handler ran and rejected explicitly.
    if (code === 'internal' && hasStructuredHandlerDetails(error)) return false;
    return true;
  }
  return error instanceof TypeError;
};

export interface SantiagoCallableOptions {
  /** Gen 2 callable exported in `southamerica-west1` (Gen 1 twin retired). */
  name: string;
  timeoutMs?: number;
  /** Authoring session guard asserted before and after every async boundary. */
  checkSession?: () => void;
  runtime?: Pick<FunctionsRuntime, 'getFunctions'> &
    Partial<Pick<FunctionsRuntime, 'getRegionalFunctions'>>;
}

export const invokeSantiagoCallable = async <Request, Result>(
  payload: Request,
  options: SantiagoCallableOptions
): Promise<Result> => {
  const { name, timeoutMs, checkSession, runtime = defaultFunctionsRuntime } = options;
  const callableOptions = timeoutMs ? { timeout: timeoutMs } : undefined;

  checkSession?.();
  const functionsRuntime =
    typeof runtime.getRegionalFunctions === 'function'
      ? await runtime.getRegionalFunctions(SANTIAGO_FUNCTIONS_REGION)
      : await runtime.getFunctions();
  checkSession?.();
  const { httpsCallable } = await import('firebase/functions');
  checkSession?.();
  const callable = callableOptions
    ? httpsCallable<Request, Result>(functionsRuntime, name, callableOptions)
    : httpsCallable<Request, Result>(functionsRuntime, name);
  checkSession?.();
  const response = payload === undefined ? await callable() : await callable(payload);
  checkSession?.();
  return response.data;
};

export interface SantiagoPreferredCallableOptions {
  /** Gen 2 callable exported in `southamerica-west1`. */
  santiagoName: string;
  /** Legacy Gen 1 callable kept alive during rolling Strangler cutover. */
  fallbackName: string;
  /** Legacy Gen 1 region (`undefined` uses the default `us-central1` instance). */
  fallbackRegion?: string;
  timeoutMs?: number;
  /** Authoring session guard asserted before and after every async boundary. */
  checkSession?: () => void;
  runtime?: Pick<FunctionsRuntime, 'getFunctions'> &
    Partial<Pick<FunctionsRuntime, 'getRegionalFunctions' | 'getProjectId'>>;
  /** Disable fallback for best-effort calls (such as warmups) that should not fire twice. */
  allowFallback?: boolean;
  /** Explicit regional preference override (defaults to `shouldPreferSantiagoFunctions`). */
  preferSantiago?: boolean;
  /** Custom fallback eligibility classifier (defaults to `isRecoverableSantiagoEndpointError`). */
  isRecoverableError?: (error: unknown) => boolean;
  /** Optional isolated cooldown map (defaults to the shared module-level map). */
  cooldownStore?: Map<string, number>;
}

export const invokeSantiagoPreferredCallable = async <Request, Result>(
  payload: Request,
  options: SantiagoPreferredCallableOptions
): Promise<Result> => {
  const {
    santiagoName,
    fallbackName,
    fallbackRegion,
    timeoutMs,
    checkSession,
    runtime = defaultFunctionsRuntime,
    allowFallback = true,
    preferSantiago,
    isRecoverableError = isRecoverableSantiagoEndpointError,
    cooldownStore = santiagoFallbackUntilByEndpoint,
  } = options;
  const callableOptions = timeoutMs ? { timeout: timeoutMs } : undefined;
  const invokeCallable = (callable: (data?: Request) => Promise<{ data: Result }>) =>
    payload === undefined ? callable() : callable(payload);

  checkSession?.();

  const cooldownUntil = cooldownStore.get(santiagoName) ?? 0;
  const prefersRegional = preferSantiago ?? shouldPreferSantiagoFunctions(runtime.getProjectId?.());
  const shouldTrySantiago =
    prefersRegional &&
    typeof runtime.getRegionalFunctions === 'function' &&
    Date.now() >= cooldownUntil;

  if (shouldTrySantiago) {
    const santiagoRuntime = await runtime.getRegionalFunctions!(SANTIAGO_FUNCTIONS_REGION);
    checkSession?.();
    const { httpsCallable } = await import('firebase/functions');
    checkSession?.();
    const santiagoCallable = callableOptions
      ? httpsCallable<Request, Result>(santiagoRuntime, santiagoName, callableOptions)
      : httpsCallable<Request, Result>(santiagoRuntime, santiagoName);
    checkSession?.();
    try {
      const response = await invokeCallable(santiagoCallable);
      checkSession?.();
      return response.data;
    } catch (error) {
      checkSession?.();
      if (!allowFallback || !isRecoverableError(error)) {
        throw error;
      }
      cooldownStore.set(santiagoName, Date.now() + SANTIAGO_FALLBACK_COOLDOWN_MS);
    }
  }

  const fallbackRuntime = fallbackRegion
    ? await runtime.getRegionalFunctions!(fallbackRegion)
    : await runtime.getFunctions();
  checkSession?.();
  const { httpsCallable } = await import('firebase/functions');
  checkSession?.();
  const fallbackCallable = callableOptions
    ? httpsCallable<Request, Result>(fallbackRuntime, fallbackName, callableOptions)
    : httpsCallable<Request, Result>(fallbackRuntime, fallbackName);
  checkSession?.();
  try {
    const response = await invokeCallable(fallbackCallable);
    checkSession?.();
    return response.data;
  } catch (error) {
    checkSession?.();
    throw error;
  }
};
