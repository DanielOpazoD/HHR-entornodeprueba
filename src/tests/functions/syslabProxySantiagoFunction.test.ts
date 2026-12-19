import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  createSyslabProxySantiagoFunction,
  createSyslabProxySantiagoHandler,
} from '../../../functions/lib/laboratory/syslabProxySantiagoFunction';
import { resolveLabProxyConfig } from '../../../functions/lib/laboratory/labProxySantiago';
import {
  createLabProxyHarness,
  EXTENSION_ORIGIN,
  HHR_ORIGIN,
  LAB_BASE_URL,
  LAB_PDF,
  LAB_TOKEN_FIXTURE,
  TEST_PROJECT,
  TEST_UID,
  upstreamJson,
} from './support/labProxyHarness';

const JOB_ID = '11111111-1111-4111-8111-111111111111';
const REPORT = 'hhr-syslab-remote://report/fixture';
const createHarness = () => createLabProxyHarness(createSyslabProxySantiagoHandler);

describe('syslabProxySantiago', () => {
  it('deploys as public HTTP Gen 2 in Santiago with both server-side secrets', () => {
    const endpoint = createSyslabProxySantiagoFunction(createHarness()).__endpoint;
    expect(endpoint).toMatchObject({
      platform: 'gcfv2',
      region: ['southamerica-west1'],
      httpsTrigger: { invoker: ['public'] },
      secretEnvironmentVariables: [{ key: 'SYSLAB_PROXY_URL' }, { key: 'SYSLAB_API_TOKEN' }],
    });
  });

  it('handles CORS preflight before auth, rejects unrelated origins and exposes retry information', async () => {
    const { call, verifyIdToken, fetchImpl, getProxyConfig } = createHarness();
    const res = await call({ method: 'OPTIONS', authorization: null });
    expect(res.statusCode).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(HHR_ORIGIN);
    expect(res.headers.get('Access-Control-Allow-Methods')).toBe('GET, POST, OPTIONS');
    expect(res.headers.get('Access-Control-Expose-Headers')).toBe('Retry-After');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(res.body).toBeUndefined();
    const blocked = await call({ origin: 'https://hhr-hospitalizados.app.example.test' });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.headers.has('Access-Control-Allow-Origin')).toBe(false);
    expect((await call({ origin: EXTENSION_ORIGIN })).statusCode).toBe(403);
    expect(verifyIdToken).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(getProxyConfig).not.toHaveBeenCalled();
  });

  it('authorizes Firebase identity and canonical roles before reading secrets or contacting the bridge', async () => {
    const { call, fetchImpl, getProxyConfig, verifyIdToken, resolveRoleForEmail } = createHarness();
    expect((await call({ authorization: null })).statusCode).toBe(401);
    expect((await call({ authorization: 'Basic fixture' })).statusCode).toBe(401);
    expect(verifyIdToken).not.toHaveBeenCalled();
    verifyIdToken.mockRejectedValueOnce(new Error('fixture verifier failure'));
    expect((await call()).statusCode).toBe(401);
    resolveRoleForEmail.mockResolvedValueOnce('unauthorized');
    expect((await call()).statusCode).toBe(403);
    resolveRoleForEmail.mockRejectedValueOnce(new Error('fixture role backend unavailable'));
    expect((await call()).statusCode).toBe(503);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(getProxyConfig).not.toHaveBeenCalled();
  });

  it('fails closed on invalid or missing configuration and supports loopback for the emulator', async () => {
    const { call, fetchImpl, getProxyConfig } = createHarness();
    getProxyConfig.mockReturnValue(null);
    expect((await call()).body).toMatchObject({ success: false, connected: false });
    expect((await call({ action: 'search' })).statusCode).toBe(503);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(resolveLabProxyConfig({ rawUrl: LAB_BASE_URL + '/', token: LAB_TOKEN_FIXTURE })).toEqual(
      { baseUrl: LAB_BASE_URL, token: LAB_TOKEN_FIXTURE }
    );
    expect(resolveLabProxyConfig({ rawUrl: LAB_BASE_URL, token: '' })).toBeNull();
    expect(
      resolveLabProxyConfig({ rawUrl: 'https://user@example.test/', token: LAB_TOKEN_FIXTURE })
    ).toBeNull();
    expect(
      resolveLabProxyConfig({ rawUrl: LAB_BASE_URL + '?q=1', token: LAB_TOKEN_FIXTURE })
    ).toBeNull();
    expect(resolveLabProxyConfig({ rawUrl: 'http://127.0.0.1:3100', token: undefined })).toBeNull();
    expect(
      resolveLabProxyConfig({
        rawUrl: 'http://127.0.0.1:3100',
        token: undefined,
        allowLoopbackHttp: true,
      })
    ).toMatchObject({ baseUrl: 'http://127.0.0.1:3100' });
  });

  it('keeps health status distinct from bridge or tunnel failures', async () => {
    const { call, fetchImpl } = createHarness();
    fetchImpl
      .mockResolvedValueOnce(upstreamJson({ connected: true }))
      .mockResolvedValueOnce(upstreamJson({ connected: false }, 503))
      .mockResolvedValueOnce(new Response('<html>fixture</html>'))
      .mockRejectedValueOnce(new Error('fixture unavailable'));
    expect((await call()).body).toEqual({ success: true, connected: true, status: 200 });
    expect((await call()).body).toEqual({ success: false, connected: false, status: 503 });
    expect((await call()).body).toMatchObject({ success: false, connected: false });
    expect((await call()).statusCode).toBe(200);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(`${LAB_BASE_URL}/health`);
  });

  it('forwards POST search and details and rejects GET search/pdf to keep RUTs out of URLs', async () => {
    const { call, fetchImpl } = createHarness();
    expect(
      (await call({ action: 'search', method: 'POST', body: { rut: ' 11111111 ' } })).statusCode
    ).toBe(200);
    expect((await call({ action: 'search', query: { rut: '11111111' } })).statusCode).toBe(405);
    expect((await call({ action: 'pdf', query: { link: REPORT } })).statusCode).toBe(405);
    expect(
      (await call({ action: 'details', method: 'POST', body: { links: [REPORT] } })).statusCode
    ).toBe(200);
    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      `${LAB_BASE_URL}/api/exams?rut=11111111`,
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: `Bearer ${LAB_TOKEN_FIXTURE}` }),
        signal: expect.any(AbortSignal),
        redirect: 'error',
      })
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      `${LAB_BASE_URL}/api/exams/details`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ links: [REPORT] }),
      })
    );
    fetchImpl.mockResolvedValueOnce(upstreamJson({ success: false }, 503));
    expect(
      (await call({ action: 'search', method: 'POST', body: { rut: '11111111' } })).statusCode
    ).toBe(502);
  });

  it('rejects invalid actions, methods, request sizes, malformed JSON and non-allowlisted/SSRF links', async () => {
    const { call, fetchImpl } = createHarness();
    expect((await call({ action: 'unknown' })).statusCode).toBe(400);
    expect((await call({ method: 'POST' })).statusCode).toBe(405);
    expect((await call({ action: 'details' })).statusCode).toBe(405);
    expect((await call({ action: 'search', method: 'POST', body: {} })).statusCode).toBe(400);
    expect(
      (await call({ action: 'search', method: 'POST', body: { rut: '1'.repeat(33) } })).statusCode
    ).toBe(400);
    for (const body of [
      { links: [] },
      { links: Array(4).fill(REPORT) },
      { links: ['https://127.0.0.2/fixture'] },
      { links: ['http://172.16.20.110/report.pdf'] },
      { links: ['http://192.168.1.50/report.pdf'] },
      { links: ['http://10.0.0.5/report.pdf'] },
      { links: ['http://[::ffff:127.0.0.1]/report.pdf'] },
      { links: ['https://evil.example/report.pdf'] },
    ]) {
      expect((await call({ action: 'details', method: 'POST', body })).statusCode).toBe(400);
    }
    for (const rawBody of [Buffer.from('{invalid'), Buffer.from('é'.repeat(32_769))]) {
      expect((await call({ action: 'details', method: 'POST', rawBody })).statusCode).toBe(400);
    }
    expect(
      (await call({ action: 'pdf', method: 'POST', body: { link: 'file:///fixture' } })).statusCode
    ).toBe(400);
    expect(
      (
        await call({
          action: 'pdf',
          method: 'POST',
          body: { link: `https://example.test/${'x'.repeat(8192)}` },
        })
      ).statusCode
    ).toBe(400);
    expect(fetchImpl).not.toHaveBeenCalled();

    vi.stubEnv('SYSLAB_ALLOWED_LINK_ORIGINS', 'https://syslab.hospital.cl');
    try {
      expect(
        (
          await call({
            action: 'details',
            method: 'POST',
            body: { links: ['https://syslab.hospital.cl/informes/123.pdf'] },
          })
        ).statusCode
      ).toBe(200);
      expect(
        (
          await call({
            action: 'details',
            method: 'POST',
            body: { links: ['https://syslab.hospital.cl.evil.test/informes/123.pdf'] },
          })
        ).statusCode
      ).toBe(400);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('returns PDF bytes with headers and cancels declared or streamed oversized responses', async () => {
    const { call, fetchImpl } = createHarness();
    const cancel = vi.fn();
    const oversized = () =>
      new ReadableStream({
        start: controller => {
          controller.enqueue(new Uint8Array(4 * 1024 * 1024));
          controller.enqueue(new Uint8Array(1));
        },
        cancel,
      });
    fetchImpl
      .mockResolvedValueOnce(new Response(LAB_PDF))
      .mockResolvedValueOnce(new Response('HTML fixture'))
      .mockResolvedValueOnce(
        new Response(oversized(), { headers: { 'Content-Length': '4194305' } })
      )
      .mockResolvedValueOnce(new Response(oversized()));
    const pdf = await call({ action: 'pdf', method: 'POST', body: { link: REPORT } });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.body).toEqual(Buffer.from(LAB_PDF));
    expect(pdf.headers.get('Content-Type')).toBe('application/pdf');
    expect(pdf.headers.get('Cache-Control')).toBe('no-store');
    expect(pdf.headers.get('Referrer-Policy')).toBe('no-referrer');
    for (let i = 0; i < 3; i++) {
      expect(
        (await call({ action: 'pdf', method: 'POST', body: { link: REPORT } })).statusCode
      ).toBe(502);
    }
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it('redacts telemetry while preserving single-attempt timeout and returned-error classification', async () => {
    const { call, fetchImpl, logRequest } = createHarness();
    fetchImpl
      .mockRejectedValueOnce(new DOMException('fixture private data', 'AbortError'))
      .mockRejectedValueOnce(
        Object.assign(new Error('fixture private data'), { code: 'ETIMEDOUT' })
      )
      .mockResolvedValueOnce(new Response('fixture HTML', { status: 500 }));
    expect(
      (await call({ action: 'search', method: 'POST', body: { rut: '11111111' } })).statusCode
    ).toBe(504);
    expect(
      (await call({ action: 'details', method: 'POST', body: { links: [REPORT] } })).statusCode
    ).toBe(504);
    expect((await call({ action: 'pdf', method: 'POST', body: { link: REPORT } })).statusCode).toBe(
      502
    );
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(logRequest.mock.calls).toEqual([
      ['syslab', 'search', 504, expect.any(Number)],
      ['syslab', 'details', 504, expect.any(Number)],
      ['syslab', 'pdf', 502, expect.any(Number)],
    ]);
  });

  it('preserves the bridge owner, methods, status codes and offset for every job and census action', async () => {
    const { call, fetchImpl, verifyIdToken } = createHarness();
    const owner = createHash('sha256')
      .update(JSON.stringify([TEST_PROJECT, TEST_UID, 'hanga_roa']))
      .digest('hex');
    const operations = [
      {
        action: 'job-create',
        body: { kind: 'details', links: [REPORT] },
        path: '/api/jobs/details',
      },
      { action: 'job-create', body: { kind: 'census', patients: [] }, path: '/api/jobs/census' },
      {
        action: 'job-status',
        body: { id: JOB_ID, owner: 'fixture-other' },
        path: `/api/jobs/${JOB_ID}`,
        read: true,
      },
      {
        action: 'job-result',
        body: { id: JOB_ID, offset: 16 },
        path: `/api/jobs/${JOB_ID}/result?offset=16`,
        read: true,
      },
      { action: 'job-cancel', body: { id: JOB_ID }, path: `/api/jobs/${JOB_ID}/cancel` },
      { action: 'job-retry', body: { id: JOB_ID }, path: `/api/jobs/${JOB_ID}/retry` },
      { action: 'census-state', body: { patients: [] }, path: '/api/census/state' },
      {
        action: 'census-review',
        body: { id: 'fixture', revision: 'fixture' },
        path: '/api/census/review',
      },
    ];
    for (const { action, body, path, read } of operations) {
      fetchImpl.mockResolvedValueOnce(upstreamJson({ success: true }, 202));
      expect((await call({ action, method: 'POST', body })).statusCode).toBe(202);
      expect(fetchImpl).toHaveBeenLastCalledWith(
        LAB_BASE_URL + path,
        expect.objectContaining({
          method: read ? 'GET' : 'POST',
          headers: expect.objectContaining({ 'X-HHR-Lab-Owner': owner }),
        })
      );
    }
    fetchImpl.mockResolvedValueOnce(upstreamJson({ success: false }, 404));
    expect((await call({ action: 'job-status', query: { id: JOB_ID } })).statusCode).toBe(404);
    expect((await call({ action: 'job-cancel', query: { id: JOB_ID } })).statusCode).toBe(405);
    expect(
      (await call({ action: 'job-result', query: { id: JOB_ID, offset: '-1' } })).statusCode
    ).toBe(400);
    expect(
      (await call({ action: 'job-create', method: 'POST', body: { kind: 'invalid' } })).statusCode
    ).toBe(400);
    expect(
      (
        await call({
          action: 'job-create',
          method: 'POST',
          body: { kind: 'details', links: ['http://169.254.169.254/latest/meta-data/'] },
        })
      ).statusCode
    ).toBe(400);
    expect(
      (
        await call({
          action: 'job-create',
          method: 'POST',
          body: { kind: 'census', patients: [{ rutBody: '../bad' }] },
        })
      ).statusCode
    ).toBe(400);
    expect(
      (await call({ action: 'census-review', method: 'POST', body: { id: '' } })).statusCode
    ).toBe(400);
    verifyIdToken.mockResolvedValueOnce({ uid: TEST_UID, email: 'fixture@example.test' });
    expect((await call({ action: 'job-status', query: { id: JOB_ID } })).statusCode).toBe(401);
    expect(fetchImpl).toHaveBeenCalledTimes(9);
  });

  it('reserves 60 polling requests separately from the 20 clinical requests per operator', async () => {
    const { call, fetchImpl } = createHarness();
    for (let i = 0; i < 60; i++) {
      expect((await call({ action: 'job-status', query: { id: JOB_ID } })).statusCode).toBe(200);
    }
    const limited = await call({ action: 'census-state', method: 'POST', body: {} });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('60');
    for (let i = 0; i < 20; i++) expect((await call()).statusCode).toBe(200);
    expect((await call()).statusCode).toBe(429);
    expect(fetchImpl).toHaveBeenCalledTimes(80);
  });
});
