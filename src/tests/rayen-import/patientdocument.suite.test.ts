// @vitest-environment jsdom
import '~/eloisa-extension/centro/hhr-prescription-ui-lifecycle.js';
import { cleanupContent } from './prescriptionContentHarness';
import {
  RAYEN_PATIENT_DOCUMENT_OPEN_REQUEST_TYPE,
  RAYEN_PATIENT_DOCUMENT_OPEN_RESULT_TYPE,
  requestPatientDocumentOpen,
} from '@/features/rayen-import/bridge/clinicalPanelBridge';
import {
  cancelRayenSyncBundleRequest,
  isRayenCensusSnapshot,
  RAYEN_IMPORT_ERROR_MESSAGE_TYPE,
  requestRayenSyncBundle,
  subscribeToRayenImportErrors,
  subscribeToRayenSnapshots,
} from '@/features/rayen-import/bridge/rayenSnapshotBridge';
import {
  RAYEN_STATISTICAL_DISCHARGE_EVIDENCE_REQUEST_TYPE,
  RAYEN_STATISTICAL_DISCHARGE_EVIDENCE_RESULT_TYPE,
  requestStatisticalDischargeEvidence,
} from '@/features/rayen-import/bridge/statisticalDischargeEvidenceBridge';
import type { RayenCensusSnapshot } from '@/features/rayen-import/contracts/rayenSnapshot';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('patientDocumentOpenBridge', () => {
  describe('patient document open bridge', () => {
    it('asks the extension to open only the selected opaque document id', async () => {
      const posted: Record<string, unknown>[] = [];
      const capture = (event: MessageEvent) => posted.push(event.data as Record<string, unknown>);
      window.addEventListener('message', capture);
      const pending = requestPatientDocumentOpen('141121', 'id:10');
      await vi.waitFor(() =>
        expect(posted.some(item => item.type === RAYEN_PATIENT_DOCUMENT_OPEN_REQUEST_TYPE)).toBe(
          true
        )
      );
      const outgoing = posted.find(item => item.type === RAYEN_PATIENT_DOCUMENT_OPEN_REQUEST_TYPE)!;
      window.removeEventListener('message', capture);
      expect(outgoing).toMatchObject({ encId: '141121', documentId: 'id:10' });
      expect(outgoing).not.toHaveProperty('url');

      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: {
            type: RAYEN_PATIENT_DOCUMENT_OPEN_RESULT_TYPE,
            reqId: outgoing.reqId,
            ok: true,
            opened: true,
          },
        })
      );
      await expect(pending).resolves.toEqual({ ok: true, opened: true, error: undefined });
    });

    it('rejects missing episode or document ids before crossing the bridge', async () => {
      await expect(requestPatientDocumentOpen('', 'id:10')).resolves.toMatchObject({
        ok: false,
        opened: false,
      });
      await expect(requestPatientDocumentOpen('141121', '')).resolves.toMatchObject({
        ok: false,
        opened: false,
      });
    });
  });

  describe('patient document open completion', () => {
    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    it('returns a failure and removes the listener when sending throws', async () => {
      vi.useFakeTimers();
      const remove = vi.spyOn(window, 'removeEventListener');
      vi.spyOn(window, 'postMessage').mockImplementation(() => {
        throw new Error('synthetic send failure');
      });
      await expect(requestPatientDocumentOpen('episode-test', 'id:10')).resolves.toMatchObject({
        ok: false,
        opened: false,
      });
      expect(remove).toHaveBeenCalledWith('message', expect.any(Function));
      expect(vi.getTimerCount()).toBe(0);
    });

    it('ignores replies with an incorrect origin, source or request id', async () => {
      vi.useFakeTimers();
      const post = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined);
      const pending = requestPatientDocumentOpen('episode-test', 'id:10');
      const outgoing = post.mock.calls[0][0] as { reqId: string };
      let finished = false;
      void pending.then(() => {
        finished = true;
      });
      const reply = {
        type: RAYEN_PATIENT_DOCUMENT_OPEN_RESULT_TYPE,
        reqId: outgoing.reqId,
        ok: true,
        opened: true,
      };
      for (const event of [
        new MessageEvent('message', {
          origin: 'https://invalid.example',
          source: window,
          data: reply,
        }),
        new MessageEvent('message', { origin: window.location.origin, source: null, data: reply }),
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: { ...reply, reqId: 'other-request' },
        }),
      ]) {
        window.dispatchEvent(event);
        await Promise.resolve();
        expect(finished).toBe(false);
      }
      window.dispatchEvent(
        new MessageEvent('message', { origin: window.location.origin, source: window, data: reply })
      );
      await expect(pending).resolves.toMatchObject({ ok: true, opened: true });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('cleans up even when the extension responds synchronously during sending', async () => {
      vi.useFakeTimers();
      vi.spyOn(window, 'postMessage').mockImplementation(message => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            source: window,
            data: {
              type: RAYEN_PATIENT_DOCUMENT_OPEN_RESULT_TYPE,
              reqId: message.reqId,
              ok: true,
              opened: true,
            },
          })
        );
      });
      await expect(requestPatientDocumentOpen('episode-test', 'id:10')).resolves.toMatchObject({
        ok: true,
        opened: true,
      });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('removes the listener on timeout and ignores late duplicate replies', async () => {
      vi.useFakeTimers();
      const remove = vi.spyOn(window, 'removeEventListener');
      const post = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined);
      const pending = requestPatientDocumentOpen('episode-test', 'id:10', 20_000);
      await vi.advanceTimersByTimeAsync(20_000);
      await expect(pending).resolves.toMatchObject({ ok: false, opened: false });
      const outgoing = post.mock.calls[0][0] as { reqId: string };
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: {
            type: RAYEN_PATIENT_DOCUMENT_OPEN_RESULT_TYPE,
            reqId: outgoing.reqId,
            ok: true,
            opened: true,
          },
        })
      );
      expect(remove).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe('prescriptionOrphanModalExtension', () => {
  describe('orphaned clinical modal recovery', () => {
    afterEach(cleanupContent);

    it('preserva el modal previo y reintenta al cerrarlo', async () => {
      document.body.innerHTML = '<div id="hhr-prescription-print-modal"></div>';
      const runtime = (
        globalThis as typeof globalThis & {
          HhrPrescriptionUiLifecycle: {
            create: () => {
              preparePrevious: () => boolean;
              waitForModalClosure: (callback: () => void) => void;
            };
          };
        }
      ).HhrPrescriptionUiLifecycle.create();
      expect(runtime.preparePrevious()).toBe(false);
      const retry = vi.fn();
      runtime.waitForModalClosure(retry);
      expect(retry).not.toHaveBeenCalled();
      document.body.innerHTML = '';
      await vi.waitFor(() => expect(retry).toHaveBeenCalledOnce());
      expect(runtime.preparePrevious()).toBe(true);
    });

    it('retira un diagnóstico de conexión huérfano sin bloquear la nueva interfaz', () => {
      document.body.innerHTML =
        '<div id="hhr-prescription-print-modal" data-active-module="connection"></div>' +
        '<aside id="hhr-clinical-operations-bar"></aside>';
      const runtime = (
        globalThis as typeof globalThis & {
          HhrPrescriptionUiLifecycle: { create: () => { preparePrevious: () => boolean } };
        }
      ).HhrPrescriptionUiLifecycle.create();
      expect(runtime.preparePrevious()).toBe(true);
      expect(document.getElementById('hhr-prescription-print-modal')).toBeNull();
      expect(document.getElementById('hhr-clinical-operations-bar')).toBeNull();
    });

    it('reintenta liberar una interfaz anterior cuando el panel de conexión la bloquea', () => {
      document.body.innerHTML =
        '<div id="hhr-prescription-print-modal" data-active-module="connection"></div>';
      const dispose = vi.fn(() => !document.getElementById('hhr-prescription-print-modal'));
      (
        globalThis as typeof globalThis & {
          __hhrPrescriptionPrintRuntime?: { dispose: () => boolean };
        }
      ).__hhrPrescriptionPrintRuntime = { dispose };
      const runtime = (
        globalThis as typeof globalThis & {
          HhrPrescriptionUiLifecycle: { create: () => { preparePrevious: () => boolean } };
        }
      ).HhrPrescriptionUiLifecycle.create();
      expect(runtime.preparePrevious()).toBe(true);
      expect(dispose).toHaveBeenCalledTimes(2);
      expect(document.getElementById('hhr-prescription-print-modal')).toBeNull();
    });

    it('continúa si la interfaz previa no puede disponer sus controles y no hay edición clínica', () => {
      document.body.innerHTML = '<aside id="hhr-clinical-operations-bar"></aside>';
      const dispose = vi.fn(() => {
        throw new Error('old extension context invalidated');
      });
      (
        globalThis as typeof globalThis & {
          __hhrPrescriptionPrintRuntime?: { dispose: () => boolean };
        }
      ).__hhrPrescriptionPrintRuntime = { dispose };
      const runtime = (
        globalThis as typeof globalThis & {
          HhrPrescriptionUiLifecycle: { create: () => { preparePrevious: () => boolean } };
        }
      ).HhrPrescriptionUiLifecycle.create();
      expect(runtime.preparePrevious()).toBe(true);
      expect(document.getElementById('hhr-clinical-operations-bar')).toBeNull();
    });

    it('conserva un formulario clínico si falla la disposición del contexto anterior', () => {
      document.body.innerHTML =
        '<div id="hhr-prescription-print-modal" data-active-module="vitals"></div>';
      (
        globalThis as typeof globalThis & {
          __hhrPrescriptionPrintRuntime?: { dispose: () => boolean };
        }
      ).__hhrPrescriptionPrintRuntime = {
        dispose: () => {
          throw new Error('old context');
        },
      };
      const runtime = (
        globalThis as typeof globalThis & {
          HhrPrescriptionUiLifecycle: { create: () => { preparePrevious: () => boolean } };
        }
      ).HhrPrescriptionUiLifecycle.create();
      expect(runtime.preparePrevious()).toBe(false);
      expect(document.getElementById('hhr-prescription-print-modal')).not.toBeNull();
    });
  });
});

