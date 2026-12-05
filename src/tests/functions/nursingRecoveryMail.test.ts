import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
const testRequire = createRequire(import.meta.url);
const require = createRequire(
  testRequire.resolve('../../../functions/lib/accounts/accountRecoveryMail.js')
);
const { sendRecoveryMail, assertRecoveryMailConfigured } = require('./accountRecoveryMail.js');

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
describe('recovery mail transport', () => {
  it('fails closed when the background sender is not configured', async () => {
    vi.stubEnv('GMAIL_CLIENT_ID', '');
    expect(() => assertRecoveryMailConfigured()).toThrow();
    await expect(
      sendRecoveryMail({ email: 'nurse@example.invalid', code: '12345678' })
    ).rejects.toMatchObject({ code: 'unavailable' });
  });
  it('sends only the code to the saved recipient with bounded REST transport and no retries', async () => {
    for (const key of ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN'])
      vi.stubEnv(key, 'fake');
    const fetchMock = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
      if (String(input) === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'synthetic-token' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ id: 'msg-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    await sendRecoveryMail({ email: 'nurse@example.invalid', code: '12345678' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [sendUrl, sendInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(sendUrl).toBe('https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
    expect(sendInit.signal).toBeInstanceOf(AbortSignal);
    const body = JSON.parse(String(sendInit.body)) as { raw: string };
    const mime = Buffer.from(body.raw, 'base64url').toString('utf8');
    expect(mime).toContain('To: nurse@example.invalid\r\n');
    expect(mime).toContain('From: Hospital Hanga Roa <hospitalizados@hospitalhangaroa.cl>');
    expect(Buffer.from(mime.split('\r\n\r\n')[1], 'base64').toString()).toContain('12345678');
    await expect(
      sendRecoveryMail({
        email: 'nurse@example.invalid\r\nBcc: other@example.invalid',
        code: '12345678',
      })
    ).rejects.toThrow();
    await expect(
      sendRecoveryMail({ email: 'nurse@example.invalid', code: 'bad-code' })
    ).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
