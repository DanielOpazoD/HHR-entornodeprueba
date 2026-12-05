/**
 * 0-PHI Eloísa structural drift alert endpoint.
 * Receives structural drift reports from the Chrome extension, deduplicates durably in Netlify Blobs,
 * drafts a diagnosis & patch proposal via AI, and emails the maintainer (zero live code execution).
 */
import {
  buildCorsPreflightResponse,
  getClientIp,
  getHeader,
  getRequestOrigin,
  isRateLimited,
  type NetlifyEventLike,
} from './lib/http';
import {
  analyzeDriftWithAI,
  fetchEloisaMapSnippet,
  formatDriftAlertEmail,
  getRuntimeDriftDedupeStore,
  resolveDriftMailbox,
  sendDriftAlertEmail,
  type DriftDedupeStore,
} from './lib/eloisa-drift/delivery';
import {
  buildDriftFingerprint,
  isAllowedDriftOrigin,
  MAX_DRIFT_BODY_BYTES,
  validateEloisaDriftPayload,
  verifyBearerToken,
} from './lib/eloisa-drift/schema';
import { logAlertDelivery } from './lib/telemetry-alerts/runtime';
import type { TelemetryRuntimeContext } from './lib/telemetry-alerts/store';

const RATE_LIMIT = { maxPerWindow: 20, windowMs: 60_000 };

export interface EloisaDriftAlertHandlerDeps {
  env: () => NodeJS.ProcessEnv;
  dedupeStore: () => DriftDedupeStore;
  fetchMap: (env: NodeJS.ProcessEnv) => Promise<string>;
  analyzeDrift: (
    report: Parameters<typeof analyzeDriftWithAI>[0],
    mapSnippet: string,
    env: NodeJS.ProcessEnv
  ) => Promise<{ text: string; providerLabel: string }>;
  sendMail: (params: Parameters<typeof sendDriftAlertEmail>[0]) => Promise<{ gmailId?: string }>;
  now: () => number;
  log: (line: string) => void;
}

const buildHeaders = (requestOrigin?: string, extra?: Record<string, string>) => {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'POST,OPTIONS',
    Vary: 'Origin',
    ...(extra ?? {}),
  };
  if (requestOrigin && isAllowedDriftOrigin(requestOrigin)) {
    headers['Access-Control-Allow-Origin'] = requestOrigin;
  }
  return headers;
};

