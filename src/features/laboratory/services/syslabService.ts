/**
 * @module syslabService
 * @description Client-side service for the Syslab laboratory API.
 *
 * For patients in the HHR census, uses the extension's authenticated Syslab
 * session and searches by RUT body. It does not require a Ficha Médico session.
 *
 * Hosted requests go through the Santiago Cloud Function to the Mac mini bridge.
 *
 * @example
 * ```ts
 * const result = await searchSyslabExams('12345678-9');
 * if (result.success) {
 *   console.log(result.data); // SyslabExamItem[]
 * }
 * ```
 */

import { resolveCurrentUserAuthHeaders } from '@/services/auth/authRequestHeaders';
import { resolveSantiagoHttpEndpoint } from '@/services/firebase-runtime/santiagoHttpEndpoint';
import { sessionEpochGuard } from '@/services/session/sessionStorageTransition';
import { createScopedLogger } from '@/services/utils/loggerScope';
import { createTimedAbortSignal } from '@/utils/fetchWithTimeout';
import {
  fetchSyslabDetailsThroughExtension,
  cleanRutForSyslab,
  isSyslabExtensionLink,
  requestSyslabExtensionStatus,
  searchSyslabThroughExtension,
} from './syslabExtensionBridge';
export { cleanRutForSyslab };
import type { SyslabSearchResponse, SyslabDetailsResponse } from '@/types/domain/labExamTypes';

import { readSyslabDetailsInBatches, type SyslabDetailsOptions } from './syslabDetailsBatch';

const syslabLogger = createScopedLogger('syslabService');

/** Default request timeout in milliseconds (30 seconds — Syslab scraping is slow). */
const DEFAULT_TIMEOUT_MS = 55_000;

/** Maximum number of retry attempts for transient network failures. */
const MAX_RETRIES = 1;

const isNetlifyDevRuntime = (): boolean =>
  typeof globalThis.location !== 'undefined' &&
  /^(localhost|127\.0\.0\.1)$/.test(globalThis.location.hostname) &&
  globalThis.location.port === '8888';

const shouldUseSantiagoProxy = (): boolean =>
  import.meta.env.PROD ||
  (!getSyslabBaseUrl() &&
    (isNetlifyDevRuntime() || Boolean(import.meta.env.VITE_FUNCTIONS_EMULATOR_HOST)));

/** Return the explicitly configured legacy Syslab Express proxy URL. */
export const getSyslabBaseUrl = (): string => {
  const configured = import.meta.env.VITE_SYSLAB_API_URL;
  return typeof configured === 'string' && configured !== 'undefined' && configured !== 'null'
    ? configured.trim()
    : '';
};

const buildSyslabProxyUrl = (action: string): string =>
  resolveSantiagoHttpEndpoint('syslabProxySantiago', `?${new URLSearchParams({ action })}`, {
    allowLocalEmulator: true,
  });

const isPlainViteLocalRuntime = (): boolean =>
  typeof globalThis.location !== 'undefined' &&
  /^(localhost|127\.0\.0\.1)$/.test(globalThis.location.hostname) &&
  !isNetlifyDevRuntime();

const isCrossOriginLocalhostUrl = (url: string): boolean => {
  if (typeof globalThis.location === 'undefined') {
    return false;
  }

  try {
    const target = new URL(url);
    return (
      /^(localhost|127\.0\.0\.1)$/.test(target.hostname) &&
      target.origin !== globalThis.location.origin
    );
  } catch {
    return false;
  }
};

const shouldSkipPlainViteLocalHealthCheck = (url: string): boolean =>
  isPlainViteLocalRuntime() &&
  isCrossOriginLocalhostUrl(url) &&
  import.meta.env.VITE_SYSLAB_ENABLE_DIRECT_LOCAL !== 'true';

const usesAutomaticSyslab = (): boolean => import.meta.env.VITE_SYSLAB_TRANSPORT === 'auto';

/** Remote-capable modes use the shared health check instead of requiring an extension login. */
export const usesRemoteSyslab = (): boolean =>
  import.meta.env.VITE_SYSLAB_TRANSPORT === 'remote' || usesAutomaticSyslab();

