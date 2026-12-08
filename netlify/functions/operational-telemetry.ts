/** Same-origin beacon receiver. No clinical reads or anonymous datastore access. */
import {
  parseOperationalTelemetryBody,
  shouldAlertOperationalTelemetry,
} from '../../src/shared/observability/operationalTelemetryIngestPolicy';
import {
  buildCorsPreflightResponse,
  buildJsonResponse,
  buildTooManyRequestsResponse,
  getClientIp,
  getHeader,
  getRequestOrigin,
  isOriginAllowed,
  isRateLimited,
  type NetlifyEventLike,
} from './lib/http';
import type { AlertQueue } from './lib/telemetry-alerts/queueTypes';
import { createRuntimeAlertQueue, logAlertDelivery } from './lib/telemetry-alerts/runtime';
import type { TelemetryRuntimeContext } from './lib/telemetry-alerts/store';
import { createAlertTokenVerifier } from './lib/telemetry-alerts/tokenVerifier';
import {
  countWithinBudget,
  createRuntimeTelemetryCounter,
  type TelemetryCountEntry,
  type TelemetryCountResult,
} from './lib/telemetry-counts';

const RATE_LIMIT = { maxPerWindow: 60, windowMs: 60_000 };
export interface OperationalTelemetryHandlerDeps {
  queue: () => AlertQueue;
  now: () => number;
  log: (line: string) => void;
  /** Daily counts by operation, status and alert outcome. A failure never changes the answer. */
  count?: (entry: TelemetryCountEntry) => Promise<TelemetryCountResult>;
  /**
   * Verifies a Bearer ID token before escalating an event to email alerts.
   * Unauthenticated beacons are still accepted for structured logging, never queued for mail.
   */
  verifyAlertAuth?: (authorizationHeader: string | undefined) => Promise<boolean>;
}
export const createOperationalTelemetryHandler =
  (deps: OperationalTelemetryHandlerDeps) => async (event: NetlifyEventLike) => {
    const requestOrigin = getRequestOrigin(event);
    const response = (status: number, payload: unknown) =>
      buildJsonResponse(status, payload, {
        requestOrigin,
        headers: { 'Cache-Control': 'no-store' },
      });
    if (!requestOrigin || !isOriginAllowed(requestOrigin))
      return response(403, { error: 'Origin not allowed' });
    if (event.httpMethod === 'OPTIONS')
      return buildCorsPreflightResponse(requestOrigin, {
        allowedHeaders: 'Content-Type, Authorization',
        allowedMethods: 'POST,OPTIONS',
      });
    if (event.httpMethod !== 'POST') return response(405, { error: 'Method not allowed' });
    if (isRateLimited(getClientIp(event), RATE_LIMIT))
      return buildTooManyRequestsResponse(requestOrigin);
    const parsed = parseOperationalTelemetryBody(event.body);
    if (!parsed.ok)
      return response(parsed.reason === 'too_large' ? 413 : 400, { error: parsed.reason });
    const receivedAt = deps.now();
    const count = async (alert: string): Promise<TelemetryCountResult | undefined> => {
      if (!deps.count) return undefined;
      const { operation, status } = parsed.event;
      return countWithinBudget(deps.count, { operation, status, alert, receivedAt });
    };
    let delivery: { alert: string; id?: string } = { alert: 'not_alertable' };
    try {
      if (shouldAlertOperationalTelemetry(parsed.event)) {
        const authorization = getHeader(event.headers, 'authorization');
        const authenticatedForAlert = deps.verifyAlertAuth
          ? await deps.verifyAlertAuth(authorization).catch(() => false)
          : false;
        if (!authenticatedForAlert) {
          delivery = { alert: 'unauthenticated' };
        } else {
          const queue = deps.queue();
          delivery = await queue.enqueue(parsed.event);
          if (delivery.alert === 'queue_full') {
            await count('queue_full');
            return response(503, { accepted: false, error: 'alert_queue_full' });
          }
          if (delivery.alert === 'queued' && delivery.id) {
            delivery = await queue.deliver(delivery.id);
          }
        }
      }
    } catch {
      // A missing receipt is not success. Never fall back to an uncoordinated Gmail send.
      deps.log(
        JSON.stringify({
          source: 'operational-telemetry',
          kind: 'delivery_unavailable',
          code: 'alert_store_unavailable',
          count: await count('alert_store_unavailable'),
        })
      );
      return response(503, { accepted: false, error: 'alert_store_unavailable' });
    }
    deps.log(
      JSON.stringify({
        source: 'operational-telemetry',
        kind: 'event',
        receivedAt: new Date(receivedAt).toISOString(),
        ...delivery,
        count: await count(delivery.alert),
        event: parsed.event,
      })
    );
    return response(202, { accepted: true, ...delivery });
  };

const runtimeAlertTokenVerifier = createAlertTokenVerifier();

/** Modern runtime supplies private Blobs credentials and trustworthy deploy metadata. */
export default async (request: Request, context: TelemetryRuntimeContext): Promise<Response> => {
  // Cap the streamed body before parsing; never read an arbitrarily large beacon into memory.
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 8 * 1024) {
        await reader.cancel();
        return Response.json(
          { error: 'too_large' },
          { status: 413, headers: { 'Cache-Control': 'no-store' } }
        );
      }
      chunks.push(value);
    }
  }
  const handler = createOperationalTelemetryHandler({
    queue: () => createRuntimeAlertQueue(context),
    now: Date.now,
    log: logAlertDelivery,
    count: entry => createRuntimeTelemetryCounter(context)(entry),
    verifyAlertAuth: runtimeAlertTokenVerifier,
  });
  const result = await handler({
    httpMethod: request.method,
    headers: { ...Object.fromEntries(request.headers), 'x-nf-client-connection-ip': context.ip },
    body: Buffer.concat(chunks).toString('utf8'),
  });
  return new Response(result.body, { status: result.statusCode, headers: result.headers });
};
