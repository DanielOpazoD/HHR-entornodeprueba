import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const requireFromFunctions = createRequire(require.resolve('firebase-functions/v1'));
const express = requireFromFunctions('express');
const {
  createMmradSearchSantiagoFunction,
} = require('../../../functions/lib/mmrad/mmradSearchSantiagoFunction.js');
const { forgetMMRADSession } = require('../../../functions/lib/mmrad/mmradSession.js');

const ORIGIN = 'https://hhr-hospitalizados.app';
const SEARCH_ACTION = 'https://ris.mmrad.cl/examenportlet/search?p_l_id=456';

const createDeps = (overrides: Record<string, unknown> = {}) => ({
  verifyIdToken: vi.fn(async (token: string) => {
    if (token !== 'synthetic-id-token') throw new Error('invalid token');
    return { uid: 'uid-1', sub: 'uid-1', email: 'doctor@hospital.cl' };
  }),
  resolveRoleForEmail: vi.fn(async () => 'doctor_urgency'),
  isRateLimited: vi.fn(() => false),
  ...overrides,
});

const withFunction = async (
  deps: ReturnType<typeof createDeps>,
  verify: (endpoint: string) => Promise<void>
) => {
  const app = express();
  app.use(createMmradSearchSantiagoFunction(deps));
  const server = createServer(app);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected bound port');
    await verify(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
};

const get = (
  endpoint: string,
  query: string,
  { origin = ORIGIN, authorization = 'Bearer synthetic-id-token', method = 'GET' } = {}
) =>
  fetch(`${endpoint}${query ? `?${query}` : ''}`, {
    method,
    headers: {
      ...(origin ? { Origin: origin } : {}),
      ...(authorization ? { Authorization: authorization } : {}),
    },
    signal: AbortSignal.timeout(10_000),
  });

const mockLoginSequence = (fetchMock: ReturnType<typeof vi.fn>) => {
  fetchMock
    .mockResolvedValueOnce(
      new Response(
        '<form action="https://ris.mmrad.cl/c/portal/login%2Flogin"><input name="_58_login"/></form>'
      )
    )
    .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: '/redirect' } }))
    .mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: '/group/hhangaroa' } })
    )
    .mockResolvedValueOnce(
      new Response(`<form action="${SEARCH_ACTION}"><input name="idpaciente" /></form>`, {
        headers: { 'set-cookie': 'SESSION=synthetic; Path=/' },
      })
    );
};