const preferredExtensionStatus = async () => {
  if (!usesAutomaticSyslab()) {
    return usesRemoteSyslab() ? null : requestSyslabExtensionStatus();
  }
  // An old extension or a cached Syslab tab is not evidence of local network access.
  const status = await requestSyslabExtensionStatus(4_500, true);
  return status.bridgeAvailable && status.connected && status.networkVerified ? status : null;
};

const directWebTransportConfigured = (): boolean =>
  shouldUseSantiagoProxy() || Boolean(getSyslabBaseUrl());

const DIRECT_WEB_UNAVAILABLE_MESSAGE =
  'El acceso web directo a Syslab no está configurado. Activa la extensión Eloísa, recarga HHR y vuelve a intentar.';

const classifyHtmlResponse = (body: string, response: Response): Error => {
  const text = body.toLowerCase();
  if (
    response.redirected ||
    /(?:login|iniciar\s+sesión|usuario|contrase(?:ñ|n)a)/i.test(text.slice(0, 12_000))
  ) {
    return new Error(
      'Syslab solicitó iniciar sesión. Conéctalo desde el módulo Laboratorio de la extensión Eloísa y vuelve a intentar.'
    );
  }
  return new Error(
    'Syslab respondió con una página web en vez de datos. Usa el acceso LAB mediante la extensión Eloísa.'
  );
};

