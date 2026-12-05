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
