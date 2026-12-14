// @vitest-environment jsdom
import {
  captureFor,
  emptyRecordFor,
  syntheticEncounter,
  vitalSignsForm,
} from './deterministicClinicalReplay.fixtures';
import { replay } from './deterministicClinicalReplay.harness';
import { resolveExtensionPath } from './extensionSourcePath';
import { readHhrBridgeSource } from './support/hhrOriginPolicyFixture';
import {
  RAYEN_CONNECTION_REPAIR_REQUEST_TYPE,
  RAYEN_CONNECTION_REPAIR_RESULT_TYPE,
  requestRayenConnectionRepair,
} from '@/features/rayen-import/bridge/connectionRepairChannel';
import { RAYEN_EXTENSION_PROTOCOL_VERSION } from '@/features/rayen-import/bridge/extensionHealthBridge';
import {
  RAYEN_CUDYR_CATEGORIES_REQUEST_TYPE,
  RAYEN_CUDYR_CATEGORIES_RESULT_TYPE,
  requestCudyrCategories,
  requestDeviceReport,
  requestHistoryScales,
  requestPatientClinicalBundle,
  requestScalesReport,
} from '@/features/rayen-import/bridge/rayenImportBridge';
import type { RayenCudyrCategoriesResponse } from '@/features/rayen-import/contracts/rayenCudyr';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('clinicalPayloadEvidence', () => {
  const channels = [
    {
      name: 'devices',
      read: () => requestDeviceReport('synthetic', '2026-09-28'),
      empty: { entries: [], source: 'json' },
      malformed: { entries: null },
    },
    {
      name: 'history',
      read: () => requestHistoryScales('synthetic', '2026-09-28'),
      empty: { events: [] },
      malformed: { events: {} },
    },
    {
      name: 'forms',
      read: () => requestScalesReport('synthetic'),
      empty: { forms: [] },
      malformed: { forms: false },
    },
    {
      name: 'CUDYR',
      read: () => requestCudyrCategories(),
      empty: { items: [] },
      malformed: { items: 'invalid' },
    },
  ];
  let response: Record<string, unknown>;
  beforeEach(() => {
    response = {};
    vi.spyOn(window, 'postMessage').mockImplementation(message => {
      queueMicrotask(() =>
        window.dispatchEvent(
          new MessageEvent('message', {
            source: window,
            origin: window.location.origin,
            data: {
              type: String(message.type).replace(/_REQUEST$/, '_RESULT'),
              reqId: message.reqId,
              ...response,
            },
          })
        )
      );
    });
  });
  afterEach(() => vi.restoreAllMocks());

  describe('clinical source evidence at the real message boundary', () => {
    it.each(channels)(
      '$name rejects a missing collection instead of confirming absence',
      async ({ read }) => {
        expect((await read()).error).toBeTruthy();
      }
    );
    it.each(channels)('$name rejects malformed collections', async ({ read, malformed }) => {
      response = malformed;
      expect((await read()).error).toBeTruthy();
    });
    it.each(channels)('$name accepts explicit empty evidence', async ({ read, empty }) => {
      response = empty;
      expect((await read()).error).toBeUndefined();
    });
    it.each(channels)('$name preserves the source error', async ({ read }) => {
      response = { error: 'Fuente temporalmente no disponible' };
      expect((await read()).error).toBe('Fuente temporalmente no disponible');
    });
    it.each([{ partialVitals: true }, { incrementalOnly: true }, { incrementalOnly: 'false' }])(
      'retains observations but withholds contradictory coverage on both history channels, case %#',
      async flag => {
        const vitalEvents = [{ vitalSignObsResume: [{ LABEL: 'EVA', VALUE: '0' }] }];
        const history = {
          ...flag,
          events: [],
          vitalEvents,
          effectiveLookbackDays: 14,
          coverageWindowStartIsoDay: '2026-09-15',
          coverageWindowEndIsoDay: '2026-09-28',
        };
        response = history;
        const individual = await requestHistoryScales('synthetic', '2026-09-28');
        response = { history, devices: { entries: [] }, forms: { forms: [] } };
        const bundle = await requestPatientClinicalBundle('synthetic', '2026-09-28');
        for (const result of [individual, bundle?.history]) {
          expect(result?.error).toBeUndefined();
          expect(result?.vitalEvents).toEqual(vitalEvents);
          expect(result?.coverageWindowStartIsoDay).toBeUndefined();
          expect(result?.coverageWindowEndIsoDay).toBeUndefined();
        }
      }
    );
    it('requires a numeric day count and preserves complete coverage for legacy responses', async () => {
      const history = {
        events: [],
        coverageWindowStartIsoDay: '2026-09-15',
        coverageWindowEndIsoDay: '2026-09-28',
      };
      for (const days of [[14], true, -1, 0, 1.5, '14']) {
        response = { ...history, effectiveLookbackDays: days };
        expect(
          (await requestHistoryScales('synthetic', '2026-09-28')).effectiveLookbackDays
        ).toBeUndefined();
      }
      response = { ...history, effectiveLookbackDays: 14 };
      expect(await requestHistoryScales('synthetic', '2026-09-28')).toMatchObject(response);
    });
    it('rejects an explicitly malformed nursing collection while keeping legacy omission valid', async () => {
      response = { events: [], nursingActivity: null };
      expect((await requestHistoryScales('synthetic', '2026-09-28')).error).toBeTruthy();
    });
    it('accepts legacy device PDF evidence', async () => {
      response = { base64: 'JVBERg==' };
      expect((await requestDeviceReport('synthetic', '2026-09-28')).error).toBeUndefined();
    });
    it.each([
      [{ errorCode: 'permission_denied' }, 'permission_denied'],
      [{ errorCode: 'future_code' }, 'unexpected'],
      [{ error: { reason: 'unrecognized' } }, 'unexpected'],
    ])(
      'rejects an unsuccessful envelope even if it contains empty arrays, case %#',
      async (failure, code) => {
        response = {
          ...failure,
          devices: { entries: [] },
          history: { events: [] },
          forms: { forms: [] },
          alerts: { alerts: [] },
        };
        const bundle = await requestPatientClinicalBundle('synthetic', '2026-09-28');
        expect(bundle).toMatchObject({
          devices: { errorCode: code },
          history: { errorCode: code },
          forms: { errorCode: code },
        });
        expect(bundle?.alerts).toBeUndefined();
      }
    );
    it.each([
      { ok: false },
      { ok: 'true' },
      { skipped: true },
      { encId: 'other' },
      { encounterId: 'other' },
      { censusDate: '2026-09-27' },
      { fecha: '2026-09-27' },
    ])('rejects a contradictory envelope before projecting any evidence (%#)', async conflict => {
      response = {
        ...conflict,
        devices: { entries: [] },
        forms: { forms: [] },
        history: { events: [] },
        alerts: { alerts: [] },
      };
      const result = await requestPatientClinicalBundle('synthetic', '2026-09-28');
      for (const item of [result?.devices, result?.history, result?.forms])
        expect(item?.error).toBeTruthy();
      expect(result?.alerts).toBeUndefined();
    });
    it('contains contradictions even with older siblings that omit optional metadata', async () => {
      response = {
        devices: { entries: [] },
        history: { events: [], encounterId: 'other', coverageWindowStartIsoDay: '2026-09-26' },
        forms: { forms: [null] },
        alerts: { alerts: [], ok: false },
      };
      const result = await requestPatientClinicalBundle('synthetic', '2026-09-28');
      expect(result?.devices.error).toBeUndefined();
      expect(result?.history.errorCode).toBe('invalid_request');
      expect(result?.history.coverageWindowStartIsoDay).toBeUndefined();
      expect(result?.forms.errorCode).toBe('invalid_response');
      expect(result?.alerts?.error).toBeTruthy();
    });
    it('does not send a bundle for inconsistent requested days', async () => {
      const result = await requestPatientClinicalBundle('synthetic', '2026-09-28', {
        censusDate: '2026-09-27',
      });
      expect(result?.history.errorCode).toBe('invalid_request');
      expect(window.postMessage).not.toHaveBeenCalled();
    });
    it.each(channels.slice(0, 3))(
      'guards the individual $name recovery channel as well',
      async ({ read, empty }) => {
        response = { ...empty, encId: 'other' };
        expect(await read()).toMatchObject({ errorCode: 'invalid_request' });
        response = { ...empty, skipped: true };
        expect(await read()).toMatchObject({ errorCode: 'unexpected' });
      }
    );
    it('rejects missing episodes without dispatching or claiming verified absence', async () => {
      const results = await Promise.all([
        requestHistoryScales('', '2026-09-28'),
        requestScalesReport(''),
        requestDeviceReport('', '2026-09-28'),
      ]);
      for (const result of results) expect(result.errorCode).toBe('invalid_request');
      expect(window.postMessage).not.toHaveBeenCalled();
    });
    it('preserves a legacy partial series for inspection only, never on a denial', async () => {
      const events = [{ publishDatetime: '2026-09-28T08:00:00', evaluationInstrumentsResume: [] }];
      response = {
        events,
        vitalEvents: [],
        error: 'El historial clínico llegó incompleto.',
        nursingActivity: [{}],
        coverageWindowStartIsoDay: '2026-09-26',
      };
      const read = () => requestHistoryScales('synthetic', '2026-09-28');
      expect(await read()).toMatchObject({
        errorCode: 'invalid_response',
        events,
        nursingActivity: [],
      });
      expect(await read()).not.toHaveProperty('coverageWindowStartIsoDay');
      response.errorCode = 'permission_denied';
      expect(await read()).toMatchObject({ errorCode: 'permission_denied', events: [] });
    });
    it('does not turn an empty PDF channel into verified JSON absence', async () => {
      response = { source: 'pdf', base64: '', entries: [] };
      expect(await requestDeviceReport('synthetic', '2026-09-28')).toMatchObject({
        errorCode: 'invalid_response',
      });
    });
    it('marks malformed bundle sections independently while preserving successful siblings', async () => {
      response = {
        devices: {},
        history: { events: [] },
        forms: [],
        alerts: { skipped: 'yes', alerts: [] },
        fluidBalance: 42,
      };
      const bundle = await requestPatientClinicalBundle('synthetic', '2026-09-28');
      expect(bundle?.devices.error).toBeTruthy();
      expect(bundle?.history.error).toBeUndefined();
      expect(bundle?.forms.errorCode).toBe('invalid_response');
      expect(bundle?.alerts?.errorCode).toBe('invalid_response');
      expect(bundle?.fluidBalance?.errorCode).toBe('invalid_response');
    });
  });
});

