// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  downloadSyslabPdfBundleThroughExtension,
  fetchSyslabDetailsThroughExtension,
  openSyslabLoginWindow,
  openSyslabPdfThroughExtension,
  requestSyslabExtensionStatus,
  searchSyslabThroughExtension,
} from '@/features/laboratory/services/syslabExtensionBridge';

const BATCH_ID = '123e4567-e89b-12d3-a456-426614174000';
const OPAQUE_LINK = `hhr-syslab-extension://batch/${BATCH_ID}/exam/43091284`;

const installBridgeResponse = (
  responder: (request: Record<string, unknown>) => Record<string, unknown>
) =>
  vi.spyOn(window, 'postMessage').mockImplementation(message => {
    const request = message as Record<string, unknown>;
    const resultType = String(request.type).replace('_REQUEST', '_RESULT');
    queueMicrotask(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: window,
          origin: window.location.origin,
          data: {
            type: resultType,
            reqId: request.reqId,
            response: responder(request),
          },
        })
      );
    });
  });

describe('Syslab extension page bridge', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('stops discovery after 250 ms when no updated extension acknowledges the probe', async () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'postMessage').mockImplementation(() => undefined);
    const pending = requestSyslabExtensionStatus(4_500, true);
    await vi.advanceTimersByTimeAsync(250);
    await expect(pending).resolves.toMatchObject({ bridgeAvailable: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([500, undefined])(
    'allows an acknowledged probe to finish, with a bounded timeout (%s)',
    async responseDelay => {
      vi.useFakeTimers();
      vi.spyOn(window, 'postMessage').mockImplementation(message => {
        const request = message as Record<string, unknown>;
        const receive = (type: string, response?: Record<string, unknown>) =>
          window.dispatchEvent(
            new MessageEvent('message', {
              source: window,
              origin: window.location.origin,
              data: { type, reqId: request.reqId, response },
            })
          );
        setTimeout(() => receive('HHR_RAYEN_SYSLAB_STATUS_ACK'), 200);
        if (responseDelay !== undefined)
          setTimeout(
            () =>
              receive('HHR_RAYEN_SYSLAB_STATUS_RESULT', {
                connected: true,
                networkVerified: true,
              }),
            responseDelay
          );
      });
      const pending = requestSyslabExtensionStatus(4_500, true);
      await vi.advanceTimersByTimeAsync(responseDelay ?? 4_500);
      await expect(pending).resolves.toMatchObject(
        responseDelay === undefined
          ? { bridgeAvailable: false }
          : { bridgeAvailable: true, connected: true, networkVerified: true }
      );
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it.each([true, undefined])(
    'requires an explicit fresh-network acknowledgement (%s)',
    async networkVerified => {
      const postMessage = installBridgeResponse(() => ({ connected: true, networkVerified }));
      await expect(requestSyslabExtensionStatus(4_500, true)).resolves.toMatchObject({
        connected: true,
        networkVerified: networkVerified === true,
      });
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'HHR_RAYEN_SYSLAB_STATUS_REQUEST',
          verifyNetwork: true,
        }),
        window.location.origin
      );
    }
  );

  it('searches with the RUT body only and returns opaque report locators', async () => {
    const postMessage = installBridgeResponse(request => {
      if (request.type === 'HHR_RAYEN_SYSLAB_STATUS_REQUEST') return { connected: true };
      expect(request).toMatchObject({
        type: 'HHR_RAYEN_SYSLAB_SEARCH_REQUEST',
        rutBody: '10000131',
        rutDisplay: '10.000.131-4',
      });
      return {
        ok: true,
        batchId: BATCH_ID,
        rutBody: '10000131',
        exams: [
          {
            id: '43091284',
            date: '21/07/2026',
            time: '13:10',
            patientName: 'Paciente Syslab',
            origin: 'HHR',
            exams: ['Hemograma'],
          },
        ],
      };
    });

    await expect(searchSyslabThroughExtension('10.000.131-4')).resolves.toEqual({
      bridgeAvailable: true,
      data: {
        success: true,
        data: [
          {
            id: '43091284',
            link: OPAQUE_LINK,
            date: '21/07/2026',
            time: '13:10',
            patientName: 'Paciente Syslab',
            origin: 'HHR',
            exams: ['Hemograma'],
          },
        ],
      },
    });
    expect(postMessage).toHaveBeenCalledTimes(2);
  });

  it('opens the extension-owned login window without exposing credentials to HHR', async () => {
    const postMessage = installBridgeResponse(request => {
      expect(request).toMatchObject({ type: 'HHR_RAYEN_SYSLAB_LOGIN_OPEN_REQUEST' });
      expect(request).not.toHaveProperty('username');
      expect(request).not.toHaveProperty('password');
      return { ok: true, opened: true };
    });

    await expect(openSyslabLoginWindow()).resolves.toEqual({
      bridgeAvailable: true,
      opened: true,
    });
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it('rejects results when Syslab does not confirm the selected RUT body', async () => {
    installBridgeResponse(request =>
      request.type === 'HHR_RAYEN_SYSLAB_STATUS_REQUEST'
        ? { connected: true }
        : {
            ok: true,
            batchId: BATCH_ID,
            rutBody: '11111111',
            exams: [{ id: '43091284' }],
          }
    );

    await expect(searchSyslabThroughExtension('10.000.131-4')).resolves.toEqual({
      bridgeAvailable: true,
      error: 'Syslab no confirmó que los resultados correspondan al RUT seleccionado.',
    });
  });

  it('maps structured details back to the opaque locator from the same batch', async () => {
    installBridgeResponse(request => {
      expect(request).toMatchObject({
        type: 'HHR_RAYEN_SYSLAB_DETAILS_REQUEST',
        links: [OPAQUE_LINK],
      });
      return {
        ok: true,
        analysis: {
          reports: [
            {
              examId: '43091284',
              findings: [{ name: 'Hemoglobina', result: '13.5', unit: 'g/dL' }],
            },
          ],
        },
      };
    });

    await expect(fetchSyslabDetailsThroughExtension([OPAQUE_LINK])).resolves.toEqual({
      success: true,
      data: [
        {
          url: OPAQUE_LINK,
          findings: [{ name: 'Hemoglobina', result: '13.5', unit: 'g/dL' }],
        },
      ],
    });
  });

  it('preserves explicit pending order acknowledgements separately from reports', async () => {
    installBridgeResponse(() => ({
      ok: true,
      analysis: { reports: [], omittedExamIds: ['43091284'] },
    }));
    await expect(fetchSyslabDetailsThroughExtension([OPAQUE_LINK])).resolves.toEqual({
      success: true,
      data: [],
      omittedUrls: [OPAQUE_LINK],
    });
  });

  it('rejects oversized detail selections instead of returning a partial analysis', async () => {
    const links = Array.from(
      { length: 25 },
      (_, index) => `hhr-syslab-extension://batch/${BATCH_ID}/exam/${43090000 + index}`
    );
    const postMessage = vi.spyOn(window, 'postMessage');

    await expect(fetchSyslabDetailsThroughExtension(links)).rejects.toThrow(
      'Puedes analizar como máximo 24 informes'
    );
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('asks the extension to open the validated report in its secure viewer', async () => {
    installBridgeResponse(request => {
      expect(request).toMatchObject({
        type: 'HHR_RAYEN_SYSLAB_PDF_REQUEST',
        link: OPAQUE_LINK,
      });
      return { ok: true };
    });

    await expect(openSyslabPdfThroughExtension(OPAQUE_LINK)).resolves.toBeUndefined();
  });

  it('asks the extension to download selected opaque reports as one PDF', async () => {
    const secondLink = `hhr-syslab-extension://batch/${BATCH_ID}/exam/43091285`;
    installBridgeResponse(request => {
      if (request.type === 'HHR_RAYEN_SYSLAB_STATUS_REQUEST') {
        return { connected: true, pdfBundleSupported: true };
      }
      expect(request).toMatchObject({
        type: 'HHR_RAYEN_SYSLAB_PDF_BUNDLE_REQUEST',
        links: [OPAQUE_LINK, secondLink],
      });
      return {
        ok: true,
        downloadId: 42,
        filename: 'Laboratorio HHR 21-07-2026, Paciente Syslab, 10.000.131-4.pdf',
        reportCount: 2,
        pageCount: 4,
      };
    });

    await expect(
      downloadSyslabPdfBundleThroughExtension([OPAQUE_LINK, secondLink])
    ).resolves.toEqual({
      filename: 'Laboratorio HHR 21-07-2026, Paciente Syslab, 10.000.131-4.pdf',
      reportCount: 2,
      pageCount: 4,
    });
  });

  it('confirms a download completed by the previous extension without inventing page metadata', async () => {
    installBridgeResponse(request =>
      request.type === 'HHR_RAYEN_SYSLAB_STATUS_REQUEST'
        ? { connected: true, pdfBundleSupported: true }
        : { ok: true, downloadId: 42 }
    );

    await expect(downloadSyslabPdfBundleThroughExtension([OPAQUE_LINK])).resolves.toEqual({
      filename: 'Examenes_Syslab_seleccionados.pdf',
      reportCount: 1,
      pageCount: 0,
      legacyExtension: true,
    });
  });

  it('fails quickly when the loaded extension predates combined PDF downloads', async () => {
    const postMessage = installBridgeResponse(request => {
      expect(request.type).toBe('HHR_RAYEN_SYSLAB_STATUS_REQUEST');
      return { connected: true };
    });

    await expect(downloadSyslabPdfBundleThroughExtension([OPAQUE_LINK])).rejects.toThrow(
      'no incluye la descarga conjunta'
    );
    expect(postMessage).toHaveBeenCalledTimes(1);
  });
});

it('uses exactly one fresh network check for an automatic search', async () => {
  vi.stubEnv('VITE_SYSLAB_TRANSPORT', 'auto');
  try {
    const { searchSyslabExams } = await import('@/features/laboratory/services/syslabService');
    const post = installBridgeResponse(request =>
      request.type === 'HHR_RAYEN_SYSLAB_STATUS_REQUEST'
        ? { connected: true, networkVerified: true }
        : { ok: true, batchId: BATCH_ID, rutBody: '11111111', exams: [] }
    );
    await expect(searchSyslabExams('11.111.111-1')).resolves.toEqual({ success: true, data: [] });
    expect(post.mock.calls.map(([request]) => request.type)).toEqual([
      'HHR_RAYEN_SYSLAB_STATUS_REQUEST',
      'HHR_RAYEN_SYSLAB_SEARCH_REQUEST',
    ]);
    expect(post.mock.calls[0][0].verifyNetwork).toBe(true);
  } finally {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  }
});
it('clears the ten-minute detail timeout when the viewer aborts', async () => {
  vi.useFakeTimers();
  try {
    vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    const controller = new AbortController();
    const details = fetchSyslabDetailsThroughExtension([OPAQUE_LINK], controller.signal);
    controller.abort();
    await expect(details).rejects.toMatchObject({ name: 'AbortError' });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});