export const createEloisaDriftAlertHandler =
  (deps: EloisaDriftAlertHandlerDeps) =>
  async (
    event: NetlifyEventLike
  ): Promise<{ statusCode: number; headers: Record<string, string>; body: string }> => {
    const requestOrigin = getRequestOrigin(event);
    const json = (statusCode: number, payload: unknown, extraHeaders?: Record<string, string>) => ({
      statusCode,
      headers: buildHeaders(requestOrigin, extraHeaders),
      body: JSON.stringify(payload),
    });

    if (!isAllowedDriftOrigin(requestOrigin)) {
      return json(403, { ok: false, error: 'origin_not_allowed' });
    }
    if (event.httpMethod === 'OPTIONS') {
      return buildCorsPreflightResponse(requestOrigin, {
        allowedHeaders: 'Content-Type, Authorization',
        allowedMethods: 'POST,OPTIONS',
        extraHeaders: {
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          ...(requestOrigin && isAllowedDriftOrigin(requestOrigin)
            ? { 'Access-Control-Allow-Origin': requestOrigin }
            : {}),
        },
      });
    }
    if (event.httpMethod !== 'POST') {
      return json(405, { ok: false, error: 'method_not_allowed' });
    }
    if (isRateLimited(`eloisa-drift:${getClientIp(event)}`, RATE_LIMIT)) {
      return json(429, { ok: false, error: 'rate_limited' }, { 'Retry-After': '60' });
    }

    const env = deps.env();
    const expectedToken = (env.DRIFT_WEBHOOK_TOKEN ?? '').trim();
    if (!expectedToken) {
      return json(503, { ok: false, error: 'webhook_not_configured' });
    }
    if (!verifyBearerToken(getHeader(event.headers, 'authorization'), expectedToken)) {
      return json(401, { ok: false, error: 'unauthorized' });
    }

    const rawBody = event.body ?? '';
    if (Buffer.byteLength(rawBody, 'utf8') > MAX_DRIFT_BODY_BYTES) {
      return json(413, { ok: false, error: 'payload_too_large' });
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      return json(400, { ok: false, error: 'invalid_json' });
    }

    const validated = validateEloisaDriftPayload(parsedJson, deps.now);
    if (!validated.ok) {
      return json(422, { ok: false, error: validated.error });
    }

    const mailbox = resolveDriftMailbox(env);
    if (!mailbox) {
      return json(503, { ok: false, error: 'mail_not_configured' });
    }

    const report = validated.report;
    const fingerprint = buildDriftFingerprint(report);
    const nowMs = deps.now();
    const dedupe = deps.dedupeStore();

    let claimResult: 'claimed' | 'already_notified';
    try {
      claimResult = await dedupe.claim(fingerprint, nowMs);
    } catch {
      return json(503, { ok: false, error: 'dedupe_store_unavailable' });
    }

    if (claimResult === 'already_notified') {
      return json(200, { ok: true, status: 'already_notified', fingerprint });
    }

    try {
      const mapSnippet = await deps.fetchMap(env);
      const analysis = await deps.analyzeDrift(report, mapSnippet, env);
      const { subject, body } = formatDriftAlertEmail(
        report,
        fingerprint,
        analysis.text,
        analysis.providerLabel
      );
      const delivery = await deps.sendMail({
        mailbox,
        report,
        fingerprint,
        subject,
        body,
      });

      try {
        await dedupe.markSent(fingerprint, deps.now(), delivery.gmailId);
      } catch {
        // Mail was already delivered; keep the claim record rather than failing the caller.
      }

      deps.log(
        JSON.stringify({
          source: 'eloisa-drift-alert',
          status: 'analyzed_and_notified',
          fingerprint,
          provider: analysis.providerLabel,
          hasGmailId: Boolean(delivery.gmailId),
        })
      );
      return json(200, {
        ok: true,
        status: 'analyzed_and_notified',
        fingerprint,
      });
    } catch {
      try {
        await dedupe.release(fingerprint);
      } catch {
        // Ignore cleanup failure; stale in-progress claim expires automatically.
      }
      deps.log(
        JSON.stringify({
          source: 'eloisa-drift-alert',
          status: 'delivery_failed',
          fingerprint,
        })
      );
      return json(502, { ok: false, error: 'email_delivery_failed' });
    }
  };

export default async (request: Request, context: TelemetryRuntimeContext): Promise<Response> => {
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_DRIFT_BODY_BYTES) {
        await reader.cancel();
        return Response.json(
          { ok: false, error: 'payload_too_large' },
          { status: 413, headers: { 'Cache-Control': 'no-store' } }
        );
      }
      chunks.push(value);
    }
  }

  const handler = createEloisaDriftAlertHandler({
    env: () => process.env,
    dedupeStore: () => getRuntimeDriftDedupeStore(context),
    fetchMap: env => fetchEloisaMapSnippet(env),
    analyzeDrift: (report, mapSnippet, env) => analyzeDriftWithAI(report, mapSnippet, { env }),
    sendMail: params => sendDriftAlertEmail(params),
    now: Date.now,
    log: logAlertDelivery,
  });

  const result = await handler({
    httpMethod: request.method,
    headers: { ...Object.fromEntries(request.headers), 'x-nf-client-connection-ip': context.ip },
    body: Buffer.concat(chunks).toString('utf8'),
  });

  return new Response(result.body, { status: result.statusCode, headers: result.headers });
};