describe('connectionRepairChannel', () => {
  const healthReport = {
    version: '0.48.61',
    protocolVersion: RAYEN_EXTENSION_PROTOCOL_VERSION,
    checkedAt: new Date().toISOString(),
    fichaMedico: { status: 'ready' as const, message: 'Ficha vigente.' },
    gestionCamas: { status: 'ready' as const, message: 'Camas vigente.' },
  };

  describe('connectionRepairChannel', () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it('correlaciona la respuesta y conserva solo un reporte de salud válido', async () => {
      const postMessageSpy = vi.spyOn(window, 'postMessage');
      const request = requestRayenConnectionRepair();
      const payload = postMessageSpy.mock.calls[0]?.[0] as { type: string; reqId: string };

      expect(payload.type).toBe(RAYEN_CONNECTION_REPAIR_REQUEST_TYPE);
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: {
            type: RAYEN_CONNECTION_REPAIR_RESULT_TYPE,
            reqId: `${payload.reqId}-antiguo`,
            ok: false,
          },
        })
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: {
            type: RAYEN_CONNECTION_REPAIR_RESULT_TYPE,
            reqId: payload.reqId,
            ok: true,
            state: 'ready',
            message: 'Conexión verificada.',
            report: healthReport,
          },
        })
      );

      await expect(request).resolves.toEqual({
        ok: true,
        state: 'ready',
        message: 'Conexión verificada.',
        report: healthReport,
      });
    });

    it('informa autenticación manual y termina de forma acotada si no hay respuesta', async () => {
      const postMessageSpy = vi.spyOn(window, 'postMessage');
      const login = requestRayenConnectionRepair();
      const payload = postMessageSpy.mock.calls[0]?.[0] as { reqId: string };
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: {
            type: RAYEN_CONNECTION_REPAIR_RESULT_TYPE,
            reqId: payload.reqId,
            ok: false,
            requiresLogin: true,
            error: 'Sesión vencida.',
            report: { unexpected: true },
          },
        })
      );
      await expect(login).resolves.toEqual({
        ok: false,
        requiresLogin: true,
        error: 'Sesión vencida.',
      });

      vi.useFakeTimers();
      const timedOut = requestRayenConnectionRepair(5_000);
      await vi.advanceTimersByTimeAsync(5_001);
      await expect(timedOut).resolves.toEqual({
        ok: false,
        error: 'La extensión no terminó de reparar la conexión. Revisa las pestañas nuevas.',
      });
    });
  });
});

