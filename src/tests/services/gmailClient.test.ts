import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendCensusEmail } from '../../../netlify/functions/lib/gmailClient';

const providerData = { id: 'synthetic-provider-id', threadId: 'synthetic-thread-id' };

const mockGmailFetch = () =>
  vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'synthetic-access-token' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send') {
      return new Response(JSON.stringify(providerData), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`Unexpected URL in test: ${url}`);
  });

const readCalls = (fetchMock: ReturnType<typeof mockGmailFetch>) => {
  const tokenCall = fetchMock.mock.calls[0];
  const sendCall = fetchMock.mock.calls[1];
  if (!tokenCall || !sendCall) throw new Error('Expected OAuth2 token + Gmail send calls.');
  const tokenParams = tokenCall[1]?.body as URLSearchParams;
  const sendBody = JSON.parse(String(sendCall[1]?.body ?? '{}')) as { raw?: string };
  if (typeof sendBody.raw !== 'string') {
    throw new Error('The Gmail request did not contain a raw MIME message.');
  }
  return {
    tokenInit: tokenCall[1],
    tokenParams,
    sendUrl: String(sendCall[0]),
    sendInit: sendCall[1],
    raw: sendBody.raw,
    mime: Buffer.from(sendBody.raw, 'base64url').toString('utf8'),
  };
};

const decodeSubject = (mime: string) => {
  const encoded = mime.match(/^Subject: =\?UTF-8\?B\?(.+)\?=\r?$/m)?.[1];
  return Buffer.from(encoded ?? '', 'base64').toString('utf8');
};

const decodeBody = (mime: string) => {
  const encoded = mime.match(/Content-Disposition: inline\r\n\r\n([A-Za-z0-9+/=]+)/)?.[1];
  return Buffer.from(encoded ?? '', 'base64').toString('utf8');
};

describe('Gmail REST transport compatibility', () => {
  beforeEach(() => {
    vi.stubEnv('GMAIL_CLIENT_ID', 'example');
    vi.stubEnv('GMAIL_CLIENT_SECRET', 'dummy');
    vi.stubEnv('GMAIL_REFRESH_TOKEN', 'test-auth-token');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('sends Unicode MIME and attachment bytes with the sender token and bounded delivery options', async () => {
    const fetchMock = mockGmailFetch();
    vi.stubGlobal('fetch', fetchMock);
    const subject = 'Aviso sintético: atención médica 🏥';
    const body = 'Información de prueba\nEnfermería: Ñandú y Rapa Nui.';
    const attachment = Buffer.from([0, 255, 128, 10, 13, 42]);
    const messageId = '<hhr-alert-synthetic-123@hospitalhangaroa.cl>';

    const result = await sendCensusEmail({
      date: '2026-10-21',
      recipients: ['recipient@example.invalid'],
      sender: { name: 'Enfermería sintética', email: 'sender@example.invalid' },
      refreshToken: 'test-token-placeholder',
      subject,
      body,
      attachmentBuffer: attachment,
      attachmentName: 'synthetic.xlsx',
      deliveryOptions: { timeoutMs: 5000, messageId },
    });

    expect(result).toEqual(providerData);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const { tokenParams, tokenInit, sendUrl, sendInit, raw, mime } = readCalls(fetchMock);
    expect(tokenParams.get('refresh_token')).toBe('test-token-placeholder');
    expect(tokenInit?.signal).toBeInstanceOf(AbortSignal);
    expect(sendUrl).toBe('https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
    expect(sendInit?.method).toBe('POST');
    expect(sendInit?.signal).toBeInstanceOf(AbortSignal);
    expect(sendInit?.headers).toMatchObject({ Authorization: 'Bearer synthetic-access-token' });
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeSubject(mime)).toBe(subject);
    expect(decodeBody(mime)).toBe(body);
    expect(mime).toContain('To: recipient@example.invalid\r\n');
    expect(mime).toContain(' <sender@example.invalid>\r\n');
    expect(mime).toContain(`Message-ID: ${messageId}\r\n`);
    const encodedAttachment = mime.match(
      /Content-Disposition: attachment; filename="synthetic.xlsx"\r\n\r\n([A-Za-z0-9+/=]+)/
    )?.[1];
    expect(Buffer.from(encodedAttachment ?? '', 'base64')).toEqual(attachment);
  });

  it('preserves the default census content and institutional token without adding a timeout', async () => {
    const fetchMock = mockGmailFetch();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      sendCensusEmail({ date: '2026-10-21', recipients: ['recipient@example.invalid'] })
    ).resolves.toEqual(providerData);

    const { tokenParams, sendInit, mime } = readCalls(fetchMock);
    expect(tokenParams.get('refresh_token')).toBe('test-auth-token');
    expect(sendInit?.signal).toBeUndefined();
    expect(decodeSubject(mime)).toBe('Censo diario pacientes hospitalizados - 21-10-2026');
    expect(decodeBody(mime)).toContain('correspondiente al 21 de octubre de 2026.');
    expect(decodeBody(mime)).toContain('Enfermería - Servicio Hospitalizados');
    expect(mime).toContain(' <hospitalizados@hospitalhangaroa.cl>\r\n');
    expect(mime).not.toContain('Message-ID:');
    expect(mime).not.toContain('Content-Disposition: attachment;');
  });
});
