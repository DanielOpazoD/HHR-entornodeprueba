import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  classifyAlertMailError,
  createAlertMailer,
  resolveAlertMailbox,
} from '../../../netlify/functions/lib/telemetry-alerts/mail';
import { sendOperationalEmail } from '../../../netlify/functions/lib/gmailClient';
import type { SanitizedOperationalTelemetryEvent } from '../../shared/observability/operationalTelemetryIngestPolicy';

const createGmailFetchMock = () =>
  vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
    if (String(input) === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'synthetic-access-token' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ id: 'provider-id' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
const env = {
  GMAIL_CLIENT_ID: 'test-client',
  GMAIL_CLIENT_SECRET: 'test-secret',
  GMAIL_REFRESH_TOKEN: 'test-refresh',
  OPERATIONAL_TELEMETRY_ALERT_RECIPIENTS: 'recipient@example.com',
};
const event: SanitizedOperationalTelemetryEvent = {
  category: 'integration',
  status: 'failed',
  operation: 'export_clinical_document_pdf',
  timestamp: '2026-09-11T16:00:00.000Z',
  context: {},
  issues: [],
  droppedContextKeys: [],
};
let fetchMock: ReturnType<typeof createGmailFetchMock>;
beforeEach(() => {
  vi.clearAllMocks();
  fetchMock = createGmailFetchMock();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('operational alert delivery policy', () => {
  it('uses the hospital day of an alert instant at 23:30 on a Santiago device', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-25T04:30:00.000Z'));
    const sendEmail = vi.fn().mockResolvedValue(undefined);
    const mailer = createAlertMailer({ env: () => env, sendEmail });
    expect(
      await mailer({ ...event, timestamp: new Date().toISOString() }, 'fake-night-alert')
    ).toEqual({ kind: 'sent', code: 'accepted' });
    expect(sendEmail).toHaveBeenLastCalledWith(expect.objectContaining({ date: '2026-10-24' }));
    await mailer({ ...event, date: '2026-10-23' }, 'fake-explicit-date');
    expect(sendEmail).toHaveBeenLastCalledWith(expect.objectContaining({ date: '2026-10-23' }));
  });

  it('keeps the shared sender by default but fails closed on a half configured dedicated mailbox', () => {
    expect(resolveAlertMailbox(env)?.sender.email).toBe('hospitalizados@hospitalhangaroa.cl');
    expect(
      resolveAlertMailbox({ ...env, OPERATIONAL_TELEMETRY_ALERT_SENDER: 'daniel@example.com' })
    ).toBeNull();
    expect(
      resolveAlertMailbox({ ...env, OPERATIONAL_TELEMETRY_GMAIL_REFRESH_TOKEN: 'other-token' })
    ).toBeNull();
  });
  it('uses dedicated credentials without requiring the shared mailbox token', () => {
    const config = resolveAlertMailbox({
      ...env,
      GMAIL_REFRESH_TOKEN: '',
      OPERATIONAL_TELEMETRY_ALERT_SENDER: 'daniel@example.com',
      OPERATIONAL_TELEMETRY_GMAIL_REFRESH_TOKEN: 'other-token',
    });
    expect(config?.sender.email).toBe('daniel@example.com');
    expect(config?.refreshToken).toBe('other-token');
  });
  it.each(['bad-address', 'a@example.com\r\nBcc: stranger@example.com'])(
    'rejects unsafe configured addresses: %s',
    value => {
      expect(
        resolveAlertMailbox({ ...env, OPERATIONAL_TELEMETRY_ALERT_RECIPIENTS: value })
      ).toBeNull();
    }
  );
  it.each([400, 401, 403, 404])('does not retry an explicit permanent rejection %s', status => {
    expect(
      classifyAlertMailError({ response: { status }, message: 'secret-provider-payload' })
    ).toEqual({ kind: 'permanent', code: 'provider_rejected' });
  });
  it('retries only an explicit quota rejection, not unknown failures or HTTP 5xx', () => {
    expect(classifyAlertMailError({ response: { status: 429 } }).kind).toBe('retryable');
    expect(classifyAlertMailError({ response: { status: 503 } }).kind).toBe('uncertain');
    expect(classifyAlertMailError(new Error('possibly accepted'))).toEqual({
      kind: 'uncertain',
      code: 'delivery_unconfirmed',
    });
  });
  it('returns a safe durable outcome when mail configuration is absent', async () => {
    const sendEmail = vi.fn();
    const result = await createAlertMailer({ env: () => ({}), sendEmail })(event, 'id-1');
    expect(result).toEqual({ kind: 'permanent', code: 'mail_not_configured' });
    expect(sendEmail).not.toHaveBeenCalled();
  });
  it('bounds a hung request and treats it as uncertain rather than retryable', async () => {
    vi.useFakeTimers();
    const pending = createAlertMailer({
      env: () => env,
      sendEmail: () => new Promise(() => {}),
      timeoutMs: 10,
    })(event, 'id-1');
    await vi.advanceTimersByTimeAsync(11);
    expect(await pending).toEqual({ kind: 'uncertain', code: 'delivery_unconfirmed' });
  });
  it('passes stable delivery reference and bounded no-retry options to Gmail', async () => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    const result = await createAlertMailer({
      env: () => ({
        ...env,
        OPERATIONAL_TELEMETRY_ALERT_SENDER: 'daniel@example.com',
        OPERATIONAL_TELEMETRY_GMAIL_REFRESH_TOKEN: 'dedicated-secret',
        OPERATIONAL_TELEMETRY_ALERT_SENDER_NAME: 'Daniel Opazo · HHR',
      }),
    })(event, 'abc-123');
    expect(result.kind).toBe('sent');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [sendUrl, sendInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(sendUrl).toBe('https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
    expect(sendInit.signal).toBeInstanceOf(AbortSignal);
    const requestBody = JSON.parse(String(sendInit.body)) as { raw: string };
    const mime = Buffer.from(requestBody.raw, 'base64url').toString();
    expect(mime).toContain('Message-ID: <hhr-alert-abc-123@hospitalhangaroa.cl>');
    expect(mime).toContain(
      `From: =?UTF-8?B?${Buffer.from('Daniel Opazo · HHR').toString('base64')}?= <daniel@example.com>`
    );
    expect(mime).not.toContain('dedicated-secret');
  });
  it('rejects header injection and leaves unbounded calls without a timeout signal', async () => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    await expect(
      sendOperationalEmail({
        date: '2026-09-11',
        recipients: ['a@example.com'],
        subject: 'Alerta sintética',
        body: 'Detalle',
        sender: { name: 'HHR\r\nBcc: other@example.com', email: 'a@example.com' },
      })
    ).rejects.toThrow('Remitente');
    await sendOperationalEmail({
      date: '2026-09-11',
      recipients: ['a@example.com'],
      subject: 'Alerta sintética',
      body: 'Detalle',
    });
    const sendInit = fetchMock.mock.calls[1]?.[1] as RequestInit | undefined;
    expect(sendInit?.signal).toBeUndefined();
  });
});
