import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FirebaseApp } from 'firebase/app';
import { defaultFirebaseConfigRuntimeAdapter } from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';
import {
  fetchDicomInstance,
  fetchDicomStudy,
} from '@/features/radiology/services/mmradDicomService';
import { createDicomDownloadQueue } from '@/features/radiology/services/dicomDownloadQueue';
import {
  DicomOriginalTooLargeError,
  DicomTicketExpiredError,
  DicomTransferError,
} from '@/features/radiology/services/dicomLoadState';

vi.mock('@/services/auth/authRequestHeaders', () => ({
  resolveCurrentUserAuthHeaders: async () => ({ Authorization: 'Bearer synthetic-id-token' }),
}));

const SANTIAGO =
  'https://southamerica-west1-demo-hhr-radiology.cloudfunctions.net/mmradDicomSantiago';
const OVERSIZED_BYTES = 31_000_000;
const ORIGINAL = new Uint8Array([68, 73, 67, 77, 1, 2, 3]);
const tooLargeResponse = (bytes: number | undefined = OVERSIZED_BYTES) =>
  new Response(
    JSON.stringify({ error: 'Synthetic', code: 'too-large', ...(bytes ? { bytes } : {}) }),
    { status: 413 }
  );
const dicom = () =>
  new Response(ORIGINAL, {
    headers: { 'Content-Type': 'application/dicom', 'Server-Timing': 'upstream;dur=900' },
  });
const santiagoMock = (handler: (init: RequestInit) => Promise<Response>) =>
  vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe(SANTIAGO);
    return handler(init);
  });
const tooLargeMessage =
  /^No se pudo traer completa esta imagen \(31,0 MB\)\. .*«MMRAD».*Universitas/;

