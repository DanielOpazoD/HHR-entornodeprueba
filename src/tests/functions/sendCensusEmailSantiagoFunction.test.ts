import { censusMonthBlockReason } from '@/shared/census/censusMonthCoverage';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveCensusEmailBlockReason } from '@/shared/census/censusEmailPreflightPolicy';
import { resolveUpcEmailBlockReason } from '@/shared/census/upcEvaluationPolicy';

const require = createRequire(import.meta.url);
const requireFromFunctions = createRequire(require.resolve('firebase-functions/v2/https'));
const express = requireFromFunctions('express');
const {
  createSendCensusEmailSantiagoFunction,
  ensurePinInEmailBody,
} = require('../../../functions/lib/census/sendCensusEmailSantiagoFunction.js');
const { buildRawMimeMessage } = require('../../../functions/lib/mail/gmailRestClient.js');

const ORIGIN = 'https://hhr-hospitalizados.app';

const createRuntimeMock = (overrides: Record<string, unknown> = {}) => ({
  resolveUpcEmailBlockReason,
  resolveCensusEmailBlockReason,
  censusMonthBlockReason,
  CensusEmailRequestPayloadSchema: {
    safeParse: vi.fn((input: unknown) => ({ success: true, data: input })),
  },
  CensusEmailResponseSchema: {
    parse: vi.fn((input: unknown) => input),
  },
  buildCensusMasterBuffer: vi.fn(async () => Buffer.from('PK\x03\x04' + 'x'.repeat(2048))),
  buildCensusWorkbookPlan: vi.fn(({ monthRecords }: { monthRecords: unknown[] }) => ({
    records: monthRecords,
    sheetDescriptors: undefined,
  })),
  normalizeFirestoreDailyRecordDoc: vi.fn((data: Record<string, unknown>, id: string) => ({
    ...data,
    date: id,
  })),
  getCensusMasterFilename: vi.fn((date: string) => `Censo diario HHR ${date}.xlsx`),
  reserveCensusEmailDiagnoses: vi.fn((record: unknown) => record),
  generateCensusPassword: vi.fn(() => '123456'),
  validateExcelBuffer: vi.fn(() => ({ valid: true })),
  validateExcelFilename: vi.fn(() => ({ valid: true })),
  MIN_EXCEL_SIZE: 100,
  CENSUS_DEFAULT_RECIPIENTS: ['default@hospitalhangaroa.cl'],
  buildCensusEmailSubject: vi.fn((date: string) => `Censo diario ${date}`),
  buildCensusEmailBody: vi.fn(() => 'Cuerpo por defecto\n\nSaludos cordiales,'),
  ...overrides,
});

const createMockFirestore = ({
  dailyRecords = [
    {
      id: '2026-05-01',
      data: {
        date: '2026-05-01',
        beds: { H1C1: { patientName: 'Real Uno', specialty: 'Medicina Interna' } },
      },
    },
  ],
  recipientLists = [] as string[][],
}: {
  dailyRecords?: Array<{ id: string; data: Record<string, unknown> }>;
  recipientLists?: string[][];
} = {}) => ({
  collection: (name: string) => {
    if (name === 'emailRecipientLists') {
      return {
        limit: () => ({
          get: vi.fn(async () => ({
            forEach: (cb: (doc: { data: () => { recipients: string[] } }) => void) => {
              recipientLists.forEach(recipients => cb({ data: () => ({ recipients }) }));
            },
          })),
        }),
      };
    }
    if (name === 'hospitals') {
      return {
        doc: () => ({
          collection: (sub: string) => {
            if (sub !== 'dailyRecords') throw new Error(`Unexpected subcollection ${sub}`);
            let start = '';
            let end = '9999-99-99';
            const query = {
              where: (_field: string, op: string, value: string) => {
                if (op === '>=') start = value;
                if (op === '<=') end = value;
                return query;
              },
              get: vi.fn(async () => {
                const matched = dailyRecords.filter(entry => entry.id >= start && entry.id <= end);
                return {
                  forEach: (
                    cb: (doc: { id: string; data: () => Record<string, unknown> }) => void
                  ) => matched.forEach(entry => cb({ id: entry.id, data: () => entry.data })),
                };
              }),
            };
            return query;
          },
        }),
      };
    }
    throw new Error(`Unexpected collection ${name}`);
  },
});