const readSyslabJson = async <T>(response: Response): Promise<T> => {
  const contentType = response.headers?.get?.('content-type')?.toLowerCase() || '';
  if (contentType.includes('text/html') || contentType.includes('application/xhtml+xml')) {
    return Promise.reject(classifyHtmlResponse(await response.text(), response));
  }

  try {
    return (await response.json()) as T;
  } catch (error) {
    if (
      error instanceof SyntaxError &&
      /unexpected token\s*[<']|not valid json/i.test(error.message)
    ) {
      throw new Error(
        'Syslab respondió con un formato inesperado. Comprueba la extensión Eloísa y vuelve a intentar.'
      );
    }
    throw error;
  }
};

export interface SyslabConnectionStatus {
  available: boolean;
  message: string;
}

const assertSessionShown = (isSessionShown: () => boolean): void => {
  if (!isSessionShown()) throw new DOMException('Consulta cancelada.', 'AbortError');
};

/**
 * Fetch with timeout and single retry for transient network failures.
 */
const fetchWithRetry = async (
  url: string,
  options: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<Response> => {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    options.signal?.throwIfAborted();
    try {
      const timed = createTimedAbortSignal(timeoutMs, options.signal);
      let response: Response;
      try {
        response = await fetch(url, {
          ...options,
          signal: timed.signal,
        });
      } finally {
        timed.cleanup();
      }

      if (!response.ok) {
        const errorData = await readSyslabJson<{ error?: string }>(response).catch(error => {
          syslabLogger.warn('Failed to parse Syslab error response body');
          return {
            error:
              error instanceof Error && error.message.startsWith('Syslab ')
                ? error.message
                : 'Error de conexión',
          };
        });
        throw new Error(errorData.error || `Error ${response.status}`);
      }

      return response;
    } catch (error) {
      options.signal?.throwIfAborted();
      lastError = error instanceof Error ? error : new Error(String(error));

      // Don't retry on non-network errors (4xx, 5xx already parsed above)
      if (lastError.name !== 'AbortError' && !lastError.message.includes('Failed to fetch')) {
        throw lastError;
      }

      if (attempt < MAX_RETRIES) {
        syslabLogger.warn(`Retry ${attempt + 1}/${MAX_RETRIES} for Syslab`);
        await new Promise(r => setTimeout(r, 1000));
      }
    }
  }

  throw lastError || new Error('Request failed');
};

export const checkSyslabConnection = async (): Promise<SyslabConnectionStatus> => {
  const isSessionShown = sessionEpochGuard();
  const extensionStatus = await preferredExtensionStatus();
  if (!isSessionShown()) return { available: false, message: 'Consulta cancelada.' };
  if (extensionStatus?.bridgeAvailable) {
    return {
      available: extensionStatus.connected,
      message: extensionStatus.connected
        ? 'Conectado mediante la extensión Eloísa'
        : extensionStatus.loginRequired
          ? 'Conecta Syslab desde el módulo Laboratorio de la extensión Eloísa.'
          : extensionStatus.message,
    };
  }

  if (!directWebTransportConfigured()) {
    return { available: false, message: DIRECT_WEB_UNAVAILABLE_MESSAGE };
  }

  const authHeaders = await resolveCurrentUserAuthHeaders();
  if (!isSessionShown()) return { available: false, message: 'Consulta cancelada.' };
  const useProxy = shouldUseSantiagoProxy();
  const url = useProxy ? buildSyslabProxyUrl('health') : `${getSyslabBaseUrl()}/health`;

  if (!useProxy && shouldSkipPlainViteLocalHealthCheck(url)) {
    return {
      available: false,
      message:
        'Syslab local requiere netlify dev o VITE_SYSLAB_ENABLE_DIRECT_LOCAL=true para health checks cross-origin.',
    };
  }

  try {
    const response = await fetchWithRetry(
      url,
      { headers: authHeaders },
      usesRemoteSyslab() ? 55_000 : 5_000
    );
    const data = await readSyslabJson<{ connected?: boolean; success?: boolean; error?: string }>(
      response
    ).catch(error => ({
      connected: false,
      error: error instanceof Error ? error.message : 'Syslab no disponible',
    }));
    if (!isSessionShown()) return { available: false, message: 'Consulta cancelada.' };
    const connected = Boolean(data.connected ?? data.success ?? response.ok);

    return {
      available: connected,
      message: connected ? 'Conectado' : data.error || 'Syslab no disponible',
    };
  } catch (error) {
    syslabLogger.warn('Syslab health check failed');
    return {
      available: false,
      message: error instanceof Error ? error.message : 'Syslab no disponible',
    };
  }
};

/**
 * Search for patient lab exams in Syslab by RUT.
 *
 * Uses the extension whenever HHR provides a valid patient RUT.
 * The legacy Netlify/Express proxy is used only when explicitly configured.
 */
export const searchSyslabExams = async (rut: string): Promise<SyslabSearchResponse> => {
  const isSessionShown = sessionEpochGuard();
  const cleanRut = cleanRutForSyslab(rut);
  if (!/^\d{5,9}$/.test(cleanRut)) throw new Error('El RUT seleccionado no es válido para Syslab.');
  const networkProbe = usesAutomaticSyslab() ? await preferredExtensionStatus() : null;
  assertSessionShown(isSessionShown);
  const extensionResult = networkProbe
    ? await searchSyslabThroughExtension(rut, networkProbe)
    : usesRemoteSyslab()
      ? null
      : await searchSyslabThroughExtension(rut);
  assertSessionShown(isSessionShown);
  if (extensionResult?.bridgeAvailable) {
    if (extensionResult.error) throw new Error(extensionResult.error);
    if (extensionResult.data) return extensionResult.data;
    throw new Error('La extensión Eloísa respondió sin resultados reconocibles.');
  }
  if (networkProbe) {
    throw new Error(
      'La conexión local de Syslab dejó de responder. Actualiza el visor para comprobarla de nuevo.'
    );
  }

  if (!directWebTransportConfigured()) {
    throw new Error(DIRECT_WEB_UNAVAILABLE_MESSAGE);
  }

  const authHeaders = await resolveCurrentUserAuthHeaders();
  assertSessionShown(isSessionShown);

  const useProxy = shouldUseSantiagoProxy();
  const url = useProxy
    ? buildSyslabProxyUrl('search')
    : `${getSyslabBaseUrl()}/api/exams?rut=${encodeURIComponent(cleanRut)}`;
  const request = useProxy
    ? {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ rut: cleanRut }),
      }
    : { headers: authHeaders };
  const response = await fetchWithRetry(url, request);
  const result = await readSyslabJson<SyslabSearchResponse>(response);
  assertSessionShown(isSessionShown);
  return result;
};

