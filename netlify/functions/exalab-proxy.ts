import { readResponseWithinLimit } from './lib/bounded-response';
import {
  buildCorsPreflightResponse,
  getHeader,
  getRequestOrigin,
  type NetlifyEventLike,
} from './lib/http';

const TARGET_URL =
  'https://southamerica-west1-hhr-pruebas.cloudfunctions.net/exalabProxySantiago?action=connect';
const EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;
const MAX_BODY_BYTES = 65_536;

const baseHeaders = (origin?: string): Record<string, string> => ({
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  ...(origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}),
});

/**
 * Zero-secret compatibility relay for installed Eloísa Chrome extensions still calling
 * `/.netlify/functions/exalab-proxy?action=connect` (Netlify forbids `[[redirects]]`
 * starting with `/.netlify`). All authenticated Exalab actions run directly on
 * `exalabProxySantiago` in `southamerica-west1`.
 */
export const createExalabConnectRelayHandler =
  (fetchImpl: typeof fetch = fetch) =>
  async (event: NetlifyEventLike) => {
    const params = new URLSearchParams(event.rawQuery || '');
    const origin = getRequestOrigin(event);
    const validExtensionOrigin = origin && EXTENSION_ORIGIN.test(origin) ? origin : undefined;

    if (params.get('action') !== 'connect') {
      return {
        statusCode: 410,
        headers: baseHeaders(),
        body: JSON.stringify({
          success: false,
          error: 'Usa exalabProxySantiago para consultar laboratorio.',
        }),
      };
    }

    if (!validExtensionOrigin) {
      return {
        statusCode: 403,
        headers: baseHeaders(),
        body: JSON.stringify({ success: false, error: 'Origen no autorizado.' }),
      };
    }

    if (event.httpMethod === 'OPTIONS') {
      return buildCorsPreflightResponse(undefined, {
        allowedMethods: 'POST, OPTIONS',
        allowedHeaders: 'Content-Type',
        extraHeaders: {
          'Access-Control-Allow-Origin': validExtensionOrigin,
          Vary: 'Origin',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        },
      });
    }

    if (
      event.httpMethod !== 'POST' ||
      event.isBase64Encoded ||
      (event.body?.length || 0) > MAX_BODY_BYTES
    ) {
      return {
        statusCode: 400,
        headers: baseHeaders(validExtensionOrigin),
        body: JSON.stringify({ success: false, error: 'Solicitud no válida.' }),
      };
    }

    try {
      const upstream = await fetchImpl(TARGET_URL, {
        method: 'POST',
        headers: {
          Origin: validExtensionOrigin,
          'Content-Type': getHeader(event.headers, 'content-type') || 'application/json',
        },
        body: event.body ?? '',
        redirect: 'error',
        signal: AbortSignal.timeout(55_000),
      });
      const buffer = await readResponseWithinLimit(upstream, MAX_BODY_BYTES);
      if (!buffer) {
        return {
          statusCode: 502,
          headers: baseHeaders(validExtensionOrigin),
          body: JSON.stringify({ success: false, error: 'Respuesta del puente demasiado grande.' }),
        };
      }
      return {
        statusCode: upstream.status,
        headers: baseHeaders(validExtensionOrigin),
        body: buffer.toString('utf8'),
      };
    } catch {
      return {
        statusCode: 502,
        headers: baseHeaders(validExtensionOrigin),
        body: JSON.stringify({ success: false, error: 'El puente Exalab no respondió.' }),
      };
    }
  };

export const handler = createExalabConnectRelayHandler();
