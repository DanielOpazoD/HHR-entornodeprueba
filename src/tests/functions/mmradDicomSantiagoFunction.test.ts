import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SYNTHETIC_SERIES_UID,
  SYNTHETIC_STUDY_UID,
  syntheticDicom,
  syntheticSopUid,
} from '../fixtures/syntheticDicom';

const require = createRequire(import.meta.url);
const requireFromFunctions = createRequire(require.resolve('firebase-functions/v2/https'));
const express = requireFromFunctions('express');
const {
  issueInstanceTicket,
  openShareAccess,
  sealShareAccess,
  universitasInstanceRequest,
  validatedWadoServer,
  verifyInstanceTicket,
} = require('../../../functions/lib/mmrad/mmradInstanceAccess.js');
const {
  isUniversitasLink,
  normalizeUniversitasStudy,
  normalizeVendorStudy,
  publicSessionFromRedirect,
  shareCookieFrom,
  sockJsMessages,
  universitasShortLinkFromHtml,
} = require('../../../functions/lib/mmrad/mmradDicomMetadata.js');
const {
  createMmradDicomSantiagoFunction,
} = require('../../../functions/lib/mmrad/mmradDicomSantiagoFunction.js');

// Synthetic session, cookie, user and token; the upstream is always a local mock.
const SESSION = '0123456789abcdef01234567';
const COOKIE = `cc_public_share_${SESSION}=synthetic-cookie-value`;
const SUBJECT = 'synthetic-user';
const ORIGIN = 'https://hhr-hospitalizados.app';
const ORIGINAL = syntheticDicom(0, 1);
const WADO_URL =
  'https://visorammym.mmrad.cl/api/public/wado/HHANGAROA?' +
  new URLSearchParams({
    requestType: 'WADO',
    studyUID: SYNTHETIC_STUDY_UID,
    seriesUID: SYNTHETIC_SERIES_UID,
    objectUID: syntheticSopUid(0),
    contentType: 'application/dicom',
    shareSession: SESSION,
  });

const ticketFor = (patch: Record<string, unknown> = {}, ttlMs = 9 * 60_000) =>
  issueInstanceTicket(
    {
      subject: SUBJECT,
      study: SYNTHETIC_STUDY_UID,
      series: SYNTHETIC_SERIES_UID,
      sop: syntheticSopUid(0),
      server: 'HHANGAROA',
      viewer: 'universitas',
      session: sealShareAccess({ session: SESSION, cookie: COOKIE }),
      ...patch,
    },
    ttlMs
  );

const dependencies = (overrides: Record<string, unknown> = {}) => ({
  verifyIdToken: vi.fn(async (token: string) => {
    if (token !== 'synthetic-id-token') throw new Error('synthetic invalid token');
    return { uid: SUBJECT, sub: SUBJECT, email: ' Clinico@Example.TEST ' };
  }),
  resolveRoleForEmail: vi.fn(async () => 'doctor_urgency'),
  fetchImpl: vi.fn(
    async () =>
      new Response(ORIGINAL, {
        headers: {
          'Content-Type': 'application/dicom',
          'Content-Length': String(ORIGINAL.length),
        },
      })
  ),
  isRateLimited: vi.fn(() => false),
  ...overrides,
});

const withFunction = async (
  deps: ReturnType<typeof dependencies>,
  verify: (endpoint: string) => Promise<void>
) => {
  const app = express();
  // Cloud Functions parses JSON bodies and keeps the raw bytes, as here.
  app.use(
    express.json({
      verify: (req: { rawBody?: Buffer }, _res: unknown, buffer: Buffer) => {
        req.rawBody = buffer;
      },
    })
  );
  app.use(createMmradDicomSantiagoFunction(deps));
  const server = createServer(app);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a bound local port');
    await verify(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
};

const post = (
  endpoint: string,
  body: unknown,
  { origin = ORIGIN, authorization = 'Bearer synthetic-id-token' } = {}
) =>
  fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(origin ? { Origin: origin } : {}),
      ...(authorization ? { Authorization: authorization } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });

