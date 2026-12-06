import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  createExalabProxySantiagoFunction,
  createExalabProxySantiagoHandler,
} from '../../../functions/lib/laboratory/exalabProxySantiagoFunction';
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

const REPORT = 'hhr-exalab://report/fixture';
const PAIR = 'fixture-pair';
const EXPECTED_OWNER = 'f'.repeat(16);
const createHarness = () => createLabProxyHarness(createExalabProxySantiagoHandler);

describe('exalabProxySantiago', () => {
  it('deploys in Santiago with the bridge secrets and keeps the installed extension pairing route', async () => {
    const endpoint = createExalabProxySantiagoFunction(createHarness()).__endpoint;
    expect(endpoint).toMatchObject({
      platform: 'gcfv2',
      region: ['southamerica-west1'],
      httpsTrigger: { invoker: ['public'] },
      secretEnvironmentVariables: [{ key: 'SYSLAB_PROXY_URL' }, { key: 'SYSLAB_API_TOKEN' }],
    });
    const netlify = readFileSync('netlify.toml', 'utf8');
    expect(netlify).not.toMatch(/from = "\/\.netlify\//);
    expect(netlify).toMatch(
      /from = "\/api\/exalab-connect"\s+to = "https:\/\/southamerica-west1-hhr-pruebas\.cloudfunctions\.net\/exalabProxySantiago\?action=connect"\s+status = 200/
    );
    const { createExalabConnectRelayHandler } =
      await import('../../../netlify/functions/exalab-proxy');
    const relayFetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ success: true, connected: true }), { status: 200 })
      );
    const relay = createExalabConnectRelayHandler(relayFetch as unknown as typeof fetch);
    expect(
      (await relay({ httpMethod: 'GET', rawQuery: 'action=status', headers: {} })).statusCode
    ).toBe(410);
    expect(
      (
        await relay({
          httpMethod: 'POST',
          rawQuery: 'action=connect',
          headers: { origin: EXTENSION_ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ pair: PAIR }),
        })
      ).statusCode
    ).toBe(200);
    expect(relayFetch).toHaveBeenCalledWith(
      'https://southamerica-west1-hhr-pruebas.cloudfunctions.net/exalabProxySantiago?action=connect',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('accepts a Chrome extension origin for connect preflight only and rejects lookalikes', async () => {
    const { call, verifyIdToken, fetchImpl, getProxyConfig } = createHarness();
    const res = await call({
      action: 'connect',
      method: 'OPTIONS',
      origin: EXTENSION_ORIGIN,
      authorization: null,
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe(EXTENSION_ORIGIN);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(
      (await call({ action: 'status', method: 'OPTIONS', authorization: null })).headers.get(
        'Access-Control-Allow-Origin'
      )
    ).toBe(HHR_ORIGIN);
    expect((await call({ action: 'status', origin: EXTENSION_ORIGIN })).statusCode).toBe(403);
    for (const origin of [EXTENSION_ORIGIN + '/fixture', 'https://malicious.example.test']) {
      expect((await call({ action: 'connect', method: 'POST', origin })).statusCode).toBe(403);
    }
    expect(verifyIdToken).not.toHaveBeenCalled();
    expect(getProxyConfig).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('allows the bridge to validate the capability and never forwards a caller-selected operator', async () => {
    const { call, fetchImpl, verifyIdToken } = createHarness();
    const body = { pair: PAIR, session: { cookies: [], userAgent: 'fixture-agent' } };
    const options = {
      action: 'connect',
      method: 'POST',
      origin: EXTENSION_ORIGIN,
      authorization: null,
    };
    expect(
      (await call({ ...options, body: { ...body, expectedOwner: EXPECTED_OWNER, owner: 'other' } }))
        .statusCode
    ).toBe(200);
    expect(
      (await call({ ...options, body: { ...body, expectedOwner: 'invalid' } })).statusCode
    ).toBe(200);
    expect(verifyIdToken).not.toHaveBeenCalled();
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe(`${LAB_BASE_URL}/api/exalab/session/connect`);
    expect(init).toMatchObject({
      method: 'POST',
      redirect: 'error',
      signal: expect.any(AbortSignal),
    });
    expect(new Headers(init?.headers).get('X-HHR-Lab-Owner')).toBeNull();
    expect(JSON.parse(init?.body?.toString() ?? '')).toEqual({
      ...body,
      expectedOwner: EXPECTED_OWNER,
    });
    expect(JSON.parse(fetchImpl.mock.calls[1]?.[1].body?.toString() ?? '')).toEqual(body);
  });

  it('requires authentication and authorized roles before using the bridge and rejects invalid input', async () => {
    const { call, fetchImpl, verifyIdToken, resolveRoleForEmail, getProxyConfig } = createHarness();
    expect((await call({ action: 'status', authorization: null })).statusCode).toBe(401);
    verifyIdToken.mockRejectedValueOnce(new Error('fixture invalid token'));
    expect((await call({ action: 'status' })).statusCode).toBe(401);
    resolveRoleForEmail.mockResolvedValueOnce('unauthorized');
    expect((await call({ action: 'status' })).statusCode).toBe(403);
    expect((await call({ action: 'connect' })).statusCode).toBe(400);
    expect((await call({ action: 'constructor' })).statusCode).toBe(400);
    expect(
      (await call({ action: 'search', method: 'POST', rawBody: Buffer.from('é'.repeat(32_769)) }))
        .statusCode
    ).toBe(400);
    expect(getProxyConfig).not.toHaveBeenCalled();
    expect(
      (await call({ action: 'search', method: 'POST', contentType: 'text/plain', body: {} }))
        .statusCode
    ).toBe(400);
    expect(
      (await call({ action: 'search', method: 'POST', rawBody: Buffer.from('{') })).statusCode
    ).toBe(400);
    expect(
      (await call({ action: 'pdf', query: { link: 'https://other.example.test/report/fixture' } }))
        .statusCode
    ).toBe(400);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('forwards authorized status, pair, disconnect and search with the existing owner hash', async () => {
    const { call, fetchImpl } = createHarness();
    const body = { rut: '11111111-1', from: '2026-01-01', to: '2026-01-31' };
    expect((await call({ action: 'status' })).statusCode).toBe(200);
    expect((await call({ action: 'pair', method: 'POST' })).statusCode).toBe(200);
    expect((await call({ action: 'disconnect', method: 'POST' })).statusCode).toBe(200);
    fetchImpl.mockResolvedValueOnce(
      upstreamJson({ success: false, code: 'session_required' }, 409)
    );
    expect(
      (await call({ action: 'search', method: 'POST', body: { ...body, owner: 'other' } }))
        .statusCode
    ).toBe(409);
    const owner = createHash('sha256')
      .update(JSON.stringify([TEST_PROJECT, TEST_UID, 'hanga_roa']))
      .digest('hex');
    expect(fetchImpl.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
      [`${LAB_BASE_URL}/api/exalab/session`, 'GET'],
      [`${LAB_BASE_URL}/api/exalab/pair`, 'POST'],
      [`${LAB_BASE_URL}/api/exalab/session`, 'DELETE'],
      [`${LAB_BASE_URL}/api/exalab/search`, 'POST'],
    ]);
    const headers = new Headers(fetchImpl.mock.calls[3]?.[1].headers);
    expect(headers.get('Authorization')).toBe(`Bearer ${LAB_TOKEN_FIXTURE}`);
    expect(headers.get('X-HHR-Lab-Owner')).toBe(owner);
    expect(JSON.parse(fetchImpl.mock.calls[3]?.[1].body?.toString() ?? '')).toEqual(body);
  });

  it('returns raw verified PDFs for POST and legacy GET and rejects oversized or malformed responses', async () => {
    const { call, fetchImpl } = createHarness();
    fetchImpl
      .mockResolvedValueOnce(new Response(LAB_PDF))
      .mockResolvedValueOnce(new Response(LAB_PDF))
      .mockResolvedValueOnce(new Response('%PDF-1.4\n'))
      .mockResolvedValueOnce(new Response(LAB_PDF, { headers: { 'Content-Length': '4194305' } }))
      .mockResolvedValueOnce(new Response('<html>fixture</html>'));
    const post = { action: 'pdf', method: 'POST', body: { link: REPORT } };
    const get = { action: 'pdf', query: { link: REPORT } };
    for (const request of [post, get]) {
      const res = await call(request);
      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual(Buffer.from(LAB_PDF));
      expect(res.headers.get('Content-Type')).toBe('application/pdf');
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    }
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(
      `${LAB_BASE_URL}/api/exalab/pdf?link=${encodeURIComponent(REPORT)}`
    );
    expect((await call(get)).statusCode).toBe(502);
    expect((await call(post)).statusCode).toBe(502);
    expect((await call({ action: 'status' })).statusCode).toBe(502);
  });

  it('handles unavailable configuration and upstream timeout without logging the exception', async () => {
    const { call, fetchImpl, logRequest, getProxyConfig } = createHarness();
    getProxyConfig.mockReturnValueOnce(null);
    expect((await call({ action: 'status' })).statusCode).toBe(503);
    fetchImpl.mockRejectedValueOnce(new DOMException('fixture private data', 'TimeoutError'));
    expect((await call({ action: 'status' })).statusCode).toBe(504);
    expect(logRequest.mock.calls).toEqual([['exalab', 'status', 504, expect.any(Number)]]);
  });

  it('limits status, authenticated operations and extension connection independently', async () => {
    const { call, fetchImpl } = createHarness();
    const connect = {
      action: 'connect',
      method: 'POST',
      origin: EXTENSION_ORIGIN,
      authorization: null,
      body: { pair: PAIR },
    };
    for (let i = 0; i < 60; i++) expect((await call({ action: 'status' })).statusCode).toBe(200);
    expect((await call({ action: 'status' })).statusCode).toBe(429);
    for (let i = 0; i < 20; i++) {
      expect((await call({ action: 'pair', method: 'POST' })).statusCode).toBe(200);
      expect((await call(connect)).statusCode).toBe(200);
    }
    expect((await call({ action: 'pair', method: 'POST' })).statusCode).toBe(429);
    const res = await call(connect);
    expect(res.statusCode).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('60');
    expect(fetchImpl).toHaveBeenCalledTimes(100);
  });
});
