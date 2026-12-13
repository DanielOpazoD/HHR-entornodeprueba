import { describe, it, expect, vi } from 'vitest';

vi.mock('@/services/auth/authRequestHeaders', () => ({
  resolveCurrentUserAuthHeaders: vi.fn().mockResolvedValue({
    Authorization: 'Bearer token-123',
  }),
}));

import { sendCensusEmailRequest } from '@/services/integrations/censusEmailNetworkClient';

const sent = { success: true, message: 'Enviado', gmailId: 'test', censusDate: '2026-12-12' };
const ok = () => Response.json({ ...sent, exportPassword: 'legacy' });
const request = (fetchImpl: typeof fetch) =>
  sendCensusEmailRequest({ endpoint: '/test', body: '{}', fetchImpl });

describe('censusEmailNetworkClient', () => {
  it('sends request successfully on first attempt', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(ok());

    const response = await sendCensusEmailRequest({
      endpoint: '/.netlify/functions/send-census-email',
      body: JSON.stringify({ ok: true }),
      userEmail: 'test@hospital.cl',
      userRole: 'admin',
      fetchImpl,
    });

    expect(response).toEqual(sent);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      '/.netlify/functions/send-census-email',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer token-123',
          'Content-Type': 'application/json',
        }),
      })
    );
  });

  it.each([
    [
      'network loss',
      async () => {
        throw new TypeError('lost');
      },
    ],
    ['HTTP 500', async () => new Response('Temporary error', { status: 500 })],
    ['HTTP 408', async () => new Response('', { status: 408 })],
    ['truncated response', async () => new Response('{')],
    ['malformed receipt', async () => Response.json({ success: true })],
  ] as const)('never repeats an uncertain delivery after %s', async (_, simulate) => {
    const send = vi.fn(simulate);
    await expect(request(send)).rejects.toThrow(/antes de repetirlo/);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('accepts a slow response once and aborts a stalled request without replay', async () => {
    vi.useFakeTimers();
    try {
      const slow = vi.fn(
        () => new Promise<Response>(resolve => setTimeout(() => resolve(ok()), 16000))
      );
      const result = request(slow);
      await vi.advanceTimersByTimeAsync(16000);
      await expect(result).resolves.toEqual(sent);
      expect(slow).toHaveBeenCalledTimes(1);
      const stalled = vi.fn(
        (_: unknown, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('timeout', 'AbortError'))
            );
          })
      );
      const failed = expect(request(stalled)).rejects.toThrow(/antes de repetirlo/);
      await vi.advanceTimersByTimeAsync(125000);
      await failed;
      expect(stalled).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([400, 409, 429])('preserves a refusal (%i) without retrying', async status => {
    const send = vi.fn().mockResolvedValue(new Response('Revisa el censo', { status }));
    await expect(request(send)).rejects.toThrow('Revisa el censo');
    expect(send).toHaveBeenCalledTimes(1);
  });
});
