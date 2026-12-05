// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestClinicalAction } from '@/features/rayen-import/bridge/clinicalActionsBridge';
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
