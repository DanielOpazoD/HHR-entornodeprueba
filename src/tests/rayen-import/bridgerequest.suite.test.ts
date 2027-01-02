// @vitest-environment jsdom
import { requestClinicalAction } from '@/features/rayen-import/bridge/clinicalActionsBridge';
import { requestClinicalAuthorizationSnapshot } from '@/features/rayen-import/bridge/clinicalAuthorizationSnapshot';
import {
  RAYEN_CLINICAL_PANEL_RESULT_TYPE,
  requestClinicalPanel,
} from '@/features/rayen-import/bridge/clinicalPanelBridge';
import {
  requestRayenSyncBundle,
  subscribeToRayenSnapshots,
} from '@/features/rayen-import/bridge/rayenSnapshotBridge';
import { readStayFluidBalance } from '@/features/rayen-import/stay-vitals';
import { requestViaBridgeChannel } from '@/services/transport/extensionRequestChannel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('bridgeRequestChannel', () => {
  const reply = (reqId: string, origin = window.location.origin) =>
    window.dispatchEvent(
      new MessageEvent('message', {
        source: window,
        origin,
        data: { type: 'RESULT', reqId, value: 'complete' },
      })
    );

  describe('clinical read channel lifecycle', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    const setup = (signal?: AbortSignal) => {
      const post = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined);
      const mapResult = vi.fn(data => data.value as string);
      const onTimeout = vi.fn(() => 'timeout');
      const options = {
        prefix: 'test',
        requestType: 'HHR_RAYEN_CLINICAL_PANEL_REQUEST',
        resultType: 'RESULT',
        payload: {},
        timeoutMs: 55_000,
        mapResult,
        onTimeout,
        signal,
      };
      return { post, mapResult, onTimeout, options };
    };

    it.each([
      ['HHR_RAYEN_HANDOFF_SAVE_REQUEST', {}],
      ['RAYEN_SCORE_SAVE_REQUEST', {}],
      ['HHR_RAYEN_CLINICAL_ACTION_REQUEST', { operation: 'save' }],
      ['HHR_RAYEN_CLINICAL_PANEL_REQUEST', { action: 'apply' }],
      ['HHR_RAYEN_NEW_REQUEST', {}],
    ])('blocks %s before leaving HHR', async (requestType, payload) => {
      const { post, options } = setup();
      await expect(requestViaBridgeChannel({ ...options, requestType, payload })).rejects.toThrow(
        'solo puede consultar'
      );
      expect(post).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('does not dispatch or allocate a timer when the stage is already cancelled', async () => {
      const controller = new AbortController();
      controller.abort();
      const { post, options } = setup(controller.signal);
      await expect(requestViaBridgeChannel(options)).rejects.toMatchObject({ name: 'AbortError' });
      expect(post).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('releases listeners and timers on cancellation and ignores a late response', async () => {
      const controller = new AbortController();
      const { post, options, mapResult, onTimeout } = setup(controller.signal);
      const removeWindow = vi.spyOn(window, 'removeEventListener');
      const removeSignal = vi.spyOn(controller.signal, 'removeEventListener');
      const pending = requestViaBridgeChannel(options);
      const rejection = expect(pending).rejects.toMatchObject({ name: 'TimeoutError' });
      const reqId = post.mock.calls[0][0].reqId as string;
      controller.abort(new DOMException('Stage timeout', 'TimeoutError'));
      await rejection;
      reply(reqId);
      await vi.runAllTimersAsync();
      expect(mapResult).not.toHaveBeenCalled();
      expect(onTimeout).not.toHaveBeenCalled();
      expect(removeWindow).toHaveBeenCalledWith('message', expect.any(Function));
      expect(removeSignal).toHaveBeenCalledWith('abort', expect.any(Function));
      expect(vi.getTimerCount()).toBe(0);
    });

    it('accepts only the correlated same-origin response and settles once', async () => {
      const controller = new AbortController();
      const { post, options, mapResult, onTimeout } = setup(controller.signal);
      const pending = requestViaBridgeChannel(options);
      const reqId = post.mock.calls[0][0].reqId as string;
      reply('unrelated');
      reply(reqId, 'https://untrusted.example');
      expect(mapResult).not.toHaveBeenCalled();
      reply(reqId);
      reply(reqId);
      controller.abort();
      await expect(pending).resolves.toBe('complete');
      expect(mapResult).toHaveBeenCalledOnce();
      expect(onTimeout).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('routes concurrent replies in reverse order with a single temporary listener', async () => {
      const { post, options } = setup();
      const add = vi.spyOn(window, 'addEventListener');
      const remove = vi.spyOn(window, 'removeEventListener');
      const batch = Array.from({ length: 24 }, (_, i) => {
        const controller = new AbortController();
        const result = requestViaBridgeChannel({
          ...options,
          signal: controller.signal,
          onAbort: () => 'cancelled',
        });
        return { result, controller, reqId: post.mock.calls[i][0].reqId };
      });
      batch[1].controller.abort();
      let lookups = 0;
      for (let i = batch.length - 1; i >= 0; i--) {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: window,
            origin: window.location.origin,
            data: {
              type: 'RESULT',
              get reqId() {
                lookups++;
                return batch[i].reqId;
              },
              value: String(i),
            },
          })
        );
      }
      expect(await Promise.all(batch.map(item => item.result))).toEqual(
        batch.map((_, i) => (i === 1 ? 'cancelled' : String(i)))
      );
      expect(vi.getTimerCount()).toBe(0);
      expect(lookups).toBe(batch.length);
      expect(add.mock.calls.filter(([type]) => type === 'message')).toHaveLength(1);
      expect(remove.mock.calls.filter(([type]) => type === 'message')).toHaveLength(1);
    });

    it('rejects a failing decoder instead of leaving a promise pending without its timer', async () => {
      const { post, options, mapResult } = setup();
      mapResult.mockImplementation(() => {
        throw new Error('invalid source response');
      });
      const pending = requestViaBridgeChannel(options);
      const rejection = expect(pending).rejects.toThrow('invalid source response');
      reply(post.mock.calls[0][0].reqId);
      await rejection;
      expect(vi.getTimerCount()).toBe(0);
    });

    it('cleans up when dispatch fails', async () => {
      const { post, options } = setup();
      post.mockImplementation(() => {
        throw new Error('transport unavailable');
      });
      await expect(requestViaBridgeChannel(options)).rejects.toThrow('transport unavailable');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('settles the timeout once and ignores a response after the deadline', async () => {
      const { post, options, onTimeout, mapResult } = setup();
      const pending = requestViaBridgeChannel(options);
      await vi.advanceTimersByTimeAsync(options.timeoutMs);
      await expect(pending).resolves.toBe('timeout');
      reply(post.mock.calls[0][0].reqId);
      expect(onTimeout).toHaveBeenCalledOnce();
      expect(mapResult).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('resolves via onAbort and onDispatchError when callers opt into non-throwing degradation', async () => {
      const controller = new AbortController();
      const { post, options } = setup(controller.signal);
      const pending = requestViaBridgeChannel({
        ...options,
        onAbort: () => 'cancelled-gracefully',
      });
      controller.abort();
      await expect(pending).resolves.toBe('cancelled-gracefully');
      expect(vi.getTimerCount()).toBe(0);

      post.mockImplementation(() => {
        throw new Error('relay closed');
      });
      await expect(
        requestViaBridgeChannel({
          ...options,
          signal: undefined,
          onDispatchError: () => 'dispatch-failed-gracefully',
        })
      ).resolves.toBe('dispatch-failed-gracefully');
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe('clinicalActionsBridge', () => {
  describe('clinical action message lifetime', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });
    it('libera las consultas al cerrar el panel repetidamente', async () => {
      vi.spyOn(window, 'postMessage').mockImplementation(() => {});
      const add = vi.spyOn(window, 'addEventListener');
      const remove = vi.spyOn(window, 'removeEventListener');
      for (let i = 0; i < 30; i++) {
        const controller = new AbortController();
        const result = requestClinicalAction('123', 'list', undefined, controller.signal);
        controller.abort();
        expect((await result).ok).toBe(false);
      }
      expect(vi.getTimerCount()).toBe(0);
      expect(add.mock.calls.filter(([event]) => event === 'message')).toHaveLength(30);
      expect(remove.mock.calls.filter(([event]) => event === 'message')).toHaveLength(30);
    });
    it('ignora una respuesta de otro origen y acepta sólo la solicitud vigente', async () => {
      const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
      const pending = requestClinicalAction('123', 'list');
      const reqId = post.mock.calls[0][0].reqId;
      window.dispatchEvent(
        new MessageEvent('message', {
          source: window,
          origin: 'https://untrusted.example',
          data: { type: 'HHR_RAYEN_CLINICAL_ACTION_RESULT', reqId, ok: true },
        })
      );
      expect(vi.getTimerCount()).toBe(1);
      window.dispatchEvent(
        new MessageEvent('message', {
          source: window,
          origin: window.location.origin,
          data: {
            type: 'HHR_RAYEN_CLINICAL_ACTION_RESULT',
            reqId,
            ok: true,
            entries: [null, { id: 'incomplete' }],
          },
        })
      );
      expect(await pending).toMatchObject({ ok: true, entries: [] });
      expect(vi.getTimerCount()).toBe(0);
    });
    it('conserva el detalle completo de la extensión vigente', async () => {
      const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
      const pending = requestClinicalAction('123', 'detail', 'Primaria:8');
      const reqId = post.mock.calls[0][0].reqId;
      window.dispatchEvent(
        new MessageEvent('message', {
          source: window,
          origin: window.location.origin,
          data: {
            type: 'HHR_RAYEN_CLINICAL_ACTION_RESULT',
            reqId,
            ok: true,
            detail: {
              reason: 'Motivo',
              history: 'Evolución',
              professional: 'Profesional',
              attachments: [],
              careType: 'outpatient',
              patientName: 'Paciente sintético',
              diagnoses: [],
              indications: [],
              physicalExams: [],
              prescriptions: [],
            },
          },
        })
      );
      expect(await pending).toMatchObject({
        detail: { history: 'Evolución', attachments: [] },
      });
    });
    it('transporta el cursor de historia antigua y sólo acepta metadatos de fecha válidos', async () => {
      const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
      const pending = requestClinicalAction('123', 'list', undefined, undefined, '20231007');
      const message = post.mock.calls[0][0];
      expect(message.beforeDate).toBe('20231007');
      window.dispatchEvent(
        new MessageEvent('message', {
          source: window,
          origin: window.location.origin,
          data: {
            type: 'HHR_RAYEN_CLINICAL_ACTION_RESULT',
            reqId: message.reqId,
            ok: true,
            entries: [
              {
                id: '8',
                source: 'Primaria',
                date: '20200115',
                diagnosis: '',
                facility: '',
                type: '',
                windowEnd: '20231007',
              },
            ],
            windowStart: '20201107',
            windowEnd: '20231007',
            nextBeforeDate: '20201106',
          },
        })
      );
      expect(await pending).toMatchObject({
        entries: [{ windowEnd: '20231007' }],
        windowStart: '20201107',
        nextBeforeDate: '20201106',
      });
    });
    it('no deja listeners cuando el envío falla', async () => {
      vi.spyOn(window, 'postMessage').mockImplementation(() => {
        throw new Error('Send failed');
      });
      expect((await requestClinicalAction('123', 'prescription')).ok).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });
    it.each([null, false, 0, { reason: {}, history: '', professional: '' }])(
      'reporta fallo para un detalle inválido %j',
      async detail => {
        const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
        const pending = requestClinicalAction('123', 'detail', 'Primaria:8');
        window.dispatchEvent(
          new MessageEvent('message', {
            source: window,
            origin: window.location.origin,
            data: {
              type: 'HHR_RAYEN_CLINICAL_ACTION_RESULT',
              reqId: post.mock.calls[0][0].reqId,
              ok: true,
              detail,
            },
          })
        );
        expect(await pending).toMatchObject({
          ok: false,
          detail: undefined,
          error: expect.stringContaining('formato inválido'),
        });
        expect(vi.getTimerCount()).toBe(0);
      }
    );
  });
});

describe('clinicalAuthorizationSnapshot', () => {
  const stamp = '2026-10-16T02:00:00.000Z';
  const snapshot = {
    facilityId: 1,
    capturedAt: stamp,
    isComplete: true,
    encounters: [],
    clinicalCoverage: {
      total: 0,
      completed: 0,
      errors: 0,
      headerErrors: 0,
      diagnosisErrors: 0,
      isolationErrors: 0,
    },
  };
  const bundle = {
    id: 'bundle',
    startedAt: stamp,
    completedAt: stamp,
    facilityId: 1,
    dateStart: '2026-10-15',
    dateEnd: '2026-10-16',
    fichaMedicoCapturedAt: stamp,
    gestionCamasCapturedAt: stamp,
    sourceSkewMs: 0,
    egresoRows: [],
  };
  const deliver = (requestId: string, extra = {}, origin = window.location.origin) =>
    window.dispatchEvent(
      new MessageEvent('message', {
        source: window,
        origin,
        data: { type: 'HHR_RAYEN_CENSUS_SNAPSHOT', requestId, snapshot, bundle, ...extra },
      })
    );

  describe('read-only clinical authorization capture', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(stamp));
    });
    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    it('uses the Rapa Nui calendar and preserves the ordinary census request correlation', async () => {
      const post = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined);
      const normalResult = vi.fn();
      const unsubscribe = subscribeToRayenSnapshots(normalResult);
      try {
        const normalId = requestRayenSyncBundle('2026-10-15', '2026-10-16');
        const pending = requestClinicalAuthorizationSnapshot(new AbortController().signal);
        const request = post.mock.calls[1][0];
        expect(request).toMatchObject({ dateStart: '2026-10-15', dateEnd: '2026-10-16' });
        expect(request.requestId).not.toBe(normalId);
        deliver(request.requestId);
        expect(await pending).toEqual(snapshot);
        expect(normalResult).not.toHaveBeenCalled();
        deliver(normalId);
        expect(normalResult).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        unsubscribe();
      }
    });

    it('ignores another request or origin and cancels only its timed-out capture', async () => {
      const post = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined);
      const pending = requestClinicalAuthorizationSnapshot(new AbortController().signal, 10);
      const requestId = post.mock.calls[0][0].requestId;
      deliver('another-request');
      deliver(requestId, {}, 'https://foreign.invalid');
      await vi.advanceTimersByTimeAsync(10);
      expect(await pending).toBeNull();
      expect(post.mock.calls[1][0]).toEqual({ type: 'HHR_RAYEN_CANCEL_SYNC_BUNDLE', requestId });
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each([
      { snapshot: { ...snapshot, isComplete: false } },
      { bundle: { ...bundle, facilityId: 2 } },
      { bundle: { ...bundle, dateEnd: '2026-10-17' } },
      { snapshot: { ...snapshot, capturedAt: '2026-10-16T01:59:59.000Z' } },
    ])('rejects incomplete, mismatched or unbound source evidence', async extra => {
      const post = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined);
      const pending = requestClinicalAuthorizationSnapshot(new AbortController().signal);
      deliver(post.mock.calls[0][0].requestId, extra);
      expect(await pending).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    });

    // The extension forgets the tab's patients five minutes after the last census read.
    it.each([
      { name: 'renewed by a whole census', census: {}, allowed: true, expected: 'ready' },
      { name: 'renewed by a partial census', census: null, allowed: true, expected: 'ready' },
      {
        name: 'patient not in the census',
        census: {},
        allowed: false,
        expected: /no muestra a este/,
      },
      {
        name: 'census not read',
        census: null,
        allowed: false,
        expected: /leer el censo de Eloísa/,
      },
    ])(
      'reads the balance once more with the permit $name',
      async ({ census, allowed, expected }) => {
        let asked = 0;
        let censusReads = 0;
        vi.spyOn(window, 'postMessage').mockImplementation(((message: Record<string, string>) => {
          const reply = (data: Record<string, unknown>) =>
            window.dispatchEvent(
              new MessageEvent('message', {
                source: window,
                origin: window.location.origin,
                data: { reqId: message.reqId, ...data },
              })
            );
          const ready = { status: 'ready', message: '' };
          if (message.type === 'HHR_RAYEN_EXTENSION_HEALTH_REQUEST')
            reply({
              type: 'HHR_RAYEN_EXTENSION_HEALTH_RESULT',
              report: {
                version: '1.0.0',
                protocolVersion: 5,
                capabilities: ['fluid-balance-entries'],
                checkedAt: stamp,
                fichaMedico: ready,
                gestionCamas: ready,
              },
            });
          if (message.type === 'HHR_RAYEN_FLUID_BALANCE_REQUEST') {
            asked += 1;
            reply({
              type: 'HHR_RAYEN_FLUID_BALANCE_RESULT',
              censusDate: message.fecha,
              ...(allowed && censusReads > 0
                ? { entries: [], windowStartIsoDay: '2026-10-07' }
                : { error: 'No autorizado', errorCode: 'episode_not_authorized' }),
            });
          }
          if (message.requestId?.startsWith('clinical-authorization-')) {
            censusReads += 1;
            deliver(message.requestId, census ?? { type: 'HHR_RAYEN_IMPORT_ERROR' });
          }
        }) as typeof window.postMessage);
        const result = await readStayFluidBalance({
          encounterId: '142040',
          censusDate: '2026-10-15',
          lookbackDays: 8,
        });
        if (expected === 'ready') expect(result).toMatchObject({ status: 'ready', records: [] });
        else
          expect(result).toMatchObject({
            status: 'error',
            message: expect.stringMatching(expected),
          });
        expect([asked, censusReads]).toEqual([2, 1]);
      }
    );

    it('does not start a cancelled capture and cleans up a broken message transport', async () => {
      const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {
        throw new Error('Relay gone');
      });
      const controller = new AbortController();
      controller.abort();
      await expect(requestClinicalAuthorizationSnapshot(controller.signal)).rejects.toMatchObject({
        name: 'AbortError',
      });
      expect(post).not.toHaveBeenCalled();
      expect(await requestClinicalAuthorizationSnapshot(new AbortController().signal)).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe('clinicalPanelBridge', () => {
  describe('clinical panel request lifetime', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });
    it('forwards and returns confirmed admission coverage and historical vital forms', async () => {
      const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
      const pending = requestClinicalPanel('101', 30000, undefined, { historyFrom: '2026-07-13' });
      const request = post.mock.calls[0][0];
      expect(request).toMatchObject({ encId: '101', historyFrom: '2026-07-13' });
      window.dispatchEvent(
        new MessageEvent('message', {
          source: window,
          origin: window.location.origin,
          data: {
            type: RAYEN_CLINICAL_PANEL_RESULT_TYPE,
            reqId: request.reqId,
            historyFrom: '2026-07-13',
            events: [],
            forms: [{ formCodigo: 'VITAL_SIGNS' }],
            formError: 'Advertencia sintética',
          },
        })
      );
      expect(await pending).toMatchObject({
        historyFrom: '2026-07-13',
        forms: [{ formCodigo: 'VITAL_SIGNS' }],
        formError: 'Advertencia sintética',
      });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('releases its message listener and timeout immediately when closed', async () => {
      const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
      const remove = vi.spyOn(window, 'removeEventListener');
      const controller = new AbortController();
      const pending = requestClinicalPanel('episode-a', 30000, controller.signal);
      expect(post).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(1);
      controller.abort();
      expect(remove).toHaveBeenCalledWith('message', expect.any(Function));
      expect(vi.getTimerCount()).toBe(0);
      expect((await pending).error).toBeTruthy();
    });

    it('forwards the requested section and keeps a deferred document list distinct from an empty one', async () => {
      const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
      const reply = (index: number, content: object) =>
        window.dispatchEvent(
          new MessageEvent('message', {
            source: window,
            origin: window.location.origin,
            data: {
              type: RAYEN_CLINICAL_PANEL_RESULT_TYPE,
              reqId: post.mock.calls[index][0].reqId,
              ...content,
            },
          })
        );
      const clinical = requestClinicalPanel('episode-a', undefined, undefined, {
        section: 'clinical',
      });
      expect(post.mock.calls[0][0]).toMatchObject({ encId: 'episode-a', section: 'clinical' });
      reply(0, { events: [], documentsDeferred: true });
      expect(await clinical).toMatchObject({ documents: undefined, documentsDeferred: true });

      const documents = requestClinicalPanel('episode-a', undefined, undefined, {
        section: 'documents',
      });
      expect(post.mock.calls[1][0]).toMatchObject({ encId: 'episode-a', section: 'documents' });
      reply(1, { documents: [] });
      expect(await documents).toMatchObject({ documents: [] });
    });

    it('does not dispatch an already cancelled request', async () => {
      const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
      const controller = new AbortController();
      controller.abort();
      expect(
        (await requestClinicalPanel('episode-a', 30000, controller.signal)).error
      ).toBeTruthy();
      expect(post).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('does not accumulate listeners or timers across 30 open/close cycles', async () => {
      vi.spyOn(window, 'postMessage').mockImplementation(() => {});
      const add = vi.spyOn(window, 'addEventListener');
      const remove = vi.spyOn(window, 'removeEventListener');
      for (let cycle = 0; cycle < 30; cycle++) {
        const controller = new AbortController();
        const pending = requestClinicalPanel('synthetic-episode', 30000, controller.signal);
        controller.abort();
        await pending;
      }
      const added = add.mock.calls
        .filter(([event]) => event === 'message')
        .map(([, listener]) => listener);
      const removed = remove.mock.calls
        .filter(([event]) => event === 'message')
        .map(([, listener]) => listener);
      expect(added).toHaveLength(30);
      expect(removed).toEqual(added);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('accepts only the matching response from this window and cleans up on success', async () => {
      const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
      const pending = requestClinicalPanel('episode-a');
      const reqId = post.mock.calls[0][0].reqId;
      const reply = (source: Window | null, id = reqId, origin = window.location.origin) =>
        window.dispatchEvent(
          new MessageEvent('message', {
            source,
            origin,
            data: { type: RAYEN_CLINICAL_PANEL_RESULT_TYPE, reqId: id, events: [], documents: [] },
          })
        );
      reply(null);
      reply(window, 'old-request');
      reply(window, reqId, 'https://untrusted.example');
      expect(vi.getTimerCount()).toBe(1);
      reply(window);
      expect(await pending).toMatchObject({ events: [], documents: [] });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('cleans up on timeout and on dispatch failure', async () => {
      const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
      const remove = vi.spyOn(window, 'removeEventListener');
      const pending = requestClinicalPanel('episode-a', 50);
      await vi.advanceTimersByTimeAsync(50);
      expect((await pending).error).toContain('Tiempo de espera');
      post.mockImplementation(() => {
        throw new Error('dispatch unavailable');
      });
      expect((await requestClinicalPanel('episode-b')).error).toBeTruthy();
      expect(remove).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('retries once automatically on transient extension/backend panel errors and never retries auth failures', async () => {
      const post = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
      const reply = (index: number, content: object) =>
        window.dispatchEvent(
          new MessageEvent('message', {
            source: window,
            origin: window.location.origin,
            data: {
              type: RAYEN_CLINICAL_PANEL_RESULT_TYPE,
              reqId: post.mock.calls[index][0].reqId,
              ...content,
            },
          })
        );

      const transient = requestClinicalPanel('episode-transient', 30000);
      expect(post).toHaveBeenCalledTimes(1);
      reply(0, {
        events: [],
        error:
          'Falló la descarga del panel clínico: plan de cuidados: HTTP 503 [HHR_PANEL_V1;care:failed:401ms]',
      });
      await vi.advanceTimersByTimeAsync(450);
      expect(post).toHaveBeenCalledTimes(2);
      reply(1, { events: [{ publishDatetime: '2026-12-23T12:00:00', evolutionResume: [] }] });
      expect(await transient).toMatchObject({
        error: undefined,
        events: [{ publishDatetime: '2026-12-23T12:00:00' }],
      });

      // Document section retries both documentError and top-level transport error (e.g. closed SW channel).
      const docClosedChannel = requestClinicalPanel('episode-doc', 30000, undefined, {
        section: 'documents',
      });
      expect(post).toHaveBeenCalledTimes(3);
      reply(2, {
        events: [],
        error: 'The message channel closed before a response was received',
      });
      await vi.advanceTimersByTimeAsync(450);
      expect(post).toHaveBeenCalledTimes(4);
      reply(3, { events: [], documents: [] });
      expect(await docClosedChannel).toMatchObject({ documents: [] });

      const expired = requestClinicalPanel('episode-expired', 30000);
      expect(post).toHaveBeenCalledTimes(5);
      reply(4, {
        events: [],
        error:
          'Falló la descarga del panel clínico: plan de cuidados: HTTP 401 [HHR_PANEL_V1;care:failed:10ms]',
      });
      await vi.advanceTimersByTimeAsync(600);
      expect(post).toHaveBeenCalledTimes(5);
      expect((await expired).error).toContain('HTTP 401');
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
