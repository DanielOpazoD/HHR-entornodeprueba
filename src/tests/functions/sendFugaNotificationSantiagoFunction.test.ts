import { describe, expect, it, vi } from 'vitest';
import {
  buildFugaNotificationBody,
  createSendFugaNotificationSantiagoHandler,
  resolveFugaRecipients,
} from '../../../functions/lib/fuga/sendFugaNotificationSantiagoFunction';

const createMockRes = () => {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: unknown;
  const res = {
    headersSent: false,
    set(map: Record<string, string>) {
      Object.assign(headers, map);
      return res;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      res.headersSent = true;
      return res;
    },
    end() {
      res.headersSent = true;
      return res;
    },
    get result() {
      return { statusCode, headers, body };
    },
  };
  return res;
};

const createReq = ({
  method = 'POST',
  origin = 'https://hhr-hospitalizados.app',
  authorization = 'Bearer valid-token',
  body,
}: {
  method?: string;
  origin?: string;
  authorization?: string;
  body?: unknown;
} = {}) => ({
  method,
  body,
  rawBody: body ? Buffer.from(JSON.stringify(body)) : Buffer.alloc(0),
  get(name: string) {
    const key = name.toLowerCase();
    if (key === 'origin') return origin;
    if (key === 'authorization') return authorization;
    return '';
  },
});

const validPayload = {
  patientName: 'Paciente Prueba',
  rut: '12.345.678-5',
  diagnosis: 'Observacion clinica',
  bedName: 'R1',
  specialty: 'Medicina',
  recordDate: '2026-04-05',
  time: '14:30',
  automaticMessage: 'Se informa fuga del paciente.',
  recipients: ['jefatura@hhr.cl'],
};

describe('sendFugaNotificationSantiagoFunction', () => {
  it('enforces origin, authentication, nurse/admin role, and admin-only testMode', async () => {
    const sendMailImpl = vi.fn(async () => ({ id: 'msg-1' }));
    const handler = createSendFugaNotificationSantiagoHandler({
      verifyIdToken: vi.fn(async () => ({ uid: 'u1', email: 'nurse@hhr.cl' })),
      resolveRoleForEmail: vi.fn(async () => 'nurse_hospital'),
      sendMailImpl,
    });

    const badOrigin = createMockRes();
    await handler(createReq({ origin: 'https://evil.example', body: validPayload }), badOrigin);
    expect(badOrigin.result.statusCode).toBe(403);

    const noAuth = createMockRes();
    await handler(createReq({ authorization: '', body: validPayload }), noAuth);
    expect(noAuth.result.statusCode).toBe(401);

    const testModeDenied = createMockRes();
    await handler(
      createReq({
        body: { ...validPayload, testMode: true, testRecipient: 'test@hhr.cl' },
      }),
      testModeDenied
    );
    expect(testModeDenied.result.statusCode).toBe(403);
    expect(sendMailImpl).not.toHaveBeenCalled();
  });

  it('sends fuga notification via Gmail REST with formatted date and signature', async () => {
    const sendMailImpl = vi.fn(async () => ({ id: 'gmail-123' }));
    const handler = createSendFugaNotificationSantiagoHandler({
      verifyIdToken: vi.fn(async () => ({ uid: 'u1', email: 'nurse@hhr.cl' })),
      resolveRoleForEmail: vi.fn(async () => 'nurse_hospital'),
      sendMailImpl,
    });

    const res = createMockRes();
    await handler(
      createReq({
        body: {
          ...validPayload,
          nursesSignature: 'EU Maria',
          note: 'Se dio aviso a Carabineros.',
        },
      }),
      res
    );

    expect(res.result.statusCode).toBe(200);
    expect(res.result.body).toEqual({
      success: true,
      message: 'Notificación de fuga enviada correctamente.',
      gmailId: 'gmail-123',
    });
    expect(sendMailImpl).toHaveBeenCalledWith(
      expect.objectContaining({
        recipients: ['jefatura@hhr.cl'],
        subject: 'Notificación de fuga paciente Paciente Prueba - 05-04-2026',
      })
    );
  });

  it('resolves automatic psychiatry recipients from env and formats body cleanly', () => {
    expect(
      resolveFugaRecipients({
        specialty: 'Psiquiatría',
        env: { FUGA_PSYCHIATRY_RECIPIENTS: 'a@hhr.cl; b@hhr.cl' },
      })
    ).toEqual({ mode: 'automatic', recipients: ['a@hhr.cl', 'b@hhr.cl'] });

    expect(
      buildFugaNotificationBody({
        automaticMessage: 'Aviso base',
        nursesSignature: 'EU Ana',
      })
    ).toContain('EU Ana');
  });
});
