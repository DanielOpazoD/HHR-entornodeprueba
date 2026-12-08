import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createOperationalTelemetryHandler } from '../../../netlify/functions/operational-telemetry';
import {
  parseOperationalTelemetryBody,
  sanitizeOperationalTelemetryContext,
} from '../../shared/observability/operationalTelemetryIngestPolicy';

import {
  createAlertQueue,
  ALERT_QUEUE_POLICY,
} from '../../../netlify/functions/lib/telemetry-alerts/queue';
import {
  createAlertMailer,
  resolveAlertMailbox,
} from '../../../netlify/functions/lib/telemetry-alerts/mail';
import { createAlertTestStore } from './support/alertTestStore';
const OPERATIONAL_TELEMETRY_ALERT_THROTTLE_MS = ALERT_QUEUE_POLICY.cooldownMs;

const ORIGIN = 'https://testinghhr.netlify.app';
const BUILD_64 = '0123456789abcdef'.repeat(4);

const envelope = (event: Record<string, unknown>) =>
  JSON.stringify({ source: 'hhr_operational_telemetry', event });

const failedRun = (overrides: Record<string, unknown> = {}) => ({
  category: 'integration',
  status: 'failed',
  operation: 'rayen_sync_run',
  timestamp: '2026-09-11T03:10:00.000Z',
  date: '2026-09-10',
  issues: ['Structural persist rejected: el guardado del censo fue rechazado.'],
  context: { runId: 'run-1', stage: 'persisting_structure', durationMs: 91000 },
  ...overrides,
});

const request = (body: string | null, extra: Record<string, unknown> = {}) => ({
  httpMethod: 'POST',
  headers: {
    origin: ORIGIN,
    'x-nf-client-connection-ip': '10.0.0.1',
    authorization: 'Bearer valid-firebase-token',
  },
  body,
  ...extra,
});

describe('operational telemetry ingest policy', () => {
  it('drops any context key that could identify a patient and keeps only primitives', () => {
    const { context, dropped } = sanitizeOperationalTelemetryContext({
      runId: 'run-1',
      patientName: 'Juan',
      rut: '1-9',
      bedId: 'R1',
      encounterId: '142070',
      nested: { a: 1 },
      count: 3,
      ok: true,
    });
    expect(context).toEqual({ count: 3 });
    expect(dropped.length).toBeGreaterThan(0);
    expect(JSON.stringify(dropped)).not.toContain('patientName');
  });

  it('rejects oversized, malformed or foreign payloads', () => {
    expect(parseOperationalTelemetryBody('x'.repeat(9 * 1024))).toEqual({
      ok: false,
      reason: 'too_large',
    });
    expect(parseOperationalTelemetryBody('{')).toEqual({ ok: false, reason: 'invalid_json' });
    expect(
      parseOperationalTelemetryBody(JSON.stringify({ source: 'other', event: failedRun() }))
    ).toEqual({ ok: false, reason: 'invalid_shape' });
    expect(parseOperationalTelemetryBody(envelope(failedRun({ status: 'boom' })))).toEqual({
      ok: false,
      reason: 'invalid_shape',
    });
  });
});

