// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  requestPatientClinicalBundle,
  RAYEN_PATIENT_CLINICAL_BUNDLE_REQUEST_TYPE,
  RAYEN_PATIENT_CLINICAL_BUNDLE_RESULT_TYPE,
} from '@/features/rayen-import/bridge/patientClinicalBundleChannel';
import { CLINICAL_READ_TIMEOUT_MS } from '@/features/rayen-import/contracts/clinicalReadPolicy';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import {
  runClinicalFill,
  type ClinicalFillDeps,
} from '@/tests/rayen-import/support/batchClinicalFill';
import {
  createClinicalSyncCensusRecord,
  createClinicalSyncPatient,
} from '@/tests/support/dailyRecordSyncTestFixtures';
import '~/eloisa-extension/fichamedico/fichamedico-alert-entry-runtime.js';
import {
  createEloisaReaderPrototype,
  projectHistory,
  verifyClinicalListSource,
  verifyBundleBeforeRelay,
} from './eloisaReaderPrototype';

const day = '2026-07-03';
const options = { censusDate: day, lookbackDays: 3 };
const core = {
  devices: { entries: [], source: 'json' },
  history: { events: [], nursingActivity: [] },
  forms: { forms: [] },
};
const empty = { ...core, alerts: { alerts: [] } };
const active = {
  guid: 'new',
  observation: 'Nota sintética nueva',
  startDateTime: '2026-07-03T09:30:00-06:00',
  isSigned: true,
  archived: false,
  deleted: false,
};
const patient = (clinicalEpisodeId = '101') =>
  createClinicalSyncPatient('R1', {
    clinicalEpisodeId,
    clinicalAlerts: [
      { id: 'previous', text: 'Nota sintética previa', recordedAt: '2026-07-02T10:00' },
    ],
  });

type Wire = Record<string, unknown>;
// Run the installed worker reader with an in-memory transport. No extension session or endpoint.
const readAlerts = async (response: Parameters<typeof verifyClinicalListSource>[0]) => {
  const { HhrFichaMedicoAlertEntryRuntime } = globalThis as unknown as {
    HhrFichaMedicoAlertEntryRuntime: {
      create: (deps: Wire) => { fetchAlertEntries: (request: Wire) => Promise<Wire> };
    };
  };
  return HhrFichaMedicoAlertEntryRuntime.create({
    authorize: async () => true,
    clinicalDayAt: () => day,
    resolveSession: async () => ({ info: { practitionerId: 'demo' } }),
    readJson: async () => response,
    classify: () => 'unexpected',
  }).fetchAlertEntries({ encId: '101', fecha: day });
};

const respond = (request: Wire, body: Wire, origin = window.location.origin) =>
  window.dispatchEvent(
    new MessageEvent('message', {
      source: window,
      origin,
      data: { type: RAYEN_PATIENT_CLINICAL_BUNDLE_RESULT_TYPE, reqId: request.reqId, ...body },
    })
  );

