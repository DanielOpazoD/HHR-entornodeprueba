import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const requireFromFunctions = createRequire(require.resolve('firebase-functions/v2/https'));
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
  app.use(
    express.json({
      verify: (req: { rawBody?: Buffer }, _res: unknown, buf: Buffer) => {
        req.rawBody = buf;
      },
    })
  );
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

  it('enforces CORS allowlist, GET/POST methods, Firebase auth, role check and rate limit', async () => {
    const deps = createDeps();
    await withFunction(deps, async endpoint => {
      const preflight = await fetch(endpoint, {
        method: 'OPTIONS',
        headers: {
          Origin: ORIGIN,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Authorization, Content-Type',
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-allow-origin')).toBe(ORIGIN);
      expect(preflight.headers.get('access-control-allow-methods')).toContain('POST');

      expect(
        (await get(endpoint, 'rut=11111111-1', { origin: 'https://evil.example' })).status
      ).toBe(403);
      expect((await get(endpoint, 'rut=11111111-1', { method: 'PUT' })).status).toBe(405);
      expect((await get(endpoint, 'rut=11111111-1', { authorization: '' })).status).toBe(401);
      expect((await get(endpoint, 'rut=11111111-1', { authorization: 'Bearer bad' })).status).toBe(
        401
      );
      expect((await get(endpoint, '')).status).toBe(400);
      const postMissingRut = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          Authorization: 'Bearer synthetic-id-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });
      expect(postMissingRut.status).toBe(400);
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
      expect(pdfRes.headers.get('cache-control')).toBe('no-store');
      expect(Buffer.from(await pdfRes.arrayBuffer())).toEqual(pdfBytes);

      // Reuses the cached RIS session for portalReceipt without logging in again.
      fetchMock.mockResolvedValueOnce(new Response('<html><body>Comprobante válido</body></html>'));
      const receiptRes = await get(
        endpoint,
        new URLSearchParams({ action: 'portalReceipt', link: '/comprobante' }).toString()
      );
      expect(receiptRes.status).toBe(200);
      expect(receiptRes.headers.get('cache-control')).toBe('no-store');
      expect(receiptRes.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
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

  it('supports 2026 RIS HTML (/portlet_action/pdf/ver Base64 wrapper, a=1 UTF-8 CT reports, multi-prestacion CT, and CR suppression)', async () => {
    const realFetch = globalThis.fetch;
    await withFunction(createDeps(), async endpoint => {
      vi.stubGlobal('fetch', (url: string | URL, init?: RequestInit) =>
        String(url).startsWith(endpoint) ? realFetch(url, init) : fetchMock(url, init)
      );
      mockLoginSequence(fetchMock);

      const crActions =
        `<a href="javascript:window.open('https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89&amp;_2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89__spage=%2Fportlet_action%2Fexamen%2Fabrirestudio&amp;_2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89_idexamen=5001');void(0);">Visualizador Universitas</a>` +
        `<a href="javascript:window.open('/ingrad-ris-informehtml/UtilServlet?a=2&amp;u=1&amp;idexamen=5001&amp;idprestacion=0');void(0);">Ver Examen(BETA)</a>` +
        `<a href="javascript:window.open('https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=1_WAR_ingradrisinformehtml&amp;_1_WAR_ingradrisinformehtml__spage=%2Fportlet_action%2Fprint%2Fstring&amp;_1_WAR_ingradrisinformehtml_a=3&amp;_1_WAR_ingradrisinformehtml_idexamen=5001&amp;_1_WAR_ingradrisinformehtml_idprestacion=0');void(0);">Visualizador DICOM HTML5</a>`;

      const multiCtActions =
        `<a href="https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89&amp;p_p_state=exclusive&amp;_2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89__spage=%2Fportlet_action%2Fpdf%2Fver&amp;_2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89_id=7001&amp;idprestacion=161&amp;flagDescarga=1" target="_new">Descargar Informe TC COLUMNA CERVICAL</a>` +
        `<a href="javascript:window.open('https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=1_WAR_ingradrisinformehtml&amp;p_p_state=exclusive&amp;_1_WAR_ingradrisinformehtml__spage=%2Fportlet_action%2Fprint%2Fstring&amp;_1_WAR_ingradrisinformehtml_a=1&amp;_1_WAR_ingradrisinformehtml_idexamen=7001&amp;_1_WAR_ingradrisinformehtml_idprestacion=161');void(0);">Ver Informe HTML5(BETA) TC COLUMNA CERVICAL</a>` +
        `<a href="https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89&amp;p_p_state=exclusive&amp;_2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89__spage=%2Fportlet_action%2Fpdf%2Fver&amp;_2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89_id=7001&amp;idprestacion=162&amp;flagDescarga=1" target="_new">Descargar Informe TC COLUMNA LUMBAR</a>` +
        `<a href="javascript:window.open('https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=1_WAR_ingradrisinformehtml&amp;p_p_state=exclusive&amp;_1_WAR_ingradrisinformehtml__spage=%2Fportlet_action%2Fprint%2Fstring&amp;_1_WAR_ingradrisinformehtml_a=1&amp;_1_WAR_ingradrisinformehtml_idexamen=7001&amp;_1_WAR_ingradrisinformehtml_idprestacion=162');void(0);">Ver Informe HTML5(BETA) TC COLUMNA LUMBAR</a>` +
        `<a href="javascript:window.open('https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89&amp;_2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89__spage=%2Fportlet_action%2Fexamen%2Fabrirestudio&amp;_2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89_idexamen=7001');void(0);">Visualizador Universitas</a>` +
        `<a href="javascript:window.open('https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=1_WAR_ingradrisinformehtml&amp;_1_WAR_ingradrisinformehtml__spage=%2Fportlet_action%2Fprint%2Fstring&amp;_1_WAR_ingradrisinformehtml_a=3&amp;_1_WAR_ingradrisinformehtml_idexamen=7001&amp;_1_WAR_ingradrisinformehtml_idprestacion=0');void(0);">Visualizador DICOM HTML5</a>`;

      const row = (name: string, mod: string, estado: string, actions: string) =>
        `<tr class="results-row"><td>0</td><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td>` +
        `<td>01/12/2026</td><td>02/12/2026 14:32</td><td>12345678-9</td><td>PACIENTE SINTETICO</td>` +
        `<td>${name}</td><td>${mod}</td><td>12</td><td>${estado}</td><td>${actions}</td></tr>`;

      fetchMock
        .mockResolvedValueOnce(
          new Response(
            `<form><input name="idpaciente" /></form><table>` +
              `${row('Examen', 'CR', 'Por Informar', crActions)}` +
              `${row('TC COLUMNA CERVICAL<br/>TC COLUMNA LUMBAR', 'CT', 'Validado', multiCtActions)}` +
              `</table>`
          )
        )
        .mockResolvedValueOnce(
          new Response(
            Buffer.from(
              '<html><body><div>TOMOGRAF&Iacute;A COMPUTADA DE COLUMNA CERVICAL</div><div>TÉCNICA:</div><div>Adquisición sin contraste e imágenes óseas.</div><div>HALLAZGOS:</div><div>Sin fracturas.</div><div>IMPRESIÓN:</div><div>Estudio cervical normal.</div></body></html>',
              'utf8'
            ),
            { headers: { 'content-type': 'text/html; charset=UTF-8' } }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            Buffer.from(
              '<html><body><div>TOMOGRAF&Iacute;A COMPUTADA DE COLUMNA LUMBAR</div><div>TÉCNICA:</div><div>Adquisición multicorte.</div><div>HALLAZGOS:</div><div>Canal raquídeo dentro de límites normales.</div><div>IMPRESIÓN:</div><div>Rectificación lumbar leve.</div></body></html>',
              'utf8'
            ),
            { headers: { 'content-type': 'text/html; charset=UTF-8' } }
          )
        );

      const searchRes = await get(endpoint, 'rut=12.345.678-9');
      expect(searchRes.status).toBe(200);
      const body = await searchRes.json();
      expect(body.examenes).toHaveLength(3);

      // CR never carries PDF/HTML reports (even though a=2 and a=3 viewer anchors exist)
      const cr = body.examenes[0];
      expect(cr.mod).toBe('CR');
      expect(cr.pdf_url).toBeNull();
      expect(cr.informe_html_url).toBeNull();
      expect(cr.report).toBeNull();
      expect(cr.dicom_url).toContain('abrirestudio');

      // Multi-prestación CT row expands into both CT exams, each with UTF-8 report and PDF URL
      const cervical = body.examenes[1];
      const lumbar = body.examenes[2];
      expect(cervical.nombre_examen).toBe('TC COLUMNA CERVICAL');
      expect(cervical.pdf_url).toContain('idprestacion=161');
      expect(cervical.informe_html_url).toContain('_a=1');
      expect(cervical.report).toMatchObject({
        title: 'TOMOGRAFÍA COMPUTADA DE COLUMNA CERVICAL',
        technique: 'Adquisición sin contraste e imágenes óseas.',
        impression: 'Estudio cervical normal.',
      });

      expect(lumbar.nombre_examen).toBe('TC COLUMNA LUMBAR');
      expect(lumbar.pdf_url).toContain('idprestacion=162');
      expect(lumbar.report).toMatchObject({
        title: 'TOMOGRAFÍA COMPUTADA DE COLUMNA LUMBAR',
        findings: 'Canal raquídeo dentro de límites normales.',
        impression: 'Rectificación lumbar leve.',
      });

      // PDF proxy decodes embedded Base64 PDF from MMRAD's 2026 HTML wrapper
      const rawPdf = Buffer.from('%PDF-1.4\n%synthetic-mmrad-2026-pdf\n%%EOF\n');
      const wrapperHtml =
        `<!DOCTYPE html><html><head><title>Descargando PDF...</title></head><body>` +
        `<script type="text/javascript">/*<![CDATA[*/(function(){var c="${rawPdf.toString('base64')}";var e="report.pdf";var h=atob(c);})();/*]]>*/</script>` +
        `</body></html>`;
      fetchMock.mockResolvedValueOnce(
        new Response(wrapperHtml, { headers: { 'content-type': 'text/html; charset=UTF-8' } })
      );

      const pdfRes = await get(
        endpoint,
        new URLSearchParams({ action: 'pdf', link: lumbar.pdf_url }).toString()
      );
      expect(pdfRes.status).toBe(200);
      expect(pdfRes.headers.get('content-type')).toBe('application/pdf');
      expect(Buffer.from(await pdfRes.arrayBuffer())).toEqual(rawPdf);
    });
  });
});

describe('MMRAD report links and legacy receipts', () => {
  const {
    examKey,
    parseExamRowsFromHTML,
  } = require('../../../functions/lib/mmrad/mmradSearchHtml.js');
  const {
    searchMistypedCheckDigitExams,
  } = require('../../../functions/lib/mmrad/mmradRutSupport.js');

  const row = (actions: string) =>
    '<tr><td>0</td><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td>' +
    '<td>01/12/2026</td><td>02/12/2026</td><td>12345678-9</td><td>PACIENTE SINTETICO</td>' +
    '<td>TC TORAX</td><td>CT</td><td>12</td><td>Validado</td><td>' +
    actions +
    '</td></tr>';
  const pdf = (id: number) =>
    '<a href="/group/hhangaroa/examenes?_spage=%2Fportlet_action%2Fpdf%2Fver&amp;idprestacion=' +
    id +
    '">Descargar Informe TC TORAX</a>';
  const html = (id: number) =>
    '<a href="/ingrad-ris-informehtml/UtilServlet?a=1&amp;idprestacion=' +
    id +
    '">Ver Informe TC TORAX</a>';

  it('keeps PDFs and HTML reports paired by prestación when labels coincide and links are interleaved', () => {
    const exams = parseExamRowsFromHTML(row(pdf(101) + html(202) + pdf(202) + html(101)));
    expect(exams).toHaveLength(2);
    expect(exams[0].exam).toMatchObject({
      pdf_url: expect.stringContaining('idprestacion=101'),
      informe_html_url: expect.stringContaining('idprestacion=101'),
    });
    expect(exams[1].exam).toMatchObject({
      pdf_url: expect.stringContaining('idprestacion=202'),
      informe_html_url: expect.stringContaining('idprestacion=202'),
    });
  });

  it('associates a single matching legacy PDF without idprestacion and retains the identified report', () => {
    const legacyPdf = '<a href="/informePDF?idexamen=5001">Descargar Informe TC TORAX</a>';
    const exams = parseExamRowsFromHTML(row(legacyPdf + html(101) + html(101)));
    expect(exams).toHaveLength(1);
    expect(exams[0].exam).toMatchObject({
      pdf_url: 'https://ris.mmrad.cl/informePDF?idexamen=5001',
      informe_html_url: expect.stringContaining('idprestacion=101'),
    });
  });

  it('retains both HTML-only prestaciones and deduplicates repeated rows in a check-digit search', async () => {
    const parsed = parseExamRowsFromHTML(row(html(101) + html(202) + html(101)));
    const result = await searchMistypedCheckDigitExams({
      rut: '12345678-5',
      patientName: 'PACIENTE SINTETICO',
      search: async (rut: string) => (rut === '12345678-9' ? [...parsed, ...parsed] : []),
      key: examKey,
    });

    expect(result.exams).toEqual([
      expect.objectContaining({
        pdf_url: null,
        informe_html_url: expect.stringContaining('idprestacion=101'),
      }),
      expect.objectContaining({
        pdf_url: null,
        informe_html_url: expect.stringContaining('idprestacion=202'),
      }),
    ]);
  });

  it('uses the onclick destination of a legacy portal receipt when href is a placeholder', () => {
    const receipt = `<a href="#" onclick="window.open('/group/hhangaroa/comprobante?id=123');return false">Comprobante Portal Web paciente</a>`;
    const [entry] = parseExamRowsFromHTML(row(receipt));

    expect(entry.exam.portal_web_receipt_url).toBe(
      'https://ris.mmrad.cl/group/hhangaroa/comprobante?id=123'
    );
  });
});
