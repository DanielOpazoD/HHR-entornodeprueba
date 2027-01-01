import { invokeSantiagoCallable } from '@/services/firebase-runtime/santiagoCallableRouter';
import type { AuthoringSessionGuard } from '@/services/session/authoringSession';

/** Gen 2 southamerica-west1 endpoints and client timeouts (undefined: the SDK's default). */
const ENDPOINTS = {
  archiveCudyrHistory: {
    santiagoName: 'archiveCudyrHistorySantiago',
    timeout: 20_000,
  },
  readCudyrHistory: {
    santiagoName: 'readCudyrHistorySantiago',
    timeout: 90_000,
  },
  setAdminCudyrResult: {
    santiagoName: 'setAdminCudyrResultSantiago',
    timeout: undefined,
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
  guard: AuthoringSessionGuard,
  options?: {
    onResponse?: (data: Result) => void;
    validateDispatchHeaders?: (headers: Record<string, string>) => void;
  }
): Promise<Result> => {
  const { santiagoName, timeout } = ENDPOINTS[endpoint];
  return invokeSantiagoCallable<Request, Result>(request, {
    name: santiagoName,
    timeoutMs: timeout,
    checkSession: () => guard.check(),
    ...(options?.validateDispatchHeaders
      ? { validateDispatchHeaders: options.validateDispatchHeaders }
      : {}),
    ...(options?.onResponse ? { onResponse: data => options.onResponse?.(data as Result) } : {}),
  });
};

export const readAllCudyrPages = async <Item, Page extends { nextCursor: string | null }>(
  fetchPage: (cursor: string | null) => Promise<Page>,
  extractItems: (page: Page) => readonly Item[],
  incompleteErrorMessage: string,
  maxPages = 1000
): Promise<Item[]> => {
  const items: Item[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page = await fetchPage(cursor);
    items.push(...extractItems(page));
    cursor = page.nextCursor;
    if (cursor && (seen.has(cursor) || seen.size >= maxPages)) {
      throw new Error(incompleteErrorMessage);
    }
    if (cursor) seen.add(cursor);
  } while (cursor);
  return items;
};