describe('cudyrEvidenceContract', () => {
  const contentBridgeSource = readHhrBridgeSource('contenido/content-hhr.js');
  const bridgeGenerationSource = readFileSync(
    resolveExtensionPath('salud/bridge-generation.js'),
    'utf8'
  );

  describe('CUDYR evidence contract', () => {
    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    it('accepts CUDYR after a slow backend read instead of discarding it at 15 seconds', async () => {
      vi.useFakeTimers();
      vi.spyOn(window, 'postMessage').mockImplementation(message => {
        const request = message as { reqId: string };
        setTimeout(
          () =>
            window.dispatchEvent(
              new MessageEvent('message', {
                source: window,
                origin: window.location.origin,
                data: {
                  type: RAYEN_CUDYR_CATEGORIES_RESULT_TYPE,
                  reqId: request.reqId,
                  items: [],
                  source: 'gestion_camas',
                  historyAvailable: true,
                },
              })
            ),
          44_000
        );
      });
      const result = requestCudyrCategories();
      await vi.advanceTimersByTimeAsync(44_000);
      await expect(result).resolves.toMatchObject({
        source: 'gestion_camas',
        historyAvailable: true,
        error: undefined,
      });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('still reports an unavailable source when the extension never answers', async () => {
      vi.useFakeTimers();
      vi.spyOn(window, 'postMessage').mockImplementation(() => undefined);
      const result = requestCudyrCategories();
      await vi.runAllTimersAsync();
      await expect(result).resolves.toMatchObject({
        items: [],
        error: expect.stringContaining('espera agotado'),
      });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('preserves official-history provenance from the page bridge', async () => {
      vi.spyOn(window, 'postMessage').mockImplementation(message => {
        const request = message as { reqId: string };
        if ((message as { type?: string }).type !== RAYEN_CUDYR_CATEGORIES_REQUEST_TYPE) return;
        queueMicrotask(() => {
          window.dispatchEvent(
            new MessageEvent('message', {
              source: window,
              origin: window.location.origin,
              data: {
                type: RAYEN_CUDYR_CATEGORIES_RESULT_TYPE,
                reqId: request.reqId,
                items: [],
                source: 'gestion_camas',
                historyAvailable: true,
                warning: 'metadatos opcionales incompletos',
              },
            })
          );
        });
      });

      await expect(requestCudyrCategories(100)).resolves.toEqual({
        items: [],
        source: 'gestion_camas',
        historyAvailable: true,
        warning: 'metadatos opcionales incompletos',
        error: undefined,
      });
    });

    it('forwards authority metadata from the extension worker into HHR', async () => {
      let onMessage:
        | ((event: { source: unknown; origin?: string; data: Record<string, unknown> }) => void)
        | undefined;
      const postMessage = vi.fn();
      const workerResponse = {
        items: [],
        source: 'ficha_medico',
        historyAvailable: false,
        warning: 'Gestión de Camas no disponible.',
      };
      const sendMessage = vi.fn(
        (message: { type?: string }, callback?: (response: Record<string, unknown>) => void) => {
          if (message.type === 'RAYEN_EXTENSION_RUNTIME_CONTEXT_REQUEST') {
            callback?.({
              version: '0.48.10',
              runtimeGeneration: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
            });
            return Promise.resolve(undefined);
          }
          return Promise.resolve(workerResponse);
        }
      );
      const windowObject = {
        location: { origin: 'http://localhost:3000' },
        addEventListener: vi.fn((type: string, listener: typeof onMessage) => {
          if (type === 'message') onMessage = listener;
        }),
        postMessage,
      };
      const context = vm.createContext({
        window: windowObject,
        chrome: {
          runtime: {
            id: 'current-extension',
            sendMessage,
            getManifest: () => ({ version: '0.48.10' }),
            onMessage: { addListener: vi.fn() },
          },
        },
        console,
        setTimeout,
        clearTimeout,
        HhrRayenMessageContract: {
          types: {
            CUDYR_CATEGORIES_REQUEST: 'RAYEN_CUDYR_CATEGORIES_REQUEST',
            EXTENSION_RUNTIME_CONTEXT_REQUEST: 'RAYEN_EXTENSION_RUNTIME_CONTEXT_REQUEST',
          },
        },
      });
      vm.runInContext(bridgeGenerationSource, context, { filename: 'salud/bridge-generation.js' });
      vm.runInContext(contentBridgeSource, context, { filename: 'contenido/content-hhr.js' });

      onMessage?.({
        source: windowObject,
        origin: windowObject.location.origin,
        data: { type: 'HHR_RAYEN_CUDYR_CATEGORIES_REQUEST', reqId: 'cudyr-contract-1' },
      });

      await vi.waitFor(() =>
        expect(sendMessage).toHaveBeenCalledWith({ type: 'RAYEN_CUDYR_CATEGORIES_REQUEST' })
      );
      expect(postMessage).toHaveBeenCalledWith(
        {
          type: 'HHR_RAYEN_CUDYR_CATEGORIES_RESULT',
          reqId: 'cudyr-contract-1',
          items: [],
          source: 'ficha_medico',
          historyAvailable: false,
          warning: 'Gestión de Camas no disponible.',
          error: undefined,
        },
        'http://localhost:3000'
      );

      onMessage?.({
        source: windowObject,
        origin: windowObject.location.origin,
        data: {
          type: 'HHR_RAYEN_CUDYR_CATEGORIES_REQUEST',
          reqId: 'cudyr-contract-2',
          expectedEncounterIds: ['901', 'invalid', '902'],
        },
      });
      await vi.waitFor(() =>
        expect(sendMessage).toHaveBeenCalledWith({
          type: 'RAYEN_CUDYR_CATEGORIES_REQUEST',
          expectedEncounterIds: ['901', '902'],
        })
      );
    });
  });
});

describe('deterministicCudyrReplay', () => {
  const officialCudyr = (episode: string, at: string) => ({
    items: [
      {
        encId: episode,
        crdValue: 'C2',
        crdDateTime: at,
        history: [
          {
            id: 'synthetic-cudyr',
            category: 'C2',
            recordedAt: at,
            author: 'Profesional sintético',
          },
        ],
      },
    ],
    source: 'gestion_camas' as const,
    historyAvailable: true,
  });

  describe('CUDYR through the persisted clinical replay', () => {
    it.each([
      ['2026-08-15', '2026-08-16T01:00:00-06:00', '2026-08-16T01:05:00-06:00'],
      ['2026-09-27', '2026-09-28T01:00:00-05:00', '2026-09-28T01:05:00-05:00'],
    ])(
      'keeps a post-midnight CUDYR on census %s and reaches a fixed point on repetition',
      async (day, at, now) => {
        const patient = syntheticEncounter('admission');
        const capture = captureFor(day, [patient]);
        const evidence = {
          formsByEpisode: { [patient.encounterId]: [vitalSignsForm(day, 1001)] },
          cudyrResponse: officialCudyr(patient.encounterId, at),
        };
        const first = await replay(emptyRecordFor(day), capture, evidence, new Date(now));
        expect(first.terminalEvent.status).toBe('complete');
        expect(first.record.beds.H1C1.evaluationScores?.cudyr).toMatchObject({
          category: 'C2',
          recordedDate: day,
          recordedAt: at,
          source: 'Eloísa · Gestión de Camas',
        });
        expect(first.record.beds.H1C1.evaluationScores?.cudyr?.history).toHaveLength(1);
        const repeated = await replay(first.record, capture, evidence, new Date(now));
        expect(repeated.terminalEvent.status).toBe('complete');
        expect(repeated.clinical.patched).toBe(0);
        expect(repeated.record.beds.H1C1.evaluationScores).toEqual(
          first.record.beds.H1C1.evaluationScores
        );
        expect(repeated.record.beds.H1C1.vitalSignsHistory).toHaveLength(1);
      }
    );

    it('completes missing CUDYR after a source failure without duplicating independently saved vitals', async () => {
      const day = '2026-09-27';
      const now = new Date('2026-09-28T01:05:00-05:00');
      const patient = syntheticEncounter('admission');
      const capture = captureFor(day, [patient]);
      const formsByEpisode = { [patient.encounterId]: [vitalSignsForm(day, 1001)] };
      const partial = await replay(
        emptyRecordFor(day),
        capture,
        {
          formsByEpisode,
          cudyrResponse: { items: [], error: 'Fuente CUDYR no disponible' },
        },
        now
      );
      expect(partial.terminalEvent.status).toBe('partial');
      expect(partial.record.beds.H1C1.evaluationScores?.cudyr).toBeUndefined();
      expect(partial.record.beds.H1C1.vitalSigns).toMatchObject({ heartRate: 76, spo2: 98 });
      const recovered = await replay(
        partial.record,
        capture,
        {
          formsByEpisode,
          cudyrResponse: officialCudyr(patient.encounterId, '2026-09-28T01:00:00-05:00'),
        },
        now
      );
      expect(recovered.terminalEvent.status).toBe('complete');
      expect(recovered.record.beds.H1C1.evaluationScores?.cudyr).toMatchObject({
        category: 'C2',
        recordedDate: day,
      });
      expect(recovered.record.beds.H1C1.evaluationScores?.cudyr?.history).toHaveLength(1);
      expect(recovered.record.beds.H1C1.vitalSignsHistory).toHaveLength(1);
    });

    it.each(['empty row', 'observed episode only'])(
      'preserves existing CUDYR on unavailable or unobserved source until %s confirms an empty history',
      async emptyEvidence => {
        const day = '2026-09-27';
        const now = new Date('2026-09-28T01:05:00-05:00');
        const patient = syntheticEncounter('admission');
        const capture = captureFor(day, [patient]);
        const formsByEpisode = { [patient.encounterId]: [vitalSignsForm(day, 1001)] };
        const first = await replay(
          emptyRecordFor(day),
          capture,
          {
            formsByEpisode,
            cudyrResponse: officialCudyr(patient.encounterId, '2026-09-28T01:00:00-05:00'),
          },
          now
        );
        const failed = await replay(
          first.record,
          capture,
          {
            formsByEpisode,
            cudyrResponse: { items: [], error: 'Fuente sintética temporalmente indisponible' },
          },
          now
        );
        expect(failed.terminalEvent.status).toBe('partial');
        expect(failed.record.beds.H1C1.evaluationScores?.cudyr).toEqual(
          first.record.beds.H1C1.evaluationScores?.cudyr
        );
        expect(failed.record.beds.H1C1.vitalSignsHistory).toHaveLength(1);
        const unobservedSources: RayenCudyrCategoriesResponse[] = [
          { items: [], source: 'gestion_camas', historyAvailable: true },
          {
            items: [],
            source: 'gestion_camas',
            historyAvailable: true,
            observedEpisodeIds: [],
          },
        ];
        let latest = failed.record;
        for (const cudyrResponse of unobservedSources) {
          const unobserved = await replay(latest, capture, { formsByEpisode, cudyrResponse }, now);
          expect(unobserved.record.beds.H1C1.evaluationScores?.cudyr).toEqual(
            first.record.beds.H1C1.evaluationScores?.cudyr
          );
          expect(unobserved.record.beds.H1C1.vitalSignsHistory).toHaveLength(1);
          latest = unobserved.record;
        }
        const recovered = await replay(
          latest,
          capture,
          {
            formsByEpisode,
            cudyrResponse: {
              items:
                emptyEvidence === 'empty row'
                  ? [{ encId: patient.encounterId, crdValue: '', crdDateTime: '', history: [] }]
                  : [],
              source: 'gestion_camas',
              historyAvailable: true,
              observedEpisodeIds:
                emptyEvidence === 'observed episode only' ? [patient.encounterId] : undefined,
            },
          },
          now
        );
        expect(recovered.terminalEvent.status).toBe('complete');
        expect(recovered.record.beds.H1C1.evaluationScores?.cudyr).toBeUndefined();
        expect(recovered.record.beds.H1C1.vitalSignsHistory).toHaveLength(1);
      }
    );
  });
});