describe('operational-telemetry netlify function', () => {
  const originalEnv = { ...process.env };
  const sendEmail = vi.fn();
  const log = vi.fn();
  let now = Date.parse('2026-09-11T03:10:05.000Z');
  const env: Record<string, string | undefined> = {};

  let store = createAlertTestStore();
  const queue = () =>
    createAlertQueue({
      store,
      now: () => now,
      send: createAlertMailer({ env: () => env, sendEmail }),
    });
  const handler = createOperationalTelemetryHandler({
    queue,
    now: () => now,
    log,
    verifyAlertAuth: async header => header === 'Bearer valid-firebase-token',
  });

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv, URL: ORIGIN };
    for (const key of Object.keys(env)) delete env[key];
    store = createAlertTestStore();
    env.GMAIL_CLIENT_ID = 'test-client';
    env.GMAIL_CLIENT_SECRET = 'test-secret';
    env.GMAIL_REFRESH_TOKEN = 'test-refresh';
    env.URL = ORIGIN;
    env.OPERATIONAL_TELEMETRY_ALERT_RECIPIENTS = 'guardia@hospital.cl, jefe@hospital.cl';
    sendEmail.mockResolvedValue({ id: 'msg' });
    // Each test starts with a clean durable-store substitute.
    now += OPERATIONAL_TELEMETRY_ALERT_THROTTLE_MS + 1;
  });

  it('refuses missing origins, origins outside the site, and non-POST methods', async () => {
    const missingOrigin = await handler(
      request(envelope(failedRun()), { headers: { 'x-nf-client-connection-ip': '10.0.0.1' } })
    );
    expect(missingOrigin.statusCode).toBe(403);
    const foreign = await handler(
      request(envelope(failedRun()), { headers: { origin: 'https://evil.example' } })
    );
    expect(foreign.statusCode).toBe(403);
    const get = await handler(request(null, { httpMethod: 'GET' }));
    expect(get.statusCode).toBe(405);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('accepts a failed sync run, logs it sanitized and mails the guard without patient data', async () => {
    const response = await handler(
      request(envelope(failedRun({ context: { runId: 'run-1', patientName: 'Juan Pérez' } })))
    );
    expect(response.statusCode).toBe(202);
    expect(JSON.parse(response.body)).toEqual({
      accepted: true,
      alert: 'sent',
      id: expect.any(String),
    });

    expect(sendEmail).toHaveBeenCalledOnce();
    const mail = sendEmail.mock.calls[0][0];
    expect(mail.recipients).toEqual(['guardia@hospital.cl', 'jefe@hospital.cl']);
    expect(mail.subject).toBe('[HHR] FALLO · rayen_sync_run · 2026-09-10');
    expect(mail.body).not.toContain('Structural persist rejected');
    expect(mail.body).toContain('Referencia de entrega:');
    expect(mail.body).not.toContain('Juan');

    const line = JSON.parse(log.mock.calls[0][0]);
    expect(line.kind).toBe('event');
    expect(line.event.context).toEqual({});
    expect(line.event.droppedContextKeys.length).toBeGreaterThan(0);
    expect(JSON.stringify(line)).not.toContain('Juan');
  });

  it('logs unauthenticated or invalid-token failure beacons without enqueuing email alerts', async () => {
    const noToken = await handler(
      request(envelope(failedRun()), {
        headers: { origin: ORIGIN, 'x-nf-client-connection-ip': '10.0.0.1' },
      })
    );
    expect(noToken.statusCode).toBe(202);
    expect(JSON.parse(noToken.body)).toEqual({ accepted: true, alert: 'unauthenticated' });

    const forgedToken = await handler(
      request(envelope(failedRun()), {
        headers: {
          origin: ORIGIN,
          'x-nf-client-connection-ip': '10.0.0.1',
          authorization: 'Bearer forged-token',
        },
      })
    );
    expect(forgedToken.statusCode).toBe(202);
    expect(JSON.parse(forgedToken.body)).toEqual({ accepted: true, alert: 'unauthenticated' });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await store.read()).toBeNull();
  });

  it('logs a sync conflict and a sync notice with their closed values only, without mailing', async () => {
    for (const event of [
      {
        category: 'sync',
        status: 'degraded',
        operation: 'sync_queue_task_conflict',
        context: { origin: 'conflict_auto_merge', reason: 'occupant_changed', key: 'daily:x' },
      },
      {
        category: 'daily_record',
        status: 'degraded',
        operation: 'daily_record_sync_notice',
        context: { noticeKind: 'auto_merged' },
      },
      {
        category: 'daily_record',
        status: 'degraded',
        operation: 'daily_record_sync_notice',
        // A hand-crafted POST: free text under the allowlisted keys is still refused.
        context: { noticeKind: 'Juan Pérez', origin: '12.345.678-5' },
      },
    ]) {
      const response = await handler(
        request(envelope({ ...event, timestamp: '2026-09-11T03:10:00.000Z' }))
      );
      expect(JSON.parse(response.body)).toEqual({ accepted: true, alert: 'not_alertable' });
    }
    const logged = log.mock.calls.map(([line]) => JSON.parse(line).event);
    expect(logged.map(event => [event.operation, event.context])).toEqual([
      ['sync_queue_task_conflict', { origin: 'conflict_auto_merge', reason: 'occupant_changed' }],
      ['daily_record_sync_notice', { noticeKind: 'auto_merged' }],
      ['daily_record_sync_notice', {}],
    ]);
    expect(JSON.stringify(log.mock.calls)).not.toContain('Juan');
    expect(JSON.stringify(log.mock.calls)).not.toContain('12.345.678');
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('only logs an Eloísa sync that failed because a source was slow or unreachable', async () => {
    for (const issue of ['snapshot_timeout', 'gestion_camas_unavailable']) {
      log.mockClear();
      const response = await handler(request(envelope(failedRun({ issues: [issue] }))));
      expect(response.statusCode).toBe(202);
      expect(JSON.parse(response.body)).toEqual({ accepted: true, alert: 'not_alertable' });
      const line = JSON.parse(log.mock.calls[0][0]);
      expect(line.event).toMatchObject({ status: 'failed', operation: 'rayen_sync_run' });
    }
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('logs which extension a sync run had, like any other field of the event', async () => {
    const extension = { extensionVersion: '0.48.91', extensionBuild: '0123456789ab' };
    const issues = ['snapshot_network_error'];
    const accepted = await handler(
      request(envelope(failedRun({ issues, context: { durationMs: 900, ...extension } })))
    );
    expect(accepted.statusCode).toBe(202);
    const line = JSON.parse(log.mock.calls[0][0]);
    expect(line.event.context).toEqual({ durationMs: 900, ...extension });
    expect(line.event.droppedContextKeys).toEqual([]);

    // Anything outside the format is dropped and counted; the event is still accepted.
    for (const outOfFormat of [
      { extensionVersion: '0.48.91 Juan Pérez', extensionBuild: '0123456789AB' },
      { extensionVersion: '0.48', extensionBuild: BUILD_64 },
      { extensionVersion: 48, extensionBuild: 'paciente-rut' },
    ]) {
      log.mockClear();
      const response = await handler(
        request(envelope(failedRun({ issues, context: { durationMs: 900, ...outOfFormat } })))
      );
      expect(response.statusCode).toBe(202);
      const kept = JSON.parse(log.mock.calls[0][0]).event;
      expect(kept.context).toEqual({ durationMs: 900 });
      expect(kept.droppedContextKeys).toEqual(['dropped', 'dropped']);
    }

    // An event from an app version that predates the fields is logged exactly as before.
    log.mockClear();
    await handler(request(envelope(failedRun({ issues, context: { durationMs: 900 } }))));
    const legacy = JSON.parse(log.mock.calls[0][0]).event;
    expect(legacy.context).toEqual({ durationMs: 900 });
    expect(legacy.droppedContextKeys).toEqual([]);
  });

  it('only logs successes and throttles repeated alerts per operation', async () => {
    const ok = await handler(request(envelope(failedRun({ status: 'success', issues: [] }))));
    expect(JSON.parse(ok.body).alert).toBe('not_alertable');

    await handler(request(envelope(failedRun())));
    now += 60_000;
    const second = await handler(request(envelope(failedRun())));
    expect(JSON.parse(second.body).alert).toBe('throttled');
    now += OPERATIONAL_TELEMETRY_ALERT_THROTTLE_MS;
    const third = await handler(request(envelope(failedRun())));
    expect(JSON.parse(third.body).alert).toBe('sent');
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  it('still accepts the event when no recipients are configured or the mail fails', async () => {
    delete env.OPERATIONAL_TELEMETRY_ALERT_RECIPIENTS;
    const noRecipients = await handler(
      request(envelope(failedRun({ operation: 'send_census_email' })))
    );
    expect(noRecipients.statusCode).toBe(202);
    expect(JSON.parse(noRecipients.body).alert).toBe('failed');

    env.OPERATIONAL_TELEMETRY_ALERT_RECIPIENTS = 'guardia@hospital.cl';
    sendEmail.mockRejectedValueOnce(new Error('gmail down'));
    const failed = await handler(request(envelope(failedRun({ operation: 'import_json_backup' }))));
    expect(failed.statusCode).toBe(202);
    expect(JSON.parse(failed.body).alert).toBe('uncertain');
    expect(JSON.stringify(log.mock.calls)).not.toContain('gmail down');
  });

  it('uses the dedicated sender mailbox only when both its address and token are configured', async () => {
    env.OPERATIONAL_TELEMETRY_ALERT_SENDER = 'daniel.opazo@hospitalhangaroa.cl';
    expect(resolveAlertMailbox(env)).toBeNull();
    await handler(request(envelope(failedRun({ operation: 'send_census_email' }))));
    expect(sendEmail).not.toHaveBeenCalled();

    env.OPERATIONAL_TELEMETRY_GMAIL_REFRESH_TOKEN = 'token-of-daniel';
    env.OPERATIONAL_TELEMETRY_ALERT_SENDER_NAME = 'Daniel Opazo · HHR';
    await handler(request(envelope(failedRun({ operation: 'rayen_sync_run' }))));
    const mail = sendEmail.mock.calls.at(-1)?.[0];
    expect(mail.sender).toEqual({
      name: 'Daniel Opazo · HHR',
      email: 'daniel.opazo@hospitalhangaroa.cl',
    });
    expect(mail.refreshToken).toBe('token-of-daniel');
    expect(mail.body).not.toContain('token-of-daniel');
  });
  it('returns 503 instead of sending when durable storage is unavailable', async () => {
    const broken = createOperationalTelemetryHandler({
      now: () => now,
      log,
      verifyAlertAuth: async header => header === 'Bearer valid-firebase-token',
      queue: () => {
        throw new Error('secret-provider-payload');
      },
    });
    const response = await broken(request(envelope(failedRun())));
    expect(response.statusCode).toBe(503);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret-provider-payload');
  });
});