describe('mmradSearchSantiago: RIS search, PDF and portal receipt in Santiago Gen 2', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    forgetMMRADSession();
    fetchMock.mockReset();
    vi.stubEnv('MMRAD_USERNAME', 'synthetic-user');
    vi.stubEnv('MMRAD_PASSWORD', 'synthetic-password');
    vi.stubEnv('GCLOUD_PROJECT', 'demo-hhr-radiology');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('declares a Santiago Gen 2 HTTP endpoint with MMRAD secrets and public invoker', () => {
    expect(createMmradSearchSantiagoFunction(createDeps()).__endpoint).toMatchObject({
      platform: 'gcfv2',
      region: ['southamerica-west1'],
      serviceAccountEmail: 'demo-hhr-radiology@appspot.gserviceaccount.com',
      secretEnvironmentVariables: [{ key: 'MMRAD_USERNAME' }, { key: 'MMRAD_PASSWORD' }],
      availableMemoryMb: 512,
      timeoutSeconds: 60,
      maxInstances: 10,
      minInstances: 0,
      httpsTrigger: { invoker: ['public'] },
    });
  });

  it('enforces CORS allowlist, GET-only method, Firebase auth, role check and rate limit', async () => {
    const deps = createDeps();
    await withFunction(deps, async endpoint => {
      const preflight = await fetch(endpoint, {
        method: 'OPTIONS',
        headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'GET' },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-allow-origin')).toBe(ORIGIN);

      expect(
        (await get(endpoint, 'rut=11111111-1', { origin: 'https://evil.example' })).status
      ).toBe(403);
      expect((await get(endpoint, 'rut=11111111-1', { method: 'POST' })).status).toBe(405);
      expect((await get(endpoint, 'rut=11111111-1', { authorization: '' })).status).toBe(401);
      expect((await get(endpoint, 'rut=11111111-1', { authorization: 'Bearer bad' })).status).toBe(
        401
      );
      expect((await get(endpoint, '')).status).toBe(400);
    });

    await withFunction(
      createDeps({ resolveRoleForEmail: vi.fn(async () => 'unauthorized') }),
      async endpoint => {
        expect((await get(endpoint, 'rut=11111111-1')).status).toBe(403);
      }
    );

    await withFunction(createDeps({ isRateLimited: vi.fn(() => true) }), async endpoint => {
      const limited = await get(endpoint, 'rut=11111111-1');
      expect(limited.status).toBe(429);
      expect(limited.headers.get('retry-after')).toBe('60');
    });
  });

  it('parses study rows, sends explicit RIS calendar bounds, and hydrates CT reports', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-08T02:30:00Z'));
    const realFetch = globalThis.fetch;
    await withFunction(createDeps(), async endpoint => {
      vi.stubGlobal('fetch', (url: string | URL, init?: RequestInit) =>
        String(url).startsWith(endpoint) ? realFetch(url, init) : fetchMock(url, init)
      );
      mockLoginSequence(fetchMock);
      const row = (name: string, mod: string, actions: string) =>
        `<tr class="results-row"><td>0</td><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td>` +
        `<td>01/11/2026</td><td>02/11/2026</td><td>12345678-9</td><td>PACIENTE SINTETICO</td>` +
        `<td>${name}</td><td>${mod}</td><td>12</td><td>Validado</td><td>${actions}</td></tr>`;
      fetchMock
        .mockResolvedValueOnce(
          new Response(
            `<form><input name="idpaciente" /></form><table>` +
              `${row(
                'TAC TORAX',
                'CT',
                `<a href="javascript:window.open('/ingrad-ris-informehtml/UtilServlet?a=3&amp;idexamen=123')">Ver</a>` +
                  `<a href="javascript:window.open('/ingrad-ris-informehtml/UtilServlet?a=1&amp;id=1')">Ver Informe</a>`
              )}` +
              `${row('Rx pendiente sin enlaces', 'CR', '')}</table>`
          )
        )
        .mockResolvedValueOnce(
          new Response(
            '<html><body><p>TECNICA</p><p>Helicoidal</p><p>HALLAZGOS</p><p>Sin lesiones.</p><p>IMPRESION</p><p>Normal.</p></body></html>'
          )
        );

      const response = await get(endpoint, 'rut=12.345.678-9&from=2026-10-01');
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.examenes).toHaveLength(2);
      expect(body.examenes[0].dicom_url).toBe(
        'https://ris.mmrad.cl/ingrad-ris-informehtml/UtilServlet?a=3&idexamen=123'
      );
      expect(body.examenes[0].report).toMatchObject({
        findings: expect.stringContaining('Sin lesiones'),
        impression: expect.stringContaining('Normal'),
      });
      const searchBody = String(fetchMock.mock.calls[4]?.[1]?.body ?? '');
      const params = new URLSearchParams(searchBody);
      expect(params.get('fechaexamendesde')).toBe('01/10/2026');
      expect(params.get('fechaexamenhasta')).toBe('07/11/2026');
    });
  });

  it('rejects external destinations and streams verified PDFs and portal receipts', async () => {
    const realFetch = globalThis.fetch;
    await withFunction(createDeps(), async endpoint => {
      vi.stubGlobal('fetch', (url: string | URL, init?: RequestInit) =>
        String(url).startsWith(endpoint) ? realFetch(url, init) : fetchMock(url, init)
      );

      for (const action of ['pdf', 'portalReceipt']) {
        for (const badLink of [
          '',
          'https://example.invalid/report',
          '//example.invalid/report',
          'https://ris.mmrad.cl.example.invalid/report',
          'https://user:pass@ris.mmrad.cl/report',
          'http://ris.mmrad.cl/report',
          'javascript:alert(1)',
        ]) {
          const res = await get(
            endpoint,
            new URLSearchParams({ action, link: badLink }).toString()
          );
          expect(res.status, `${action}:${badLink}`).toBe(400);
        }
      }
      expect(fetchMock).not.toHaveBeenCalled();

      mockLoginSequence(fetchMock);
      const pdfBytes = Buffer.from('%PDF-1.4\nsynthetic content');
      fetchMock.mockResolvedValueOnce(new Response(pdfBytes));
      const pdfRes = await get(
        endpoint,
        new URLSearchParams({ action: 'pdf', link: '/report.pdf' }).toString()
      );
      expect(pdfRes.status).toBe(200);
      expect(pdfRes.headers.get('content-type')).toBe('application/pdf');
      expect(Buffer.from(await pdfRes.arrayBuffer())).toEqual(pdfBytes);

      // Reuses the cached RIS session for portalReceipt without logging in again.
      fetchMock.mockResolvedValueOnce(new Response('<html><body>Comprobante válido</body></html>'));
      const receiptRes = await get(
        endpoint,
        new URLSearchParams({ action: 'portalReceipt', link: '/comprobante' }).toString()
      );
      expect(receiptRes.status).toBe(200);
      expect(await receiptRes.text()).toContain('Comprobante');

      // Non-PDF response invalidates cached session, re-logs in once, and returns 502 if still non-PDF.
      fetchMock.mockResolvedValueOnce(new Response('<html>not a pdf</html>'));
      mockLoginSequence(fetchMock);
      fetchMock.mockResolvedValueOnce(new Response('<html>still not a pdf</html>'));
      const badPdf = await get(
        endpoint,
        new URLSearchParams({ action: 'pdf', link: '/broken.pdf' }).toString()
      );
      expect(badPdf.status).toBe(502);

      // External redirect is blocked without forwarding cookies.
      fetchMock.mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: 'https://evil.example/steal' } })
      );
      const extRedirect = await get(
        endpoint,
        new URLSearchParams({ action: 'pdf', link: '/redirect' }).toString()
      );
      expect(extRedirect.status).toBe(500);
      expect(
        fetchMock.mock.calls.every(
          ([url]) => new URL(String(url)).origin === 'https://ris.mmrad.cl'
        )
      ).toBe(true);
    });
  });
});