beforeEach(() => {
  vi.spyOn(defaultFirebaseConfigRuntimeAdapter, 'getOptionalApp').mockReturnValue({
    options: { projectId: 'demo-hhr-radiology' },
  } as unknown as FirebaseApp);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('direct MMRAD DICOM study and instance requests via Santiago', () => {
  it('fetches study metadata directly from mmradDicomSantiago', async () => {
    const fetchMock = santiagoMock(
      async () =>
        new Response(
          JSON.stringify({
            uid: '1.2.826.0.1.3680043.8.498.1',
            patientId: '111111111',
            modality: 'CR',
            series: [{ uid: '1.2.3', instances: [{ sopInstanceUid: '1.2.3.1', ticket: 't1' }] }],
          }),
          { headers: { 'Content-Type': 'application/json' } }
        )
    );
    vi.stubGlobal('fetch', fetchMock);
    const study = await fetchDicomStudy(
      'https://ris.mmrad.cl/informeImagenes?id=1',
      '11.111.111-1',
      new AbortController().signal
    );
    expect(study.uid).toBe('1.2.826.0.1.3680043.8.498.1');
    expect(fetchMock).toHaveBeenCalledOnce();
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({
      action: 'metadata',
      link: 'https://ris.mmrad.cl/informeImagenes?id=1',
      patientId: '11.111.111-1',
    });
  });

  it('brings an original directly from mmradDicomSantiago in a single hop', async () => {
    const fetchMock = santiagoMock(async () => dicom());
    vi.stubGlobal('fetch', fetchMock);
    const timing = vi.fn();
    const bytes = await fetchDicomInstance(
      'synthetic-ticket',
      new AbortController().signal,
      timing
    );
    expect(bytes).toEqual(ORIGINAL);
    expect(fetchMock).toHaveBeenCalledOnce();
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init).toMatchObject({
      method: 'POST',
      cache: 'no-store',
      credentials: 'omit',
      headers: { Authorization: 'Bearer synthetic-id-token' },
    });
    expect(JSON.parse(String(init.body))).toEqual({
      action: 'instance',
      ticket: 'synthetic-ticket',
    });
    expect(timing).toHaveBeenCalledWith(
      expect.objectContaining({ upstream: 900, upstreamSamples: 1 }),
      ORIGINAL.length
    );
  });

  it('reports DicomOriginalTooLargeError when Santiago responds 413 too-large', async () => {
    vi.stubGlobal(
      'fetch',
      santiagoMock(async () => tooLargeResponse())
    );
    const result = fetchDicomInstance('synthetic-ticket', new AbortController().signal);
    await expect(result).rejects.toBeInstanceOf(DicomOriginalTooLargeError);
    await expect(result).rejects.toMatchObject({ transient: false, message: tooLargeMessage });

    vi.stubGlobal(
      'fetch',
      santiagoMock(async () => tooLargeResponse(undefined))
    );
    await expect(
      fetchDicomInstance('synthetic-ticket', new AbortController().signal)
    ).rejects.toMatchObject({ message: /^No se pudo traer completa esta imagen\. / });
  });

  it('classifies transient 503/network failures and ticket-expired 403 for retry or renewal', async () => {
    vi.stubGlobal(
      'fetch',
      santiagoMock(async () => new Response('{}', { status: 503, headers: { 'Retry-After': '4' } }))
    );
    const busy = fetchDicomInstance('synthetic-ticket', new AbortController().signal);
    await expect(busy).rejects.toMatchObject({ transient: true, retryAfterMs: 4000 });
    await expect(busy).rejects.not.toBeInstanceOf(DicomOriginalTooLargeError);

    const interrupted = new Response(
      new ReadableStream({ pull: controller => controller.error(new TypeError('network lost')) }),
      { headers: { 'Content-Type': 'application/dicom' } }
    );
    vi.stubGlobal(
      'fetch',
      santiagoMock(async () => interrupted)
    );
    await expect(
      fetchDicomInstance('synthetic-ticket', new AbortController().signal)
    ).rejects.toMatchObject({ transient: true, message: 'La conexión DICOM falló temporalmente.' });

    vi.stubGlobal(
      'fetch',
      santiagoMock(
        async () =>
          new Response(JSON.stringify({ error: 'x', code: 'ticket-expired' }), { status: 403 })
      )
    );
    await expect(
      fetchDicomInstance('synthetic-ticket', new AbortController().signal)
    ).rejects.toBeInstanceOf(DicomTicketExpiredError);
  });

  it('respects the prefetch room limit when reading response bytes', async () => {
    vi.stubGlobal(
      'fetch',
      santiagoMock(async () => dicom())
    );
    await expect(
      fetchDicomInstance('synthetic-ticket', new AbortController().signal, undefined, 3)
    ).rejects.toThrow('El original supera el espacio disponible para precarga.');
  });

  it('stops at once when the viewer cancels the Santiago download', async () => {
    const fetchMock = santiagoMock(
      ({ signal }) =>
        new Promise<Response>((_resolve, reject) => {
          signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
        })
    );
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    const task = fetchDicomInstance('synthetic-ticket', controller.signal);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    controller.abort();
    await expect(task).rejects.toMatchObject({ name: 'AbortError' });
    await expect(task).rejects.not.toBeInstanceOf(DicomTransferError);
  });

  it('lets the series queue retry transient Santiago failures and stop on fatal errors', async () => {
    let santiagoCalls = 0;
    vi.stubGlobal(
      'fetch',
      santiagoMock(async () =>
        ++santiagoCalls === 1 ? new Response('{}', { status: 502 }) : dicom()
      )
    );
    const ready = await new Promise<string>((resolve, reject) => {
      const queue = createDicomDownloadQueue(
        1,
        new AbortController().signal,
        index => fetchDicomInstance(`synthetic-ticket-${index}`, new AbortController().signal),
        async index => `synthetic-image-${index}`,
        reject,
        () => undefined
      );
      void queue.request(0).then(resolve, reject);
    });
    expect(ready).toBe('synthetic-image-0');
    expect(santiagoCalls).toBe(2);

    vi.stubGlobal(
      'fetch',
      santiagoMock(async () => tooLargeResponse())
    );
    const fatal = await new Promise<unknown>(resolve => {
      createDicomDownloadQueue(
        1,
        new AbortController().signal,
        index => fetchDicomInstance(`synthetic-ticket-${index}`, new AbortController().signal),
        async index => `synthetic-image-${index}`,
        resolve,
        () => undefined
      );
    });
    expect(fatal).toMatchObject({ message: tooLargeMessage });
  });
});