describe('API HHR-ELOISA · lectura agregada en simulador', () => {
  let census: ReturnType<typeof createClinicalSyncCensusRecord>;
  let controller: AbortController;
  let prototype: ReturnType<typeof createEloisaReaderPrototype>;
  let reader: typeof prototype.fetchPatientClinicalBundle;
  const previous = { fetchPatientClinicalBundle: requestPatientClinicalBundle };
  let requests: Wire[];
  let reply: Wire | undefined;

  beforeEach(() => {
    requests = [];
    reply = undefined;
    vi.spyOn(window, 'postMessage').mockImplementation(message => {
      if (message.type !== RAYEN_PATIENT_CLINICAL_BUNDLE_REQUEST_TYPE) return;
      requests.push(message);
      if (reply) respond(message, reply);
    });
    localStorage.setItem(SESSION_OWNER_KEY, 'demo');
    setSessionGeneration('simulation', 'demo');
    controller = new AbortController();
    census = createClinicalSyncCensusRecord({ beds: { R1: patient() } });
    prototype = createEloisaReaderPrototype(() => census, controller.signal);
    reader = prototype.fetchPatientClinicalBundle;
  });

  afterEach(() => {
    controller.abort();
    setSessionGeneration(null);
    localStorage.removeItem(SESSION_OWNER_KEY);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([
    ['lector anterior sin secciones opcionales', core],
    [
      'PDF y balance',
      {
        ...core,
        devices: { source: 'pdf', base64: 'JVBERi0=' },
        fluidBalance: { entries: [], censusDate: day },
      },
    ],
    ['permiso denegado', { errorCode: 'permission_denied', error: 'Denegado' }],
    ['omisión explícita', { ...core, alerts: { skipped: true, alerts: [] } }],
    ['formulario ilegible', { ...empty, forms: { forms: null } }],
  ] as const)('mantiene el contrato de lectura para %s', async (_, payload) => {
    reply = payload;
    const baseline = await requestPatientClinicalBundle('101', day, options);
    const candidate = await reader('101', day, options);
    expect(candidate).toEqual(baseline);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual({ ...requests[0], reqId: expect.any(String) });
  });

  const prepare = async (
    source: Pick<ClinicalFillDeps, 'fetchPatientClinicalBundle' | 'riskScaleSource'>
  ) => {
    const applyPatch = vi.fn<ClinicalFillDeps['applyPatch']>().mockResolvedValue(undefined);
    const fallback = vi.fn();
    await runClinicalFill(census, day, {
      ...source,
      fetchDeviceReport: fallback,
      fetchScalesForms: fallback,
      fetchHistoryScales: fallback,
      fetchCudyrCategories: vi
        .fn()
        .mockResolvedValue({ items: [], source: 'gestion_camas', historyAvailable: true }),
      extractDeviceItems: vi.fn().mockResolvedValue([]),
      applyPatch,
      now: () => new Date('2026-07-03T16:00:00Z'),
      createId: () => 'example',
    });
    expect(fallback).not.toHaveBeenCalled();
    return applyPatch.mock.calls;
  };

  const preparedAlerts = async (read: Parameters<typeof prepare>[0]) =>
    (await prepare(read)).flatMap(([patch]) =>
      'beds.R1.clinicalAlerts' in patch ? [patch['beds.R1.clinicalAlerts']] : []
    );

  it('conserva los signos sin proponer puntajes externos de Braden ni Downton', async () => {
    const stamp = day + 'T10:00:00';
    reply = {
      ...core,
      history: {
        events: ['Braden', 'Downton'].map(FORM_NAME => ({
          publishDatetime: stamp,
          evaluationInstrumentsResume: [{ FORM_NAME, LABEL: 'Puntaje', VALUE: '7' }],
        })),
        vitalEvents: [
          {
            publishDatetime: stamp,
            vitalSignObsResume: [{ LABEL: 'Fre. Cardíaca', VALUE: '78', PUBLISH_DATE: stamp }],
          },
        ],
      },
    };
    const legacy = await prepare(previous);
    expect(legacy[0][0]['beds.R1.evaluationScores']).toMatchObject({
      braden: { total: 7 },
      downton: { total: 7 },
    });
    const candidate = await prepare(prototype);
    expect(candidate[0][0]['beds.R1.evaluationScores']).toBeUndefined();
    expect(candidate[0][0]['beds.R1.vitalSigns']).toBeDefined();
    expect(candidate[0][0]['beds.R1.vitalSigns']).toEqual(legacy[0][0]['beds.R1.vitalSigns']);
  });

  it('una ventana externa completa y vacía no retira las escalas propias', async () => {
    census.beds.R1.evaluationScores = {
      braden: {
        code: 'BRADEN',
        name: 'Braden',
        total: 17,
        severity: null,
        recordedDate: day,
        recordedAt: day + 'T08:00:00',
        encounterEventId: 20260703080000,
      },
    };
    reply = {
      ...core,
      history: {
        ...core.history,
        effectiveLookbackDays: 14,
        coverageWindowStartIsoDay: '2026-06-20',
        coverageWindowEndIsoDay: day,
      },
    };
    const candidate = await prepare(prototype);
    expect(candidate).toHaveLength(1);
    expect(candidate[0][0]['beds.R1.evaluationScores']).toBeUndefined();
    expect(candidate[0][0]['beds.R1.clinicalSyncCheckpoint']).not.toHaveProperty('sources.scales');
  });

  it('prepara el mismo lote de 18 episodios con un mensaje por episodio en cada lector', async () => {
    const ids = Array.from({ length: 18 }, (_, i) => String(101 + i));
    census.beds = Object.fromEntries(
      ids.map((id, i) => {
        const bedId = 'R' + (i + 1);
        return [bedId, { ...patient(id), bedId, rut: 'DOC-' + id }];
      })
    );
    reply = { ...core, alerts: { alerts: [active] } };
    const baseline = await prepare({ ...previous, riskScaleSource: 'hhr' });
    expect(baseline).toHaveLength(ids.length);
    expect(requests.map(m => m.encId).sort()).toEqual(ids);
    requests = [];
    const candidate = await prepare(createEloisaReaderPrototype(() => census, controller.signal));
    expect(candidate).toEqual(baseline);
    expect(requests.map(m => m.encId).sort()).toEqual(ids);
  });

  it.each([
    ['vacía confirmada', empty, [[]]],
    [
      'vigente',
      { ...core, alerts: { alerts: [active] } },
      [[expect.objectContaining({ id: 'new' })]],
    ],
    ['ilegible', { ...core, alerts: { alerts: [{}] } }, []],
    ['omitida', core, []],
    ['denegada', { ...empty, errorCode: 'permission_denied' }, []],
  ] as const)('conserva los cambios propuestos ante una lista %s', async (_, payload, expected) => {
    reply = payload;
    expect(await preparedAlerts(previous)).toEqual(expected);
    expect(await preparedAlerts(prototype)).toEqual(expected);
    expect(requests).toHaveLength(2);
  });

  it.each([
    ['lista vacía', { status: 200, data: [] }, [[]]],
    ['sin contenido', { status: 204 }, [[]]],
    ['lista válida', { status: 200, data: [active] }, [[expect.objectContaining({ id: 'new' })]]],
    ['fila nula', { status: 200, data: [null] }, []],
    ['lista incompleta', { status: 200, data: [active, 'fila dañada'] }, []],
    ['respuesta parcial', { status: 206, data: [] }, []],
  ] as const)(
    'verifica la fuente antes del filtro de la extensión · %s',
    async (_, response, expected) => {
      reply = { ...core, alerts: await readAlerts(response) };
      const baseline = await preparedAlerts(previous);
      const alerts = await readAlerts(verifyClinicalListSource(response));
      reply = { ...core, alerts };
      if (!expected.length) expect(alerts.errorCode).toBe('invalid_response');
      else expect(baseline).toEqual(expected);
      expect(await preparedAlerts(prototype)).toEqual(expected);
      expect(requests).toHaveLength(2);
    }
  );

  it('no degrada un historial sin instrumentos ni certifica dos series dañadas', () => {
    const result = { events: [], vitalEvents: [] };
    const project = vi.fn(() => result);
    expect(
      projectHistory([{ vitalSignObsResume: [], evaluationInstrumentsResume: null }, {}], project)
    ).toBe(result);
    expect(
      projectHistory(
        [{ vitalSignObsResume: [null] }, { evaluationInstrumentsResume: [{}, null] }],
        project
      )
    ).toMatchObject({
      errorCode: 'invalid_response',
      events: [],
      vitalEvents: [],
    });
    expect(project).toHaveBeenCalledTimes(1);
  });

  it.each(['events', 'vitalEvents'] as const)(
    'conserva solo la serie íntegra %s sin certificar la cobertura',
    async series => {
      const events = [{ publishDatetime: '2026-07-03T09:30:00' }];
      const history = {
        intactSeries: series,
        events,
        vitalEvents: events,
        errorCode: 'invalid_response',
        coverageWindowStartIsoDay: day,
      };
      reply = verifyBundleBeforeRelay({ ...core, history }, '101', day);
      const result = await reader('101', day, options);
      expect(result?.history).toMatchObject({
        errorCode: 'invalid_response',
        events: [],
        vitalEvents: [],
        [series]: events,
      });
      expect(result?.history.coverageWindowStartIsoDay).toBeUndefined();
      reply = { ...core, history: { ...history, errorCode: 'permission_denied' } };
      const denied = await reader('101', day, options);
      expect(denied?.history[series] ?? []).toEqual([]);
    }
  );

  it.each([
    ['fallo global sin mensaje', { ...empty, ok: false }],
    ['fallo aislado sin mensaje', { ...core, alerts: { alerts: [], ok: false } }],
    ['paquete omitido', { ...empty, skipped: true }],
    ['estado ambiguo', { ...empty, ok: 'false' }],
    ['omisión de la fuente', { ...empty, alerts: { skipped: true, alerts: [] } }],
    ['episodio distinto', { ...empty, encId: '102' }],
    ['otro día', { ...empty, fecha: '2026-07-04' }],
    ['alertas de otro episodio', { ...core, alerts: { encId: '102', alerts: [active] } }],
  ] as const)('protege la lista anterior ante %s', async (_, payload) => {
    reply = payload;
    // Check the receiving side independently, then pass only the sections carried by v5.
    expect(await preparedAlerts(prototype)).toEqual([]);
    const { devices, history, forms, alerts } = verifyBundleBeforeRelay(payload, '101', day);
    reply = { devices, history, forms, alerts };
    expect(await preparedAlerts(previous)).toEqual([]);
    expect(await preparedAlerts(prototype)).toEqual([]);
    expect(requests).toHaveLength(3);
  });

  it('descarta los datos de otro episodio antes de cruzar el canal', () => {
    const data = { ...core, encId: '102', alerts: { alerts: [active] }, other: 'private' };
    expect(verifyBundleBeforeRelay(data, '101', day)).toEqual({
      devices: { errorCode: 'invalid_request' },
      history: { errorCode: 'invalid_request' },
      forms: { errorCode: 'invalid_request' },
    });
  });

  it('aísla la sección fallida y conserva las demás lecturas', async () => {
    reply = { ...empty, ok: true, encId: '101', fecha: day, history: { ok: false, events: [] } };
    reply = verifyBundleBeforeRelay(reply, '101', day);
    const result = await reader('101', day, options);
    expect(result?.history.errorCode).toBe('unexpected');
    expect(result?.devices.error).toBeUndefined();
    expect(result?.forms.error).toBeUndefined();
    expect(result?.alerts).toEqual({ alerts: [] });
  });

  it('rechaza episodios ambiguos, fechas ajenas y sesiones ausentes antes de consultar', async () => {
    census.beds.R2 = createClinicalSyncPatient('R2', { clinicalEpisodeId: '101' });
    const { fetchPatientClinicalBundle: ambiguous } = createEloisaReaderPrototype(
      () => census,
      controller.signal
    );
    await expect(reader('101', day, options)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(reader('102', day, options)).rejects.toMatchObject({ name: 'AbortError' });
    census.beds.R2.clinicalEpisodeId = '102';
    await expect(ambiguous('101', day, options)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(reader('102', day, options)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(reader('101', day, { censusDate: '2026-07-04' })).rejects.toMatchObject({
      name: 'AbortError',
    });
    setSessionGeneration(null);
    await expect(reader('101', day, options)).rejects.toMatchObject({ name: 'AbortError' });
    expect(requests).toHaveLength(0);
  });

  it.each([
    [
      'cambio de día',
      () => {
        census.date = '2026-07-04';
      },
    ],
    [
      'cama reutilizada',
      () => {
        census.beds.R1 = patient('102');
      },
    ],
    [
      'corrección de identidad',
      () => {
        census.beds.R1.rut = '22.222.222-2';
      },
    ],
    [
      'traslado',
      () => {
        census.beds = { R2: createClinicalSyncPatient('R2', { clinicalEpisodeId: '101' }) };
      },
    ],
    [
      'paso a cuna',
      () => {
        census.beds.R1 = { ...patient('102'), clinicalCrib: patient() };
      },
    ],
    [
      'otra pestaña cambia de usuario',
      () => {
        localStorage.setItem(SESSION_OWNER_KEY, 'otro');
      },
    ],
    [
      'reingreso del mismo usuario',
      () => {
        setSessionGeneration(null);
        setSessionGeneration('simulation', 'demo');
      },
    ],
    [
      'egreso de enfermería durante la lectura',
      () => {
        census.beds.R1.dischargeVerification = {
          encounterId: '101',
          medicalEpicrisis: 'confirmed',
          nursingEpicrisis: 'confirmed',
        };
      },
    ],
    ['cancelación', () => controller.abort()],
  ] as const)('descarta una respuesta tardía tras %s', async (_, change) => {
    const pending = reader('101', day, options);
    change();
    respond(requests[0], empty);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('mantiene separadas las respuestas fuera de orden para cama y cuna', async () => {
    census.beds.R1.clinicalCrib = patient('102');
    const { fetchPatientClinicalBundle: read } = createEloisaReaderPrototype(
      () => census,
      controller.signal
    );
    const bed = read('101', day, options);
    const crib = read('102', day, options);
    respond(requests[0], empty, 'https://example.invalid');
    respond(requests[1], empty);
    respond(requests[0], { ...core, alerts: { alerts: [active] } });
    expect((await bed)?.alerts?.alerts).toEqual([active]);
    expect((await crib)?.alerts?.alerts).toEqual([]);
  });

  it('agota el plazo sin convertir la respuesta tardía en un éxito', async () => {
    vi.useFakeTimers();
    const pending = reader('101', day, options);
    await vi.advanceTimersByTimeAsync(CLINICAL_READ_TIMEOUT_MS);
    respond(requests[0], empty);
    const result = await pending;
    expect(result?.history.errorCode).toBe('source_timeout');
    expect(result?.alerts).toBeUndefined();
  });
});