describe('rayenImportErrorBridge', () => {
  describe('Rayen import error bridge', () => {
    it('delivers only the error correlated to the active sync request', () => {
      const handler = vi.fn();
      const unsubscribe = subscribeToRayenImportErrors(handler);
      const requestId = requestRayenSyncBundle('2026-07-24', '2026-07-25');

      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: {
            type: RAYEN_IMPORT_ERROR_MESSAGE_TYPE,
            error: 'Error legado sin correlación.',
          },
        })
      );
      expect(handler).not.toHaveBeenCalled();

      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: {
            type: RAYEN_IMPORT_ERROR_MESSAGE_TYPE,
            requestId,
            error: 'No hay una pestaña de Ficha Médico abierta.',
          },
        })
      );

      expect(handler).toHaveBeenCalledWith(
        'No hay una pestaña de Ficha Médico abierta.',
        requestId,
        undefined,
        undefined
      );
      const nextRequestId = requestRayenSyncBundle('2026-07-24', '2026-07-25');
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: {
            type: RAYEN_IMPORT_ERROR_MESSAGE_TYPE,
            requestId: nextRequestId,
            error: 'Tiempo de espera agotado.',
            timeoutStage: 'ficha_main_relay',
            captureRetries: 1,
          },
        })
      );
      expect(handler).toHaveBeenLastCalledWith(
        'Tiempo de espera agotado.',
        nextRequestId,
        'ficha_main_relay',
        1
      );
      unsubscribe();
    });
  });
});

