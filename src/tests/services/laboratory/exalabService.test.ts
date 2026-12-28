import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/auth/authRequestHeaders', () => ({
  resolveCurrentUserAuthHeaders: vi.fn().mockResolvedValue({
    Authorization: 'Bearer fixture-user-credential',
  }),
}));
vi.mock('@/services/session/sessionStorageTransition', () => ({
  sessionEpochGuard: () => () => true,
}));

import { exalabStatus, fetchExalabPdf } from '@/features/laboratory/services/exalabService';

afterEach(() => vi.unstubAllGlobals());

describe('Exalab Santiago client', () => {
  it('fetches status and sends the report capability only in the authenticated PDF body', async () => {
    const link = 'hhr-exalab://report/fixture';
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, connected: true })))
      .mockResolvedValueOnce(
        new Response('%PDF-1.4\n%%EOF', {
          headers: { 'Content-Type': 'application/pdf' },
        })
      );
    vi.stubGlobal('fetch', fetch);
    const { signal } = new AbortController();

    await expect(exalabStatus(signal)).resolves.toMatchObject({ connected: true });
    const pdf = await fetchExalabPdf(link, signal);
    expect(pdf.type).toBe('application/pdf');
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      expect.stringMatching(
        /southamerica-west1-.*\.cloudfunctions\.net\/exalabProxySantiago\?action=status$/
      ),
      expect.objectContaining({ method: 'GET' })
    );
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      expect.stringMatching(
        /southamerica-west1-.*\.cloudfunctions\.net\/exalabProxySantiago\?action=pdf$/
      ),
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer fixture-user-credential' }),
        body: JSON.stringify({ link }),
        cache: 'no-store',
      })
    );
  });

  it('aborts a stalled Exalab request after the timeout instead of hanging indefinitely', async () => {
    vi.useFakeTimers();
    try {
      let receivedSignal: AbortSignal | undefined;
      vi.stubGlobal(
        'fetch',
        vi.fn((_url: string, init?: RequestInit) => {
          receivedSignal = init?.signal ?? undefined;
          return new Promise((_resolve, reject) => {
            receivedSignal?.addEventListener('abort', () => {
              reject(receivedSignal?.reason ?? new DOMException('Timed out', 'AbortError'));
            });
          });
        })
      );

      const pending = exalabStatus(new AbortController().signal);
      const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(30_000);
      await assertion;
      expect(receivedSignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