/**
 * Fetch structured lab results by parsing exam PDFs server-side.
 *
 * Extension search results remain bound to their opaque, expiring batch.
 * Web links use the Santiago proxy or the explicitly configured local bridge.
 */
export const fetchSyslabExamDetails = async (
  links: string[],
  options: SyslabDetailsOptions = {}
): Promise<SyslabDetailsResponse> => {
  const isSessionShown = sessionEpochGuard();
  const guardedOptions: SyslabDetailsOptions = {
    ...options,
    isCurrent: () => isSessionShown() && (options.isCurrent?.() ?? true),
  };
  if (links.length > 0 && links.every(link => link.startsWith('hhr-syslab-remote://report/'))) {
    const { readRemoteSyslabDetailsJob } = await import('./syslabJobs');
    const result = await readRemoteSyslabDetailsJob(links, guardedOptions);
    assertSessionShown(isSessionShown);
    return result;
  }
  const extensionLink = links.find(isSyslabExtensionLink);
  if (extensionLink) {
    const batch = extensionLink.split('/exam/')[0];
    if (!links.every(link => isSyslabExtensionLink(link) && link.startsWith(batch + '/exam/'))) {
      throw new Error(
        'La selección mezcla búsquedas de laboratorio incompatibles. Actualiza el visor.'
      );
    }
    const result = await readSyslabDetailsInBatches(
      links,
      fetchSyslabDetailsThroughExtension,
      guardedOptions
    );
    assertSessionShown(isSessionShown);
    return result;
  }

  if (!directWebTransportConfigured()) throw new Error(DIRECT_WEB_UNAVAILABLE_MESSAGE);

  const authHeaders = await resolveCurrentUserAuthHeaders();
  assertSessionShown(isSessionShown);
  const url = shouldUseSantiagoProxy()
    ? buildSyslabProxyUrl('details')
    : `${getSyslabBaseUrl()}/api/exams/details`;

  const fetchDetailsBatch = async (batchLinks: string[]): Promise<SyslabDetailsResponse> => {
    assertSessionShown(isSessionShown);
    const response = await fetchWithRetry(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ links: batchLinks }),
        signal: options.signal,
      },
      60_000 // 60s timeout for PDF parsing
    );
    const result = await readSyslabJson<SyslabDetailsResponse>(response);
    assertSessionShown(isSessionShown);
    return result;
  };

  return readSyslabDetailsInBatches(links, fetchDetailsBatch, guardedOptions);
};

export const fetchSyslabPdfArrayBuffer = async (
  examLink: string,
  signal?: AbortSignal
): Promise<ArrayBuffer> => {
  const isSessionShown = sessionEpochGuard();
  signal?.throwIfAborted();
  if (isSyslabExtensionLink(examLink)) {
    throw new Error('Este informe se abre de forma segura mediante la extensión Eloísa.');
  }

  if (!directWebTransportConfigured()) throw new Error(DIRECT_WEB_UNAVAILABLE_MESSAGE);

  const authHeaders = await resolveCurrentUserAuthHeaders();
  signal?.throwIfAborted();
  assertSessionShown(isSessionShown);
  const useProxy = shouldUseSantiagoProxy();
  const url = useProxy
    ? buildSyslabProxyUrl('pdf')
    : `${getSyslabBaseUrl()}/api/exams/pdf?link=${encodeURIComponent(examLink)}`;
  const request = useProxy
    ? {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ link: examLink }),
      }
    : { headers: authHeaders };
  const response = await fetchWithRetry(url, { ...request, signal }, 60_000);
  const buffer = await response.arrayBuffer();
  signal?.throwIfAborted();
  assertSessionShown(isSessionShown);
  return buffer;
};

export const fetchSyslabPdfBlobUrl = async (
  examLink: string,
  signal?: AbortSignal
): Promise<string> => {
  const bytes = await fetchSyslabPdfArrayBuffer(examLink, signal);
  signal?.throwIfAborted();
  return URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
};