describe('rayenSnapshotBoundary', () => {
  const snapshot: RayenCensusSnapshot = {
    facilityId: 1342,
    capturedAt: '2026-07-24T10:00:01.000Z',
    isComplete: true,
    clinicalCoverage: {
      total: 1,
      completed: 1,
      errors: 0,
      headerErrors: 0,
      diagnosisErrors: 0,
      isolationErrors: 0,
    },
    encounters: [
      {
        encounterId: 'episode-synthetic',
        run: 'TEST-0001',
        firstGivenName: 'Caso',
        firstFamilyName: 'Sintético',
      },
    ],
  };
  const bundle = {
    id: 'sync-synthetic',
    startedAt: '2026-07-24T10:00:00.000Z',
    completedAt: '2026-07-24T10:00:05.000Z',
    facilityId: 1342,
    dateStart: '2026-07-24',
    dateEnd: '2026-07-25',
    fichaMedicoCapturedAt: snapshot.capturedAt,
    gestionCamasCapturedAt: '2026-07-24T10:00:04.000Z',
    sourceSkewMs: 3000,
    egresoRows: [],
  };
  const failedCoverage = {
    total: 1,
    completed: 0,
    errors: 1,
    headerErrors: 0,
    diagnosisErrors: 0,
    isolationErrors: 1,
  };

  describe('snapshot contract before clinical mapping', () => {
    it('accepts error-free coverage and a deliberately partial legacy snapshot', () => {
      expect(isRayenCensusSnapshot(snapshot)).toBe(true);
      expect(
        isRayenCensusSnapshot({ ...snapshot, isComplete: false, clinicalCoverage: undefined })
      ).toBe(true);
      expect(
        isRayenCensusSnapshot({ ...snapshot, isComplete: undefined, clinicalCoverage: undefined })
      ).toBe(true);
      expect(
        isRayenCensusSnapshot({ ...snapshot, isComplete: false, clinicalCoverage: failedCoverage })
      ).toBe(true);
    });

    it.each([
      { ...snapshot, clinicalCoverage: undefined },
      { ...snapshot, clinicalCoverage: failedCoverage },
      {
        ...snapshot,
        clinicalCoverage: { ...failedCoverage, isolationErrors: 0, diagnosisErrors: 1 },
      },
      { ...snapshot, clinicalCoverage: { ...failedCoverage, isolationErrors: 0, headerErrors: 1 } },
      { ...snapshot, clinicalCoverage: { ...snapshot.clinicalCoverage, total: 0, completed: 0 } },
      { ...snapshot, isComplete: 'true' },
      { ...snapshot, capturedAt: '2026-02-31T10:00:00Z' },
      { ...snapshot, facilityId: Number.NaN },
    ])('rejects inconsistent completeness or capture metadata (%#)', candidate => {
      expect(isRayenCensusSnapshot(candidate)).toBe(false);
    });

    it.each([
      'nextGivenNames',
      'secondFamilyName',
      'birthDate',
      'administrativeSex',
      'gender',
      'service',
      'room',
      'bed',
      'clinicalCribParentBedId',
      'admissionDatetime',
      'diagnosis',
      'diagnosisCode',
      'diagnosisDescription',
      'dischargeDatetime',
      'isolationType',
      'isolationMicroorganism',
      'treatingPhysicianId',
      'treatingPhysicianName',
      'hasMedicalDischarge',
      'hasNurseDischarge',
      'isDead',
      'isIsolated',
      'isGes',
    ])('rejects a non-contract type for %s', field => {
      for (const value of [42, null, {}, []]) {
        expect(
          isRayenCensusSnapshot({
            ...snapshot,
            encounters: [{ ...snapshot.encounters[0], [field]: value }],
          })
        ).toBe(false);
      }
    });

    it.each(['birthDate', 'admissionDatetime', 'dischargeDatetime'])(
      'rejects impossible %s',
      field => {
        expect(
          isRayenCensusSnapshot({
            ...snapshot,
            encounters: [{ ...snapshot.encounters[0], [field]: '2026-02-31T10:00:00Z' }],
          })
        ).toBe(false);
      }
    );

    it('rejects a string pretending to be an isolation boolean', () => {
      expect(
        isRayenCensusSnapshot({
          ...snapshot,
          encounters: [{ ...snapshot.encounters[0], isIsolated: 'false' }],
        })
      ).toBe(false);
    });

    it.each([
      { ...snapshot, clinicalCoverage: failedCoverage },
      { ...snapshot, clinicalCoverage: undefined },
      { ...snapshot, encounters: [{ ...snapshot.encounters[0], diagnosisCode: 42 }] },
      { ...snapshot, isComplete: false, clinicalCoverage: failedCoverage },
    ])(
      'blocks invalid capture before the mapper and preserves request correlation (%#)',
      invalid => {
        const mapper = vi.fn(rayenToPatientData);
        const handler = vi.fn((capture: RayenCensusSnapshot) => mapper(capture.encounters[0]));
        const unsubscribe = subscribeToRayenSnapshots(handler);
        const requestId = requestRayenSyncBundle(bundle.dateStart, bundle.dateEnd);
        const deliver = (capture: unknown) =>
          window.dispatchEvent(
            new MessageEvent('message', {
              source: window,
              origin: window.location.origin,
              data: { type: 'HHR_RAYEN_CENSUS_SNAPSHOT', requestId, snapshot: capture, bundle },
            })
          );
        try {
          deliver(invalid);
          expect(handler).not.toHaveBeenCalled();
          expect(mapper).not.toHaveBeenCalled();
          deliver(snapshot);
          expect(handler).toHaveBeenCalledOnce();
          expect(mapper).toHaveBeenCalledOnce();
        } finally {
          unsubscribe();
          cancelRayenSyncBundleRequest(requestId);
        }
      }
    );
  });
});

