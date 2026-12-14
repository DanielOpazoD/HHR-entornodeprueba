import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const {
  createDeviceHandoffHandlers,
  createNursingHandoffDeviceFunctions,
} = require('../../../functions/lib/handoff/nursingHandoffDevice.js');
const { ACCESS, PRIVATE, digest } = require('../../../functions/lib/accounts/accountPolicy.js');

const uid = 'hhrn_synthetic_nurse';
const deviceId = '22222222-2222-4222-8222-222222222222';
const proof = 'a'.repeat(64);
const professionalRun = '11111111-1';
const sourceOrigin = 'chrome-extension://' + 'a'.repeat(32);
const instant = Date.parse('2026-11-21T12:00:00Z');
const context = {
  auth: {
    uid,
    token: {
      hhrAccountVersion: 1,
      auth_time: instant / 1000,
      firebase: { sign_in_provider: 'password' },
    },
  },
};
const account = { status: 'active', role: 'nurse_hospital', hospitalId: 'hanga_roa', version: 1 };
const enrollment = { deviceId, challenge: digest(proof) };
const status = { action: 'status', deviceId, proof, professionalRun };

function fixture() {
  const documents = new Map<string, unknown>([
    [ACCESS + '/' + uid, account],
    [PRIVATE + '/' + uid, { rut: professionalRun }],
  ]);
  const getRead = vi.fn((path: string) => ({ data: () => documents.get(path) }));
  const firestore = {
    doc: (path: string) => ({ path, get: async () => getRead(path) }),
    collection: (name: string) => ({
      doc: (id: string) => ({
        path: name + '/' + id,
        get: async () => getRead(name + '/' + id),
        collection: vi.fn(),
        delete: async () => documents.delete(name + '/' + id),
      }),
    }),
    runTransaction: (write: (transaction: unknown) => unknown) =>
      write({
        get: async (ref: { path: string }) => getRead(ref.path),
        set: (ref: { path: string }, value: unknown) => documents.set(ref.path, value),
        create: (ref: { path: string }, value: unknown) => documents.set(ref.path, value),
      }),
  };
  const getUser = vi.fn(async () => ({
    email: 'nurse@example.invalid',
    emailVerified: true,
    providerData: [{ providerId: 'password', email: 'nurse@example.invalid' }],
    disabled: false,
    tokensValidAfterTime: new Date(instant - 1000).toISOString(),
  }));
  return {
    documents,
    deps: {
      firestore,
      auth: { app: { options: { projectId: 'hhr-pruebas' } }, getUser },
      now: () => instant,
      Timestamp: {},
      FieldValue: {},
    },
  };
}