const createDeps = (overrides: Record<string, unknown> = {}) => ({
  verifyIdToken: vi.fn(async (token: string) => {
    if (token !== 'valid-token') throw new Error('invalid');
    return { uid: 'uid-nurse', sub: 'uid-nurse', email: 'nurse@hospital.cl' };
  }),
  resolveRoleForEmail: vi.fn(async () => 'nurse_hospital'),
  firestore: createMockFirestore(),
  sendGmail: vi.fn(async () => ({ id: 'gmail-msg-1' })),
  loadRuntime: vi.fn(() => createRuntimeMock()),
  encryptWorkbook: vi.fn(async (buf: Buffer) => buf),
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
      limit: '1mb',
      verify: (req: { rawBody?: Buffer }, _res: unknown, buffer: Buffer) => {
        req.rawBody = buffer;
      },
    })
  );
  app.use(createSendCensusEmailSantiagoFunction(deps));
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

const post = (
  endpoint: string,
  body: unknown,
  { origin = ORIGIN, authorization = 'Bearer valid-token', method = 'POST' } = {}
) =>
  fetch(endpoint, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(origin ? { Origin: origin } : {}),
      ...(authorization ? { Authorization: authorization } : {}),
    },
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(10_000),
  });

describe('sendCensusEmailSantiago: census master Excel email in Santiago Gen 2', () => {
  beforeEach(() => {
    vi.stubEnv('GCLOUD_PROJECT', 'demo-hhr-mail');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('declares a Santiago Gen 2 HTTP endpoint with Gmail secrets and public invoker', () => {
    expect(createSendCensusEmailSantiagoFunction(createDeps()).__endpoint).toMatchObject({
      platform: 'gcfv2',
      region: ['southamerica-west1'],
      serviceAccountEmail: 'demo-hhr-mail@appspot.gserviceaccount.com',
      secretEnvironmentVariables: [
        { key: 'GMAIL_CLIENT_ID' },
        { key: 'GMAIL_CLIENT_SECRET' },
        { key: 'GMAIL_REFRESH_TOKEN' },
      ],
      availableMemoryMb: 1024,
      timeoutSeconds: 120,
      maxInstances: 10,
      minInstances: 0,
      httpsTrigger: { invoker: ['public'] },
    });
  });

  it('enforces CORS, POST-only method, Bearer auth, admin/nurse role and rate limits without loading Excel runtime early', async () => {
    const loadRuntime = vi.fn(() => createRuntimeMock());
    await withFunction(createDeps({ loadRuntime }), async endpoint => {
      const preflight = await fetch(endpoint, {
        method: 'OPTIONS',
        headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'POST' },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-allow-origin')).toBe(ORIGIN);

      expect((await post(endpoint, {}, { origin: 'https://evil.example' })).status).toBe(403);
      expect((await post(endpoint, {}, { method: 'GET' })).status).toBe(405);
      expect((await post(endpoint, {}, { authorization: '' })).status).toBe(401);
      expect((await post(endpoint, {}, { authorization: 'Bearer forged' })).status).toBe(401);
    });
    expect(loadRuntime).not.toHaveBeenCalled();

    const forbidden = createDeps({ resolveRoleForEmail: vi.fn(async () => 'doctor_urgency') });
    await withFunction(forbidden, async endpoint => {
      expect((await post(endpoint, {})).status).toBe(403);
    });
    expect(forbidden.loadRuntime).not.toHaveBeenCalled();

    const limited = createDeps({ isRateLimited: vi.fn(() => true) });
    await withFunction(limited, async endpoint => {
      const res = await post(endpoint, {});
      expect(res.status).toBe(429);
      expect(res.headers.get('retry-after')).toBe('60');
    });
  });

  it.each([
    ['R1', { R1: { patientName: 'Ingreso nuevo' } }],
    ['NEO1 (cuna clínica)', { NEO1: { clinicalCrib: { patientName: 'Cuna nueva' } } }],
  ] as const)('blocks pending UPC in %s before creating the workbook', async (bed, beds) => {
    const date = '2026-05-02';
    const runtime = createRuntimeMock();
    const deps = createDeps({
      loadRuntime: () => runtime,
      firestore: createMockFirestore({ dailyRecords: [{ id: date, data: { date, beds } }] }),
    });
    await withFunction(deps, async endpoint => {
      const response = await post(endpoint, { date, recipients: ['prueba@hospitalhangaroa.cl'] });
      expect(response.status).toBe(409);
      expect(await response.text()).toContain(bed);
      expect(runtime.buildCensusWorkbookPlan).not.toHaveBeenCalled();
      expect(runtime.buildCensusMasterBuffer).not.toHaveBeenCalled();
      expect(deps.sendGmail).not.toHaveBeenCalled();
    });
  });

  it('refuses a missing day in the official month before generating any workbook', async () => {
    const date = '2026-05-03';
    const runtime = createRuntimeMock();
    const deps = createDeps({
      loadRuntime: () => runtime,
      firestore: createMockFirestore({
        dailyRecords: ['2026-05-01', date].map(id => ({ id, data: { date: id, beds: {} } })),
      }),
    });
    await withFunction(deps, async endpoint => {
      const response = await post(endpoint, { date, recipients: ['test@hospitalhangaroa.cl'] });
      expect(response.status).toBe(409);
      expect(await response.text()).toContain('02-05-2026');
      expect(runtime.buildCensusMasterBuffer).not.toHaveBeenCalled();
      expect(deps.sendGmail).not.toHaveBeenCalled();
    });
  });

  it('checks only the requested day and accepts its signed evaluation', async () => {
    const date = '2026-05-02';
    const patient = { patientName: 'Prueba', specialty: 'Medicina Interna' };
    const upcChecklist = {
      evaluatedAt: '2026-05-02T12:00:00Z',
      evaluatedForDate: date,
      evaluatedBedId: 'R1',
      evaluatedBy: { uid: 'test', displayName: 'Prueba' },
      signatureSource: 'session',
    };
    const deps = createDeps({
      firestore: createMockFirestore({
        dailyRecords: [
          { id: '2026-05-01', data: { beds: { R1: patient } } },
          { id: date, data: { beds: { R1: { ...patient, upcChecklist } } } },
        ],
      }),
    });
    await withFunction(deps, async endpoint => {
      const response = await post(endpoint, { date, recipients: ['prueba@hospitalhangaroa.cl'] });
      expect(response.status).toBe(200);
      expect(deps.sendGmail).toHaveBeenCalledOnce();
    });
  });

  it('blocks missing medical specialty (except cribs) and incomplete transfers with HTTP 409', async () => {
    const date = '2026-05-01';
    const runtime = createRuntimeMock();

    // Missing specialty on regular bed blocks with 409
    const missingSpecDeps = createDeps({
      loadRuntime: () => runtime,
      firestore: createMockFirestore({
        dailyRecords: [{ id: date, data: { date, beds: { H1C1: { patientName: 'Sin Esp' } } } }],
      }),
    });
    await withFunction(missingSpecDeps, async endpoint => {
      const res = await post(endpoint, { date, recipients: ['prueba@hospitalhangaroa.cl'] });
      expect(res.status).toBe(409);
      expect(await res.text()).toContain('especialidad médica');
      expect(missingSpecDeps.sendGmail).not.toHaveBeenCalled();
    });

    // Crib (bedMode: 'Cuna') without specialty is allowed (always Pediatrics)
    const cribDeps = createDeps({
      firestore: createMockFirestore({
        dailyRecords: [
          {
            id: date,
            data: { date, beds: { H1C1: { patientName: 'RN Cuna', bedMode: 'Cuna' } } },
          },
        ],
      }),
    });
    await withFunction(cribDeps, async endpoint => {
      const res = await post(endpoint, { date, recipients: ['prueba@hospitalhangaroa.cl'] });
      expect(res.status).toBe(200);
      expect(cribDeps.sendGmail).toHaveBeenCalledOnce();
    });

    // Incomplete transfer blocks with 409
    const transferDeps = createDeps({
      loadRuntime: () => runtime,
      firestore: createMockFirestore({
        dailyRecords: [
          {
            id: date,
            data: {
              date,
              beds: {},
              transfers: [
                {
                  id: 'tr-1',
                  bedId: 'H1C1',
                  bedName: 'H1C1',
                  patientName: 'Paciente Traslado',
                  time: '',
                  evacuationMethod: 'Avión comercial',
                  receivingCenter: 'Hospital del Salvador',
                  transferEscort: '',
                },
              ],
            },
          },
        ],
      }),
    });
    await withFunction(transferDeps, async endpoint => {
      const res = await post(endpoint, { date, recipients: ['prueba@hospitalhangaroa.cl'] });
      expect(res.status).toBe(409);
      expect(await res.text()).toContain('traslados');
      expect(transferDeps.sendGmail).not.toHaveBeenCalled();
    });
  });

  it('reads authoritative month records from Firestore, ignores client records, redacts diagnoses, encrypts and sends Gmail attachment', async () => {
    const runtime = createRuntimeMock();
    const sendGmail = vi.fn(async () => ({ id: 'gmail-999' }));
    const encryptWorkbook = vi.fn(async (buf: Buffer) => buf);
    const deps = createDeps({
      firestore: createMockFirestore({
        dailyRecords: [
          {
            id: '2026-05-02',
            data: {
              date: '2026-05-02',
              beds: { H1C1: { patientName: 'Autoritativo Dos', specialty: 'Medicina Interna' } },
            },
          },
          {
            id: '2026-05-01',
            data: {
              date: '2026-05-01',
              beds: { H1C1: { patientName: 'Autoritativo Uno', specialty: 'Medicina Interna' } },
            },
          },
        ],
      }),
      loadRuntime: vi.fn(() => runtime),
      sendGmail,
      encryptWorkbook,
    });

    await withFunction(deps, async endpoint => {
      const shareRejected = await post(endpoint, {
        date: '2026-05-02',
        shareLink: 'https://legacy.example/link',
      });
      expect(shareRejected.status).toBe(400);

      const missingTargetDate = await post(endpoint, {
        date: '2026-05-09',
        recipients: ['jefe@hospitalhangaroa.cl'],
      });
      expect(missingTargetDate.status).toBe(404);

      // Even if a caller injects forged records in the request body, the server ignores them.
      const response = await post(endpoint, {
        date: '2026-05-02',
        records: [{ date: '2026-05-02', beds: { H1C1: { patientName: 'FORGED CLIENT PAYLOAD' } } }],
        recipients: ['jefe@hospitalhangaroa.cl'],
        body: 'Adjunto censo.\n\nSaludos cordiales,',
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        success: true,
        message: 'Correo enviado correctamente.',
        gmailId: 'gmail-999',
        censusDate: '2026-05-02',
        workbookCutoffMs: expect.any(Number),
      });
    });

    expect(runtime.buildCensusWorkbookPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        currentDateString: '2026-05-02',
        monthRecords: [
          expect.objectContaining({
            date: '2026-05-01',
            beds: { H1C1: { patientName: 'Autoritativo Uno', specialty: 'Medicina Interna' } },
          }),
          expect.objectContaining({
            date: '2026-05-02',
            beds: { H1C1: { patientName: 'Autoritativo Dos', specialty: 'Medicina Interna' } },
          }),
        ],
      })
    );
    expect(runtime.reserveCensusEmailDiagnoses).toHaveBeenCalledTimes(2);
    expect(encryptWorkbook).toHaveBeenCalledWith(expect.any(Buffer), '123456');
    expect(sendGmail).toHaveBeenCalledWith(
      expect.objectContaining({
        recipients: ['jefe@hospitalhangaroa.cl'],
        subject: 'Censo diario 2026-05-02',
        body: 'Adjunto censo.\n\nClave Excel: 123456\n\nSaludos cordiales,',
        attachment: expect.objectContaining({
          filename: 'Censo diario HHR 2026-05-02.xlsx',
          contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
      })
    );

    // Fails closed with 503 when Firestore is unavailable
    await withFunction(createDeps({ firestore: null, getFirestore: null }), async endpoint => {
      expect(
        (await post(endpoint, { date: '2026-05-01', recipients: ['jefe@hospitalhangaroa.cl'] }))
          .status
      ).toBe(503);
    });
  });

  it('enforces recipient count <= 25, email syntax, institutional allowlist with admin override, and single-attempt Gmail send', async () => {
    const sendGmail = vi.fn(async () => ({ id: 'gmail-safe' }));
    const savedListFirestore = createMockFirestore({
      recipientLists: [['aprobado@gmail.com']],
    });
    const baseRecords = [{ date: '2026-05-01', beds: {} }];

    await withFunction(createDeps({ sendGmail, firestore: savedListFirestore }), async endpoint => {
      // > 25 recipients rejected with 400
      const tooMany = Array.from({ length: 26 }, (_, i) => `u${i}@hospitalhangaroa.cl`);
      expect(
        (await post(endpoint, { date: '2026-05-01', records: baseRecords, recipients: tooMany }))
          .status
      ).toBe(400);

      // Invalid email syntax rejected with 400
      expect(
        (
          await post(endpoint, {
            date: '2026-05-01',
            records: baseRecords,
            recipients: ['not-an-email'],
          })
        ).status
      ).toBe(400);

      // Non-admin sending to unlisted external address rejected with 403
      expect(
        (
          await post(endpoint, {
            date: '2026-05-01',
            records: baseRecords,
            recipients: ['attacker@evil.example'],
          })
        ).status
      ).toBe(403);

      // Non-admin sending to an address saved in Firestore emailRecipientLists succeeds
      expect(
        (
          await post(endpoint, {
            date: '2026-05-01',
            records: baseRecords,
            recipients: ['aprobado@gmail.com'],
          })
        ).status
      ).toBe(200);
    });
    expect(sendGmail).toHaveBeenCalledTimes(1);
    expect(sendGmail).toHaveBeenCalledWith(
      expect.objectContaining({
        body: 'Cuerpo por defecto\n\nClave Excel: 123456\n\nSaludos cordiales,',
      })
    );

    // Admin override allows external recipients and never retries blindly on Gmail timeout
    const timeoutGmail = vi
      .fn()
      .mockResolvedValueOnce({ id: 'gmail-admin' })
      .mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
    await withFunction(
      createDeps({
        resolveRoleForEmail: vi.fn(async () => 'admin'),
        sendGmail: timeoutGmail,
      }),
      async endpoint => {
        expect(
          (
            await post(endpoint, {
              date: '2026-05-01',
              records: baseRecords,
              recipients: ['externo@audit.example'],
              body: 'Adjunto censo.',
            })
          ).status
        ).toBe(200);
        expect(timeoutGmail).toHaveBeenLastCalledWith(
          expect.objectContaining({
            body: expect.stringContaining('Clave Excel: 123456'),
          })
        );

        expect(
          (
            await post(endpoint, {
              date: '2026-05-01',
              records: baseRecords,
              recipients: ['externo@audit.example'],
            })
          ).status
        ).toBe(500);
      }
    );
    // 1 successful admin call + 1 single-attempt timeout failure (never 3 retries!)
    expect(timeoutGmail).toHaveBeenCalledTimes(2);
  });

  it('replaces pasted keys, including duplicates, and keeps the edited signature', () => {
    expect(
      ensurePinInEmailBody(
        'Hola\r\nClave Excel: anterior\r\nclave excel: otra\r\n━━━\r\nEquipo',
        'nueva'
      )
    ).toBe('Hola\n\nClave Excel: nueva\n\n━━━\r\nEquipo');
  });

  it('builds RFC-2045 multipart/mixed MIME messages with attachment and places PIN before signature', () => {
    expect(ensurePinInEmailBody('Hola\n\nSaludos cordiales,', '9999')).toBe(
      'Hola\n\nClave Excel: 9999\n\nSaludos cordiales,'
    );
    const raw = buildRawMimeMessage({
      from: 'Hospital Hanga Roa <hospitalizados@hospitalhangaroa.cl>',
      recipients: ['jefe@hospital.cl'],
      subject: 'Censo diario',
      body: 'Resumen',
      attachment: {
        filename: 'Censo.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: Buffer.from('excel-bytes'),
      },
    });
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    expect(decoded).toContain('Content-Type: multipart/mixed;');
    expect(decoded).toContain('filename="Censo.xlsx"');
    expect(decoded).toContain(Buffer.from('excel-bytes').toString('base64'));
  });

  it('rejects oversized request bodies above 256 KB with HTTP 413', async () => {
    const deps = createDeps();
    await withFunction(deps, async endpoint => {
      const response = await post(endpoint, {
        date: '2026-05-01',
        recipients: ['jefe@hospitalhangaroa.cl'],
        body: 'x'.repeat(300_000),
      });
      expect(response.status).toBe(413);
    });
    expect(deps.sendGmail).not.toHaveBeenCalled();
  });
});