describe('mmradDicomSantiago: full MMRAD originals from Santiago', () => {
  beforeEach(() => vi.stubEnv('MMRAD_PASSWORD', 'synthetic-test-secret'));
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('is declared in Santiago with MMRAD secrets, public invoker and room for a 30 MB original', () => {
    vi.stubEnv('GCLOUD_PROJECT', 'demo-hhr-radiology');
    expect(createMmradDicomSantiagoFunction(dependencies()).__endpoint).toMatchObject({
      platform: 'gcfv2',
      region: ['southamerica-west1'],
      serviceAccountEmail: 'demo-hhr-radiology@appspot.gserviceaccount.com',
      secretEnvironmentVariables: [{ key: 'MMRAD_USERNAME' }, { key: 'MMRAD_PASSWORD' }],
      availableMemoryMb: 1024,
      timeoutSeconds: 180,
      maxInstances: 10,
      minInstances: 0,
      httpsTrigger: { invoker: ['public'] },
    });
  });

  it('answers the preflight of HHR origins only', async () => {
    const deps = dependencies();
    await withFunction(deps, async endpoint => {
      const preflight = (origin: string) =>
        fetch(endpoint, {
          method: 'OPTIONS',
          headers: {
            Origin: origin,
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'authorization,content-type',
          },
        });
      for (const origin of [ORIGIN, 'https://testinghhr.netlify.app']) {
        const response = await preflight(origin);
        expect(response.status, origin).toBe(204);
        expect(response.headers.get('access-control-allow-origin')).toBe(origin);
        expect(response.headers.get('access-control-allow-headers')).toMatch(/Authorization/);
      }
      for (const origin of [
        'https://evil.example',
        'https://deploy-preview-1186--testinghhr.netlify.app',
        'https://deploy-preview-1--other-site.netlify.app',
        'https://testinghhr.netlify.app.evil.example',
      ]) {
        const response = await preflight(origin);
        expect(response.status, origin).toBe(403);
        expect(response.headers.get('access-control-allow-origin')).toBeNull();
      }
      vi.stubEnv('HHR_ALLOW_PREVIEW_FUNCTION_ORIGINS', 'true');
      const optedInPreview = await preflight('https://deploy-preview-1186--testinghhr.netlify.app');
      expect(optedInPreview.status).toBe(204);
      expect(optedInPreview.headers.get('access-control-allow-origin')).toBe(
        'https://deploy-preview-1186--testinghhr.netlify.app'
      );
      vi.stubEnv('HHR_ALLOW_PREVIEW_FUNCTION_ORIGINS', '');
      const foreign = await post(
        endpoint,
        { ticket: ticketFor() },
        { origin: 'https://evil.example' }
      );
      expect(foreign.status).toBe(403);
      expect(deps.verifyIdToken).not.toHaveBeenCalled();
      expect(deps.fetchImpl).not.toHaveBeenCalled();
    });
  });

  it('requires a Firebase session whose role may use radiology', async () => {
    await withFunction(dependencies(), async endpoint => {
      expect((await post(endpoint, { ticket: ticketFor() }, { authorization: '' })).status).toBe(
        401
      );
      expect(
        (await post(endpoint, { ticket: ticketFor() }, { authorization: 'Bearer forged' })).status
      ).toBe(401);
    });
    const denied = dependencies({ resolveRoleForEmail: vi.fn(async () => 'unauthorized') });
    await withFunction(denied, async endpoint => {
      expect((await post(endpoint, { ticket: ticketFor() })).status).toBe(403);
      expect(denied.resolveRoleForEmail).toHaveBeenCalledWith('clinico@example.test', {
        auth: { uid: SUBJECT, token: expect.objectContaining({ sub: SUBJECT }) },
      });
    });
    const unavailable = dependencies({
      resolveRoleForEmail: vi.fn(async () => {
        throw new Error('synthetic Firestore outage');
      }),
    });
    await withFunction(unavailable, async endpoint => {
      expect((await post(endpoint, { ticket: ticketFor() })).status).toBe(503);
    });
    const noEmail = dependencies({
      verifyIdToken: vi.fn(async () => ({ uid: SUBJECT, sub: SUBJECT })),
    });
    await withFunction(noEmail, async endpoint => {
      expect((await post(endpoint, { ticket: ticketFor() })).status).toBe(401);
    });
    for (const deps of [denied, unavailable, noEmail])
      expect(deps.fetchImpl).not.toHaveBeenCalled();
  });

  it('returns the full original of a ticket that mmrad-dicom issued, from the fixed viewer host', async () => {
    const deps = dependencies();
    await withFunction(deps, async endpoint => {
      const response = await post(endpoint, { ticket: ticketFor() });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('application/dicom');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('access-control-allow-origin')).toBe(ORIGIN);
      expect(response.headers.get('access-control-expose-headers')).toMatch(/Server-Timing/);
      expect(response.headers.get('server-timing')).toMatch(/^auth;dur=[\d.]+, upstream;dur=/);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(ORIGINAL);
    });
    expect(deps.fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = deps.fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(WADO_URL);
    expect(init).toMatchObject({
      redirect: 'error',
      headers: { Cookie: COOKIE, Accept: 'application/dicom' },
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('refuses tampered, expired, foreign and legacy tickets without asking MMRAD', async () => {
    const deps = dependencies();
    const valid = ticketFor();
    const [payload, signature] = valid.split('.');
    const forged = Buffer.from(signature, 'base64url');
    forged[0] ^= 0x01;
    await withFunction(deps, async endpoint => {
      for (const ticket of [
        `${payload}.${forged.toString('base64url')}`,
        ticketFor({ subject: 'other-user' }),
        ticketFor({ viewer: undefined, session: undefined }),
        'not-a-ticket',
      ]) {
        const response = await post(endpoint, { ticket });
        expect(response.status).toBe(403);
        expect((await response.json()).code).toBeUndefined();
      }
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10 * 60_000);
      const expired = await post(endpoint, { ticket: valid });
      expect(expired.status).toBe(403);
      expect(await expired.json()).toMatchObject({ code: 'ticket-expired' });
      vi.mocked(Date.now).mockRestore();
      for (const body of [{}, [valid], { ticket: 7 }])
        expect((await post(endpoint, body)).status).toBe(400);
    });
    expect(deps.fetchImpl).not.toHaveBeenCalled();
  });

  it('carries at most 30 MB per original, declared or streamed', async () => {
    const declared = dependencies({
      fetchImpl: vi.fn(
        async () => new Response(ORIGINAL, { headers: { 'Content-Length': '31000000' } })
      ),
    });
    await withFunction(declared, async endpoint => {
      const response = await post(endpoint, { ticket: ticketFor() });
      expect(response.status).toBe(413);
      expect(await response.json()).toMatchObject({ code: 'too-large', bytes: 31_000_000 });
    });
    const chunk = new Uint8Array(1_000_000);
    let sent = 0;
    const streamed = dependencies({
      fetchImpl: vi.fn(
        async () =>
          new Response(
            new ReadableStream({
              pull(controller) {
                sent += 1;
                if (sent > 40) controller.close();
                else controller.enqueue(chunk);
              },
            })
          )
      ),
    });
    await withFunction(streamed, async endpoint => {
      const response = await post(endpoint, { ticket: ticketFor() });
      expect(response.status).toBe(413);
      expect(await response.json()).toMatchObject({ code: 'too-large' });
    });
    // The upstream read stops right after the limit instead of draining it.
    expect(sent).toBeLessThanOrEqual(32);
  });

  it('refuses what is not a DICOM original and classifies MMRAD failures for retry', async () => {
    const answers: Array<[() => Promise<Response>, number, string | null]> = [
      [async () => new Response('<html>not dicom</html>'), 422, null],
      [
        async () => new Response('busy', { status: 503, headers: { 'Retry-After': '7' } }),
        503,
        '7',
      ],
      [async () => new Response('slow down', { status: 429 }), 429, null],
      [async () => new Response('missing', { status: 404 }), 422, null],
      [
        async () => {
          throw new TypeError('synthetic network failure');
        },
        502,
        null,
      ],
    ];
    for (const [answer, status, retryAfter] of answers) {
      await withFunction(dependencies({ fetchImpl: vi.fn(answer) }), async endpoint => {
        const response = await post(endpoint, { ticket: ticketFor() });
        expect(response.status).toBe(status);
        expect(response.headers.get('retry-after')).toBe(retryAfter);
        expect(response.headers.get('access-control-allow-origin')).toBe(ORIGIN);
      });
    }
  });

  it('keeps its per-user quota and never echoes tickets, cookies or sessions', async () => {
    const logs = ['log', 'info', 'warn', 'error', 'debug'].map(method =>
      vi.spyOn(console, method as 'log')
    );
    const limited = dependencies({ isRateLimited: vi.fn(() => true) });
    await withFunction(limited, async endpoint => {
      const response = await post(endpoint, { ticket: ticketFor() });
      expect(response.status).toBe(429);
      expect(response.headers.get('retry-after')).toBe('60');
    });
    expect(limited.isRateLimited).toHaveBeenCalledWith(SUBJECT);
    expect(limited.fetchImpl).not.toHaveBeenCalled();
    const failing = dependencies({
      fetchImpl: vi.fn(async () => {
        throw new Error(`synthetic failure for ${COOKIE} ${SESSION}`);
      }),
    });
    await withFunction(failing, async endpoint => {
      const ticket = ticketFor();
      for (const body of [{ ticket }, { ticket: `${ticket}x` }]) {
        const text = await (await post(endpoint, body)).text();
        for (const secret of [ticket, COOKIE, SESSION, SYNTHETIC_STUDY_UID, 'synthetic failure'])
          expect(text).not.toContain(secret);
      }
    });
    for (const spy of logs) expect(spy).not.toHaveBeenCalled();
  });

  it('serves action:metadata for Universitas studies and rejects invalid RUTs or external links', async () => {
    const portletLink =
      'https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=2_WAR_ingradteleradexamenportlet_INSTANCE_Ab12' +
      '&_2_WAR_ingradteleradexamenportlet_INSTANCE_Ab12__spage=%2Fportlet_action%2Fexamen%2Fabrirestudio' +
      '&_2_WAR_ingradteleradexamenportlet_INSTANCE_Ab12_idexamen=123456';
    const manifest = {
      source: 'public',
      wadoRoot: '/api/public/wado',
      serverAE: 'HHANGAROA',
      patient: { id: 'synthetic-internal-id', name: 'PACIENTE PRUEBA', birthDate: '', sex: 'O' },
      study: {
        studyInstanceUid: SYNTHETIC_STUDY_UID,
        accessionNumber: '1',
        date: '20261102',
        description: 'RX TORAX',
      },
      series: [
        {
          seriesInstanceUid: SYNTHETIC_SERIES_UID,
          seriesNumber: 1,
          modality: 'CR',
          description: 'PA',
          instances: [{ sopInstanceUid: syntheticSopUid(0), instanceNumber: 1, numberOfFrames: 1 }],
        },
      ],
      publicSession: SESSION,
    };
    const deps = dependencies({
      loadUniversitas: vi.fn(async () => ({
        access: { session: SESSION, cookie: COOKIE, ttlMs: 9 * 60_000 },
        manifest,
      })),
    });
    await withFunction(deps, async endpoint => {
      const ok = await post(endpoint, {
        action: 'metadata',
        link: portletLink,
        patientId: '11.111.111-1',
        registeredPatientId: '11.111.111-7',
      });
      expect(ok.status).toBe(200);
      const study = await ok.json();
      expect(study.uid).toBe(SYNTHETIC_STUDY_UID);
      expect(study.registeredPatientId).toBe('111111117');
      expect(study.series[0].instances[0].ticket).toMatch(/\./);
      expect(JSON.stringify(study)).not.toContain(SESSION);
      expect(JSON.stringify(study)).not.toContain('synthetic-cookie-value');

      const slice = await post(endpoint, {
        action: 'instance',
        ticket: study.series[0].instances[0].ticket,
      });
      expect(slice.status).toBe(200);
      expect(deps.resolveRoleForEmail).toHaveBeenCalledTimes(1);

      const badRut = await post(endpoint, {
        action: 'metadata',
        link: portletLink,
        patientId: '11.111.111-2',
      });
      expect(badRut.status).toBe(400);

      const badRegistered = await post(endpoint, {
        action: 'metadata',
        link: portletLink,
        patientId: '11.111.111-1',
        registeredPatientId: '22.222.222-2',
      });
      expect(badRegistered.status).toBe(400);

      const externalLink = await post(endpoint, {
        action: 'metadata',
        link: 'https://evil.example/study',
        patientId: '11.111.111-1',
      });
      expect(externalLink.status).toBe(400);
    });
  });

  it('serves action:instance for legacy WADO tickets as well as Universitas tickets', async () => {
    const deps = dependencies();
    const legacyTicket = ticketFor({ viewer: undefined, session: undefined });
    await withFunction(deps, async endpoint => {
      const response = await post(endpoint, { action: 'instance', ticket: legacyTicket });
      expect(response.status).toBe(200);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(ORIGINAL);
    });
    const [url] = deps.fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('https://hhangaroavisor.mmrad.cl:4446/__wado_proxy?');
  });

  it('revalidates radiology role on action:instance once the short TTL cache expires so revoked users lose access promptly', async () => {
    let clockMs = Date.parse('2026-11-02T12:00:00Z');
    const resolveRoleForEmail = vi
      .fn()
      .mockResolvedValueOnce('doctor_urgency')
      .mockResolvedValueOnce('unauthorized');
    const deps = dependencies({
      resolveRoleForEmail,
      now: () => clockMs,
      roleCacheTtlMs: 45_000,
    });
    const sliceTicket = ticketFor();
    await withFunction(deps, async endpoint => {
      expect((await post(endpoint, { action: 'instance', ticket: sliceTicket })).status).toBe(200);
      clockMs += 30_000;
      expect((await post(endpoint, { action: 'instance', ticket: sliceTicket })).status).toBe(200);
      expect(resolveRoleForEmail).toHaveBeenCalledTimes(1);

      clockMs += 20_000;
      expect((await post(endpoint, { action: 'instance', ticket: sliceTicket })).status).toBe(403);
      expect(resolveRoleForEmail).toHaveBeenCalledTimes(2);
    });
    expect(deps.fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('enforces Universitas & vendor WADO policy helpers cleanly', () => {
    const portlet =
      'https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=2_WAR_ingradteleradexamenportlet_INSTANCE_Ab12' +
      '&_2_WAR_ingradteleradexamenportlet_INSTANCE_Ab12__spage=%2Fportlet_action%2Fexamen%2Fabrirestudio' +
      '&_2_WAR_ingradteleradexamenportlet_INSTANCE_Ab12_idexamen=123456';
    expect(isUniversitasLink(portlet)).toBe(true);
    expect(isUniversitasLink(portlet.replace('abrirestudio', 'other'))).toBe(false);
    expect(isUniversitasLink(portlet.replace('https://ris.mmrad.cl', 'https://evil.example'))).toBe(
      false
    );

    const code = 'SyntheticShortLinkCode_0123456789abcdef';
    expect(
      universitasShortLinkFromHtml(
        `<a href="https://visorammym.mmrad.cl/s/${code}">x</a><script>location.replace("https://visorammym.mmrad.cl/s/${code}")</script>`
      )
    ).toBe(code);
    expect(() => universitasShortLinkFromHtml('<p>Sin enlace</p>')).toThrow();
    expect(publicSessionFromRedirect(`http://visorammym.mmrad.cl/?public=${SESSION}`)).toBe(
      SESSION
    );
    expect(() => publicSessionFromRedirect(`https://evil.example/?public=${SESSION}`)).toThrow();
    expect(
      shareCookieFrom([`${COOKIE}; Max-Age=567; Path=/; HttpOnly`, 'other=1'], SESSION)
    ).toEqual({ cookie: COOKIE, ttlMs: 537_000 });
    expect(() => shareCookieFrom([], SESSION)).toThrow();

    const sealed = sealShareAccess({ session: SESSION, cookie: COOKIE });
    expect(sealed).not.toContain(SESSION);
    expect(openShareAccess(sealed)).toEqual({ session: SESSION, cookie: COOKIE });
    const req = universitasInstanceRequest({
      server: 'HHANGAROA',
      study: SYNTHETIC_STUDY_UID,
      series: SYNTHETIC_SERIES_UID,
      sop: syntheticSopUid(0),
      session: sealed,
    });
    expect(req.url).toBe(WADO_URL);
    expect(req.cookie).toBe(COOKIE);

    const wadoInner =
      'http://172.16.20.110:1000/wado/HHANGAROA?' +
      new URLSearchParams({
        requestType: 'WADO',
        studyUID: SYNTHETIC_STUDY_UID,
        seriesUID: SYNTHETIC_SERIES_UID,
        objectUID: syntheticSopUid(0),
        contentType: 'application/dicom',
      });
    const wadouri = `https://hhangaroavisor.mmrad.cl:4446/__wado_proxy?${new URLSearchParams({
      serverId: 'HHANGAROA',
      url: wadoInner,
    })}`;
    expect(
      validatedWadoServer(wadouri, SYNTHETIC_STUDY_UID, SYNTHETIC_SERIES_UID, syntheticSopUid(0))
    ).toBe('HHANGAROA');
    expect(() =>
      validatedWadoServer(
        'https://evil.example/__wado_proxy?serverId=X&url=http://1.2.3.4',
        SYNTHETIC_STUDY_UID,
        SYNTHETIC_SERIES_UID,
        syntheticSopUid(0)
      )
    ).toThrow();

    expect(sockJsMessages('o\na["{\\"msg\\":\\"connected\\"}"]\n')).toEqual([{ msg: 'connected' }]);
    expect(() => sockJsMessages('c[3000,"closed"]')).toThrow();

    const normalizedVendor = normalizeVendorStudy(
      {
        studyInstanceUid: SYNTHETIC_STUDY_UID,
        studyDate: '20261102',
        seriesList: [
          {
            seriesInstanceUid: SYNTHETIC_SERIES_UID,
            seriesNumber: 1,
            modality: 'CR',
            instances: [{ sopInstanceUid: syntheticSopUid(0), instanceNumber: 1, wadouri }],
          },
        ],
      },
      SYNTHETIC_STUDY_UID,
      '11.111.111-1',
      SUBJECT
    );
    expect(
      verifyInstanceTicket(normalizedVendor.series[0].instances[0].ticket, SUBJECT)
    ).toMatchObject({ server: 'HHANGAROA', sop: syntheticSopUid(0) });
    expect(() =>
      normalizeUniversitasStudy(
        { source: 'bridge', wadoRoot: '/api/public/wado', serverAE: 'HHANGAROA', series: [] },
        { session: SESSION, cookie: COOKIE, ttlMs: 60_000 },
        '11.111.111-1',
        SUBJECT
      )
    ).toThrow();
  });

  it('uses verifyIdTokenFast on warm-cache DICOM slices, isolates tokens per session, and escalates after TTL expiry', async () => {
    let clock = 10_000;
    const verifyIdTokenFast = vi.fn(async (token: string) => {
      if (token !== 'synthetic-id-token' && token !== 'revoked-prior-session-token') {
        throw new Error('invalid');
      }
      return { uid: SUBJECT, sub: SUBJECT, email: 'Clinico@Example.TEST' };
    });
    const deps = dependencies({
      verifyIdTokenFast,
      roleCacheTtlMs: 45_000,
      now: () => clock,
    });
    await withFunction(deps, async endpoint => {
      const ticket = ticketFor();
      // First slice (cold cache): fast check verifies signature, misses cache, escalates to full revocation + role check.
      const first = await post(endpoint, { action: 'instance', ticket });
      expect(first.status).toBe(200);
      expect(verifyIdTokenFast).toHaveBeenCalledTimes(1);
      expect(deps.verifyIdToken).toHaveBeenCalledTimes(1);
      expect(deps.resolveRoleForEmail).toHaveBeenCalledTimes(1);

      // Second slice within 45s with the same token: verified locally by verifyIdTokenFast with 0 full revocation RPCs & 0 role reads.
      clock += 10_000;
      const second = await post(endpoint, { action: 'instance', ticket });
      expect(second.status).toBe(200);
      expect(verifyIdTokenFast).toHaveBeenCalledTimes(2);
      expect(deps.verifyIdToken).toHaveBeenCalledTimes(1);
      expect(deps.resolveRoleForEmail).toHaveBeenCalledTimes(1);

      // Different (revoked) token for the same user MUST NOT inherit the warm cache entry.
      const revoked = await post(
        endpoint,
        { action: 'instance', ticket },
        { authorization: 'Bearer revoked-prior-session-token' }
      );
      expect(revoked.status).toBe(401);
      expect(verifyIdTokenFast).toHaveBeenCalledTimes(3);
      expect(deps.verifyIdToken).toHaveBeenCalledTimes(2);
      expect(deps.resolveRoleForEmail).toHaveBeenCalledTimes(1);

      // After 45s TTL expiry: original token escalates back to full verifyIdToken + resolveRoleForEmail.
      clock += 46_000;
      const expired = await post(endpoint, { action: 'instance', ticket });
      expect(expired.status).toBe(200);
      expect(verifyIdTokenFast).toHaveBeenCalledTimes(4);
      expect(deps.verifyIdToken).toHaveBeenCalledTimes(3);
      expect(deps.resolveRoleForEmail).toHaveBeenCalledTimes(2);
    });
  });
});
