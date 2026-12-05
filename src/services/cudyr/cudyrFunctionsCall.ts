import {
  invokeSantiagoCallable,
  invokeSantiagoPreferredCallable,
} from '@/services/firebase-runtime/santiagoCallableRouter';
import type { AuthoringSessionGuard } from '@/services/session/authoringSession';

/** Where each CUDYR Function runs, and its client timeout (undefined: the SDK's default). */
const ENDPOINTS = {
  archiveCudyrHistory: {
    santiagoName: 'archiveCudyrHistorySantiago',
    region: 'southamerica-east1',
    timeout: 20_000,
    retiredGen1: false,
  },
  readCudyrHistory: {
    santiagoName: 'readCudyrHistorySantiago',
    region: 'southamerica-east1',
    timeout: 20_000,
    retiredGen1: false,
  },
  setAdminCudyrResult: {
    santiagoName: 'setAdminCudyrResultSantiago',
    region: undefined,
    timeout: undefined,
    retiredGen1: true,
  },
} as const;
export type CudyrFunctionEndpoint = keyof typeof ENDPOINTS;

/**
 * The one door through which CUDYR work leaves for its Functions. `guard` is the one the operation
 * captured when it began (before its first wait), never one taken here: the door asks it right
 * before sending, so what A confirmed is never sent once this browser holds B, or after A's logout
 * began. A refused call sends nothing and throws the guard's error; the caller stops in silence.
 */
export const callCudyrFunction = async <Result, Request = unknown>(
  endpoint: CudyrFunctionEndpoint,
  request: Request,
  guard: AuthoringSessionGuard
): Promise<Result> => {
  const { santiagoName, region, timeout, retiredGen1 } = ENDPOINTS[endpoint];
  if (retiredGen1) {
    return invokeSantiagoCallable<Request, Result>(request, {
      name: santiagoName,
      timeoutMs: timeout,
      checkSession: () => guard.check(),
    });
  }
  return invokeSantiagoPreferredCallable<Request, Result>(request, {
    santiagoName,
    fallbackName: endpoint,
    fallbackRegion: region,
    timeoutMs: timeout,
    checkSession: () => guard.check(),
  });
};