describe('llave individual de enfermería', () => {
  it.each(['nurse_hospital', 'admin'])(
    'registra la cuenta individual habilitada %s',
    async role => {
      const { documents, deps } = fixture();
      documents.set(ACCESS + '/' + uid, { ...account, role });
      const { register, operate } = createDeviceHandoffHandlers(deps);
      await expect(register(enrollment, {})).rejects.toMatchObject({ code: 'permission-denied' });
      await expect(register(enrollment, context)).resolves.toEqual({ registered: true });
      await expect(register(enrollment, context)).resolves.toEqual({ registered: true });
      const grant = documents.get('hhr_nursing_handoff_devices/' + deviceId);
      expect(grant).toMatchObject({
        uid,
        runHash: digest(professionalRun),
        proofHash: digest(proof),
      });
      expect(JSON.stringify(grant)).not.toContain(proof);
      await expect(
        register({ ...enrollment, challenge: 'b'.repeat(64) }, context)
      ).rejects.toMatchObject({ code: 'failed-precondition' });
      await expect(operate(status)).resolves.toEqual({ authorized: true });

      documents.set(ACCESS + '/' + uid, { ...account, role: 'viewer' });
      await expect(operate(status)).rejects.toMatchObject({ code: 'permission-denied' });
      await expect(
        register(enrollment, { auth: { uid, token: { ...context.auth.token, role: 'admin' } } })
      ).rejects.toMatchObject({ code: 'permission-denied' });
    }
  );

  it('verifica la llave y el RUN y revoca el acceso por cuenta o equipo', async () => {
    const { documents, deps } = fixture();
    const { register, operate } = createDeviceHandoffHandlers(deps);
    await register(enrollment, context);
    await expect(operate({ ...status, professionalRun: '11.111.111-1' })).resolves.toEqual({
      authorized: true,
    });
    const grantRef = 'hhr_nursing_handoff_devices/' + deviceId;
    const grant = documents.get(grantRef) as { authenticatedAt: number };
    documents.set(grantRef, { ...grant, authenticatedAt: undefined });
    await expect(operate(status)).rejects.toMatchObject({ code: 'unauthenticated' });
    documents.set(grantRef, grant);
    for (const attempt of [{ proof: 'b'.repeat(64) }, { professionalRun: '22222222-2' }]) {
      await expect(operate({ ...status, ...attempt })).rejects.toMatchObject({
        code: 'unauthenticated',
      });
    }
    documents.set(ACCESS + '/' + uid, { ...account, version: 2 });
    await expect(operate(status)).rejects.toMatchObject({ code: 'unauthenticated' });
    documents.set(ACCESS + '/' + uid, account);
    await expect(operate({ ...status, action: 'disconnect' })).resolves.toEqual({
      disconnected: true,
    });
    await expect(operate(status)).rejects.toMatchObject({ code: 'unauthenticated' });
  });

  it('asigna un TTL de 30 días al grant y rechaza grants expirados', async () => {
    const { documents, deps } = fixture();
    let currentNow = instant;
    deps.now = () => currentNow;
    const { register, operate } = createDeviceHandoffHandlers(deps);
    await register(enrollment, context);

    const grantRef = 'hhr_nursing_handoff_devices/' + deviceId;
    const grant = documents.get(grantRef) as { issuedAt: number; expiresAt: number };
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    expect(grant.expiresAt).toBe(instant + thirtyDaysMs);

    currentNow = instant + thirtyDaysMs - 1000;
    await expect(operate(status)).resolves.toEqual({ authorized: true });

    currentNow = instant + thirtyDaysMs;
    await expect(operate(status)).rejects.toMatchObject({ code: 'unauthenticated' });

    // Legacy grants without explicit expiresAt also expire 30 days after issuedAt.
    documents.set(grantRef, { ...grant, expiresAt: undefined });
    await expect(operate(status)).rejects.toMatchObject({ code: 'unauthenticated' });
    currentNow = instant + thirtyDaysMs - 1000;
    await expect(operate(status)).resolves.toEqual({ authorized: true });
  });

  it('registra al administrador individual con Google y revoca el acceso si pierde el rol', async () => {
    const { documents, deps } = fixture();
    const { register, operate } = createDeviceHandoffHandlers(deps);
    documents.set(PRIVATE + '/nursingHandoffAdministrator', { runHash: digest(professionalRun) });
    const email = 'daniel.opazo@hospitalhangaroa.cl';
    documents.set('config/roles', { [email]: 'admin' });
    const googleUser = {
      email,
      emailVerified: true,
      providerData: [{ providerId: 'google.com', email }],
      disabled: false,
      tokensValidAfterTime: new Date(instant - 3000).toISOString(),
    };
    deps.auth.getUser.mockResolvedValue(googleUser);
    const admin = {
      auth: {
        uid: 'synthetic-google-admin',
        token: {
          email,
          email_verified: true,
          auth_time: instant / 1000 - 2,
          firebase: { sign_in_provider: 'google.com' },
        },
      },
    };
    for (const token of [
      { ...admin.auth.token, email_verified: false },
      { ...admin.auth.token, firebase: { sign_in_provider: 'password' } },
    ]) {
      await expect(register(enrollment, { auth: { ...admin.auth, token } })).rejects.toMatchObject({
        code: 'permission-denied',
      });
    }
    await expect(register(enrollment, admin)).resolves.toEqual({ registered: true });
    await expect(operate(status)).resolves.toEqual({ authorized: true });
    deps.auth.getUser.mockResolvedValue({
      ...googleUser,
      tokensValidAfterTime: new Date(instant - 2000).toISOString(),
    });
    await expect(operate(status)).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(
      register(enrollment, {
        auth: { ...admin.auth, token: { ...admin.auth.token, auth_time: instant / 1000 } },
      })
    ).rejects.toMatchObject({ code: 'failed-precondition' });
    deps.auth.getUser.mockResolvedValue(googleUser);
    await expect(operate({ ...status, professionalRun: '22222222-2' })).rejects.toMatchObject({
      code: 'unauthenticated',
    });
    documents.set('config/individualAccounts', {
      enabled: true,
      protectedGoogle: { [email]: 'another-synthetic-uid' },
    });
    await expect(operate(status)).rejects.toMatchObject({ code: 'permission-denied' });
    documents.set('config/individualAccounts', {
      enabled: true,
      protectedGoogle: { [email]: admin.auth.uid },
    });
    await expect(operate(status)).resolves.toEqual({ authorized: true });
    documents.delete('config/individualAccounts');
    documents.set('config/roles', { [email]: 'viewer' });
    await expect(operate(status)).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('expone ambos puntos de entrada solo en hhr-pruebas y restringe el origen HTTP', async () => {
    const { deps } = fixture();
    const env = { GCLOUD_PROJECT: 'hhr-pruebas', HHR_NURSING_HANDOFF_DEVICE_ORIGIN: sourceOrigin };
    expect(createNursingHandoffDeviceFunctions(deps, {})).toEqual({});
    expect(createNursingHandoffDeviceFunctions(deps, { ...env, GCLOUD_PROJECT: 'other' })).toEqual(
      {}
    );
    expect(
      createNursingHandoffDeviceFunctions(deps, { ...env, FUNCTIONS_EMULATOR: 'true' })
    ).toEqual({});
    const { nursingHandoffDeviceSantiago, registerNursingHandoffDeviceSantiago } =
      createNursingHandoffDeviceFunctions(deps, env);
    expect(registerNursingHandoffDeviceSantiago).toBeTypeOf('function');
    expect(registerNursingHandoffDeviceSantiago.__endpoint).toMatchObject({
      platform: 'gcfv2',
      region: ['southamerica-west1'],
      callableTrigger: {},
    });
    expect(nursingHandoffDeviceSantiago.__endpoint).toMatchObject({
      platform: 'gcfv2',
      region: ['southamerica-west1'],
      httpsTrigger: { invoker: ['public'] },
    });
    const res = {
      set: vi.fn().mockReturnThis(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
      end: vi.fn(),
    };
    await nursingHandoffDeviceSantiago({ headers: {}, get: () => 'https://other.example' }, res);
    expect(res.status).toHaveBeenLastCalledWith(403);
    await nursingHandoffDeviceSantiago(
      {
        headers: {},
        get: () => sourceOrigin,
        method: 'POST',
        is: () => true,
        body: { data: { action: 'status' } },
      },
      res
    );
    expect(res.json).toHaveBeenLastCalledWith({
      error: expect.objectContaining({ status: 'UNAUTHENTICATED' }),
    });
  });
});

it('protege y combina los informes de cada episodio con la vinculación de enfermería', async () => {
  const { documents, deps } = fixture();
  const { register, operate } = createDeviceHandoffHandlers(deps);
  const read = { ...status, action: 'labs-read', episode: 'a'.repeat(64) };
  const row = ['Sangre', 'Sodio', 'mmol/L'];
  const report = {
    id: 'b'.repeat(64),
    at: instant,
    label: '21-11-2026',
    values: [[...row, '140']],
  };
  const write = { ...read, action: 'labs-sync', reports: [report] };
  await expect(operate(write)).rejects.toMatchObject({ code: 'unauthenticated' });
  await register(enrollment, context);
  await expect(operate(write)).resolves.toMatchObject({ reports: [report] });
  await operate({ ...read, action: 'labs-select', selected: [row] });
  await operate({ ...write, reports: [{ ...report, id: 'c'.repeat(64), at: instant - 1000 }] });
  const result = await operate(write);
  expect(result.reports).toHaveLength(2);
  expect(result.selected).toEqual([row]);
  expect(await operate(read)).toEqual(result);
  expect(await operate({ ...read, episode: 'd'.repeat(64) })).toMatchObject({ reports: [] });
  await expect(
    operate({ ...write, reports: [{ ...report, values: [['bad']] }] })
  ).rejects.toMatchObject({ code: 'invalid-argument' });
  await expect(operate({ ...read, professionalRun: '22222222-2' })).rejects.toMatchObject({
    code: 'unauthenticated',
  });
  documents.set(PRIVATE + '/' + uid, { rut: '22222222-2' });
  await expect(operate(read)).rejects.toMatchObject({ code: 'unauthenticated' });
  documents.set(ACCESS + '/' + uid, { ...account, status: 'disabled' });
  await expect(operate(write)).rejects.toMatchObject({ code: 'permission-denied' });
});

it('permite diez variables del episodio y conserva la selección si se rechaza un cambio', async () => {
  const { deps } = fixture();
  const { register, operate } = createDeviceHandoffHandlers(deps);
  await register(enrollment, context);
  const episode = 'a'.repeat(64);
  const selected = Array.from({ length: 10 }, (_, i) => ['Panel', 'Variable ' + i, 'u']);
  const extra = ['Panel', 'Extra', 'u'];
  const report = {
    id: 'b'.repeat(64),
    at: instant,
    label: '21-11-2026',
    values: [...selected, extra].map(row => [...row, '1']),
  };
  await operate({ ...status, episode, action: 'labs-sync', reports: [report] });
  const select = { ...status, episode, action: 'labs-select' };
  await expect(operate({ ...select, selected })).resolves.toMatchObject({ selected });
  await expect(operate({ ...select, selected: [...selected, extra] })).rejects.toMatchObject({
    code: 'invalid-argument',
  });
  await expect(
    operate({ ...select, selected: [...selected.slice(1), ['Panel', 'Ausente', 'u']] })
  ).rejects.toMatchObject({ code: 'invalid-argument' });
  await expect(operate({ ...status, episode, action: 'labs-read' })).resolves.toMatchObject({
    selected,
  });
});

describe('Syslab remoto por equipo registrado', () => {
  const start = {
    ...status,
    action: 'labs-remote-start',
    patientRun: '22222222-2',
    admission: '2026-01-07',
    episode: 'e'.repeat(64),
  };
  const jobId = '55555555-5555-4555-8555-555555555555';
  const poll = { ...status, action: 'labs-remote-poll', episode: start.episode, jobId, offset: 0 };
  const link = 'hhr-syslab-remote://report/example';
  const exam = { id: '12', date: '31/12/2025', time: '9:10:02' };
  const job = { id: jobId, kind: 'details', total: 1, status: 'queued', completed: 0 };
  const result = (value: object) => Response.json({ success: true, ...value });
  const setup = () => {
    const { deps, documents } = fixture();
    const fetchImpl = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
    const labBridge = {
      config: () => ({ baseUrl: 'https://bridge.invalid', token: 'synthetic' }),
      fetchImpl,
    };
    return { documents, fetchImpl, ...createDeviceHandoffHandlers({ ...deps, labBridge }) };
  };

  const list = { ...start, action: 'labs-remote-list' };
  const pdf = {
    ...start,
    action: 'labs-remote-pdf',
    examId: exam.id,
    date: exam.date,
    time: exam.time,
  };
  const bytes = '%PDF-1.7\nsynthetic\n%%EOF';
  const documentResponse = (body = bytes) =>
    new Response(body, { headers: { 'Content-Type': 'application/pdf' } });

  it('entrega solo metadatos en el listado y resuelve el PDF exacto con un enlace nuevo', async () => {
    const { register, operate, fetchImpl } = setup();
    await register(enrollment, context);
    const names = ['Hemograma', 'Creatinina'];
    fetchImpl.mockResolvedValueOnce(
      result({
        data: [
          { ...exam, exams: names, origin: 'Laboratorio', link, patientName: 'Prueba' },
          { ...exam, id: '10', date: '30/12/2025', link: link + '2' },
        ],
      })
    );
    expect(await operate(list)).toEqual({
      exams: [{ ...exam, exams: names, origin: 'Laboratorio' }],
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    fetchImpl
      .mockResolvedValueOnce(
        result({
          data: [
            { ...exam, id: '13', link },
            { ...exam, link: link + 'fresh' },
          ],
        })
      )
      .mockResolvedValueOnce(documentResponse());
    expect(await operate({ ...pdf, link: 'https://ignored.invalid' })).toEqual({
      ...exam,
      pdfBase64: Buffer.from(bytes).toString('base64'),
    });
    expect(fetchImpl.mock.calls.map(([url]: [string, RequestInit]) => url)).toEqual([
      'https://bridge.invalid/api/exams?rut=22222222',
      'https://bridge.invalid/api/exams?rut=22222222',
      'https://bridge.invalid/api/exams/pdf?link=' + encodeURIComponent(link + 'fresh'),
    ]);
  });

  it('rechaza una orden ausente, repetida, modificada o fuera de ventana antes de descargar', async () => {
    const { register, operate, fetchImpl } = setup();
    await register(enrollment, context);
    await expect(operate({ ...pdf, examId: '../12' })).rejects.toMatchObject({
      code: 'invalid-argument',
    });
    const row = { ...exam, link };
    for (const data of [
      [],
      [row, row],
      [{ ...row, id: '9' }],
      [{ ...row, time: '9:10:01' }],
      [{ ...row, date: '01/01/2026' }],
      [{ ...row, date: '30/12/2025' }],
    ]) {
      fetchImpl.mockResolvedValueOnce(result({ data }));
      await expect(operate(pdf)).rejects.toMatchObject({ code: 'unavailable' });
    }
    expect(fetchImpl).toHaveBeenCalledTimes(6);
  });

  it('no devuelve HTML, un documento incompleto, sobredimensionado o un error privado del puente', async () => {
    const { register, operate, fetchImpl } = setup();
    await register(enrollment, context);
    for (const response of [
      new Response(bytes),
      documentResponse('html'),
      documentResponse('%PDF-1.7'),
      new Response('sensitive', { status: 403 }),
      new Response(bytes, {
        headers: { 'Content-Type': 'application/pdf', 'Content-Length': '4500000' },
      }),
    ]) {
      fetchImpl
        .mockResolvedValueOnce(result({ data: [{ ...exam, link }] }))
        .mockResolvedValueOnce(response);
      await expect(operate(pdf)).rejects.toMatchObject({
        code: 'unavailable',
        message: 'El puente de laboratorio no respondió.',
      });
    }
  });

  it('confirma el vínculo antes y después de leer la lista y el PDF', async () => {
    for (const request of [list, pdf]) {
      const { register, operate, fetchImpl, documents } = setup();
      await expect(operate(request)).rejects.toMatchObject({ code: 'unauthenticated' });
      expect(fetchImpl).not.toHaveBeenCalled();
      await register(enrollment, context);
      const orders = () => result({ data: [{ ...exam, link }] });
      if (request === pdf) fetchImpl.mockResolvedValueOnce(orders());
      fetchImpl.mockImplementationOnce(async () => {
        documents.set(ACCESS + '/' + uid, { ...account, status: 'disabled' });
        return request === pdf ? documentResponse() : orders();
      });
      await expect(operate(request)).rejects.toMatchObject({ code: 'permission-denied' });
    }
  });

  it('usa el puente de HHR, limita la ventana y conserva los enlaces y la credencial en el servidor', async () => {
    const { register, operate, fetchImpl } = setup();
    await register(enrollment, context);
    fetchImpl
      .mockResolvedValueOnce(
        result({
          data: [
            { ...exam, link, patientName: 'Prueba' },
            { id: '11', date: '30/12/2025', link: link + '2' },
          ],
        })
      )
      .mockResolvedValueOnce(result({ job }));
    expect(await operate({ ...start, links: ['https://ignored.invalid'] })).toEqual({
      jobId,
      exams: [exam],
    });
    expect(fetchImpl.mock.calls[0][0]).toBe('https://bridge.invalid/api/exams?rut=22222222');
    const [url, init] = fetchImpl.mock.calls[1];
    expect(url).toBe('https://bridge.invalid/api/jobs/details');
    expect(JSON.parse(String(init.body))).toEqual({ links: [link] });
    expect(init).toMatchObject({
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: 'Bearer synthetic',
        'X-HHR-Lab-Owner': expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    });
    expect(JSON.stringify(fetchImpl.mock.calls)).not.toContain(proof);
    fetchImpl
      .mockResolvedValueOnce(result({ job }))
      .mockResolvedValueOnce(result({ job: { ...job, status: 'completed', completed: 1 } }))
      .mockResolvedValueOnce(result({ data: [], omittedIndices: [0], nextOffset: null }));
    expect(await operate(poll)).toEqual({ pending: true });
    expect(await operate(poll)).toEqual({
      jobId,
      total: 1,
      rows: [],
      omittedIndices: [0],
      nextOffset: null,
    });
    expect(fetchImpl.mock.calls[4][0]).toBe(
      'https://bridge.invalid/api/jobs/' + jobId + '/result?offset=0'
    );
    expect(fetchImpl.mock.calls[4][1].headers).toEqual(init.headers);
    fetchImpl.mockResolvedValueOnce(Response.json({}, { status: 404 }));
    await expect(operate({ ...poll, episode: 'd'.repeat(64) })).rejects.toMatchObject({
      code: 'unavailable',
    });
    expect(fetchImpl.mock.calls[5][1].headers).not.toEqual(init.headers);
  });

  it('vuelve a comprobar cuenta, vínculo y RUN al consultar la cola', async () => {
    const { register, operate, documents, fetchImpl } = setup();
    await expect(operate(start)).rejects.toMatchObject({ code: 'unauthenticated' });
    await register(enrollment, context);
    for (const data of [
      { ...start, patientRun: '22222222-9' },
      { ...start, admission: '2026-02-30' },
      { ...poll, jobId: '../census' },
      { ...poll, offset: -1 },
    ]) {
      await expect(operate(data)).rejects.toMatchObject({ code: 'invalid-argument' });
    }
    documents.set(PRIVATE + '/' + uid, { rut: '22222222-2' });
    await expect(operate(poll)).rejects.toMatchObject({ code: 'unauthenticated' });
    documents.set(ACCESS + '/' + uid, { ...account, status: 'disabled' });
    await expect(operate(start)).rejects.toMatchObject({ code: 'permission-denied' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('no consulta enlaces abiertos ni entrega resultados parciales o errores del puente', async () => {
    const { register, operate, fetchImpl } = setup();
    await register(enrollment, context);
    fetchImpl
      .mockResolvedValueOnce(result({ data: [{ ...exam, link: 'https://other.invalid' }] }))
      .mockResolvedValueOnce(result({ job: { ...job, status: 'partial' } }))
      .mockRejectedValueOnce(new Error('private upstream URL'));
    for (const query of [start, poll, start]) {
      await expect(operate(query)).rejects.toMatchObject({
        code: 'unavailable',
        message: 'El puente de laboratorio no respondió.',
      });
    }
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
});

describe('TAC de MMRAD en el editor de Eloísa', () => {
  const request = {
    ...status,
    action: 'mmrad-list',
    patientRun: '22222222-2',
    admission: '2026-11-20',
    episode: 'd'.repeat(64),
  };
  const exam = {
    mod: 'TC',
    nombre_examen: 'TAC sintético',
    fecha_examen: '13/11/2026 12:30',
    informe_html_url: 'https://ris.mmrad.cl/html?idprestacion=55',
    pdf_url: 'https://ris.mmrad.cl/pdf?idprestacion=55',
  };
  const row = { patientId: '22.222.222-2', exam };
  const report = { findings: 'Prueba de texto.', impression: 'Conclusión de prueba.' };
  const setup = () => {
    const { deps, documents } = fixture();
    const search = vi.fn(async () => [
      row,
      { ...row, exam: { ...exam, mod: 'DX' } },
      { ...row, exam: { ...exam, fecha_examen: '12/11/2026' } },
    ]);
    const pdf = vi.fn(async () => ({ ok: true, buffer: Buffer.from('%PDF-test') }));
    const mmrad = {
      session: (work: (login: object) => unknown) =>
        work({ cookies: 'mock', searchActionUrl: 'mock' }),
      search,
      pdf,
      hydrate: async () => [{ report }],
    };
    return { documents, search, pdf, ...createDeviceHandoffHandlers({ ...deps, mmrad }) };
  };
  it('entrega solo TAC del RUN comprobado y resuelve el texto y PDF sin aceptar enlaces del cliente', async () => {
    const { register, operate, search, pdf } = setup();
    await expect(operate(request)).rejects.toBeDefined();
    expect(search).not.toHaveBeenCalled();
    await register(enrollment, context);
    const { studies } = await operate(request);
    expect(studies).toEqual([
      {
        id: expect.stringMatching(/^[a-f0-9]{64}$/),
        name: exam.nombre_examen,
        date: '13-11-2026 12:30',
        pdf: true,
        text: true,
      },
    ]);
    expect(search).toHaveBeenCalledWith('22222222-2', 'mock', 'mock', '2026-11-13');
    const examId = studies[0].id;
    await expect(operate({ ...request, examId, action: 'mmrad-text' })).resolves.toEqual({
      examId,
      report,
    });
    const open = { ...request, examId, action: 'mmrad-pdf', link: 'https://ignored.invalid' };
    await expect(operate({ ...open, episode: 'a'.repeat(64) })).rejects.toMatchObject({
      code: 'invalid-argument',
    });
    search.mockResolvedValueOnce([{ ...row, patientId: '11111111-1' }]);
    await expect(operate(open)).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(pdf).not.toHaveBeenCalled();
    await expect(operate(open)).resolves.toEqual({
      examId,
      pdfBase64: Buffer.from('%PDF-test').toString('base64'),
    });
    expect(pdf).toHaveBeenCalledWith(exam.pdf_url, 'mock');
  });
  it('revalida la cuenta tras la espera de MMRAD', async () => {
    const { register, operate, documents, search } = setup();
    await register(enrollment, context);
    search.mockImplementationOnce(async () => {
      documents.delete('hhr_nursing_handoff_devices/' + deviceId);
      return [row];
    });
    await expect(operate(request)).rejects.toMatchObject({ code: 'unauthenticated' });
  });
});