describe('statisticalDischargeEvidenceBridge', () => {
  describe('statistical discharge evidence bridge', () => {
    afterEach(() => vi.restoreAllMocks());

    it('correlates one exact episode response and ignores foreign window messages', async () => {
      const post = vi.spyOn(window, 'postMessage');
      const pending = requestStatisticalDischargeEvidence('142083', 1000);
      const request = post.mock.calls.find(
        ([message]) =>
          (message as { type?: string }).type === RAYEN_STATISTICAL_DISCHARGE_EVIDENCE_REQUEST_TYPE
      )?.[0] as { reqId: string };

      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            type: RAYEN_STATISTICAL_DISCHARGE_EVIDENCE_RESULT_TYPE,
            reqId: 'otro',
            base64: 'incorrecto',
          },
          origin: window.location.origin,
          source: window,
        })
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            type: RAYEN_STATISTICAL_DISCHARGE_EVIDENCE_RESULT_TYPE,
            reqId: request.reqId,
            base64: 'JVBERg==',
          },
          origin: window.location.origin,
          source: window,
        })
      );

      await expect(pending).resolves.toEqual({ base64: 'JVBERg==', error: undefined });
    });

    it('rejects an invalid encounter before posting', async () => {
      const post = vi.spyOn(window, 'postMessage');
      await expect(requestStatisticalDischargeEvidence('../otro')).resolves.toEqual({
        base64: '',
        error: 'El episodio clínico no es válido.',
      });
      expect(post).not.toHaveBeenCalled();
    });
  });
});
