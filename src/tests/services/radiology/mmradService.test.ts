import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('@/features/radiology/services/mmradService');

vi.mock('@/services/utils/loggerScope', async () => {
  const { createLoggerScopeMock } = await import('@/tests/utils/loggerScopeMock');
  return createLoggerScopeMock();
});

vi.mock('@/services/auth/authRequestHeaders', () => ({
  resolveCurrentUserAuthHeaders: vi.fn().mockResolvedValue({
    Authorization: 'Bearer token-123',
  }),
}));

vi.mock('@/services/firebase-runtime/firebaseConfigRuntimeAdapter', () => ({
  defaultFirebaseConfigRuntimeAdapter: {
    getOptionalApp: () => ({ options: { projectId: 'demo-hhr-radiology' } }),
  },
}));

const MMRAD_SANTIAGO =
  'https://southamerica-west1-demo-hhr-radiology.cloudfunctions.net/mmradSearchSantiago';

import {
  buildMMRADPdfUrl,
  buildMMRADPortalReceiptUrl,
  fetchMMRADPdfBlob,
  fetchMMRADPortalReceiptHtml,
  searchMMRADExams,
} from '@/features/radiology/services/mmradService';

describe('mmradService', () => {
  const mockFetch = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = mockFetch;
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:mmrad-pdf'),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('can read MMRAD through Santiago while the laboratory tunnel is unavailable', async () => {
    vi.stubEnv('VITE_SYSLAB_TRANSPORT', 'remote');
    mockFetch.mockImplementation(async (url: string) => {
      if (!url.startsWith(MMRAD_SANTIAGO)) throw new Error('Laboratory tunnel unavailable');
      return {
        ok: true,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ rut: '11111111-1', examenes: [{ nombre_examen: 'TAC SINTÉTICO' }] }),
      };
    });
    await expect(
      global.fetch(
        'https://southamerica-west1-demo-laboratory.cloudfunctions.net/syslabProxySantiago?action=health'
      )
    ).rejects.toThrow('tunnel unavailable');
    const result = await searchMMRADExams({ rut: '11111111-1' });
    expect(result.examenes).toEqual([{ nombre_examen: 'TAC SINTÉTICO' }]);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('builds the proxied PDF URL with the encoded MMRAD link', () => {
    const pdfUrl = buildMMRADPdfUrl('https://ris.mmrad.cl/informePDF?id=1&prestacion=2');

    expect(pdfUrl).toContain(`${MMRAD_SANTIAGO}?action=pdf&link=`);
    expect(pdfUrl).toContain(encodeURIComponent('&prestacion=2'));
  });

  it('builds the proxied portal receipt URL with the encoded MMRAD link', () => {
    const receiptUrl = buildMMRADPortalReceiptUrl(
      'https://ris.mmrad.cl/web/portalpaciente/comprobante?id=1&prestacion=2'
    );

    expect(receiptUrl).toContain(`${MMRAD_SANTIAGO}?action=portalReceipt&link=`);
    expect(receiptUrl).toContain(encodeURIComponent('&prestacion=2'));
  });

  it('sends auth headers and JSON POST body without PHI in URL query string when searching MMRAD exams', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: () =>
        Promise.resolve({
          rut: '12345678-9',
          examenes: [],
        }),
    });

    const result = await searchMMRADExams({
      rut: '12.345.678-9',
      patientName: 'Paciente Prueba',
      dateFrom: '2026-01-01',
    });

    expect(result.examenes).toEqual([]);
    expect(mockFetch).toHaveBeenCalledWith(
      MMRAD_SANTIAGO,
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer token-123',
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({
          rut: '12345678-9',
          from: '2026-01-01',
          name: 'Paciente Prueba',
        }),
      })
    );
  });

  it('surfaces a clearer authorization error for local development sessions', async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: () =>
        Promise.resolve({
          error:
            'Acceso denegado para MMRAD. Tu correo no tiene un rol autorizado en config/roles o la sesión local no corresponde al entorno actual.',
        }),
    });

    await expect(searchMMRADExams({ rut: '12.345.678-9' })).rejects.toThrow(
      /verifica el entorno de Functions.*vuelve a iniciar sesión/i
    );
  });

  it('returns the original PDF blob unchanged and forwards cancellation plus timeout to the authenticated proxy', async () => {
    const original = new Blob(['%PDF synthetic original'], { type: 'application/pdf' });
    const controller = new AbortController();
    let receivedSignal: AbortSignal | undefined;
    mockFetch.mockImplementationOnce((_url: string, init?: RequestInit) => {
      receivedSignal = init?.signal ?? undefined;
      return Promise.resolve({ ok: true, blob: () => Promise.resolve(original) });
    });

    expect(await fetchMMRADPdfBlob('https://mmrad.example/pdf/1', controller.signal)).toBe(
      original
    );
    expect(mockFetch).toHaveBeenCalledWith(
      buildMMRADPdfUrl('https://mmrad.example/pdf/1'),
      expect.objectContaining({
        headers: { Authorization: 'Bearer token-123' },
        signal: expect.any(AbortSignal),
      })
    );
    expect(receivedSignal?.aborted).toBe(false);
    expect(URL.createObjectURL).not.toHaveBeenCalled();

    // Verify timeout still fires even when caller passes an unmount AbortSignal.
    vi.useFakeTimers();
    try {
      let timedSignal: AbortSignal | undefined;
      mockFetch.mockImplementationOnce((_url: string, init?: RequestInit) => {
        timedSignal = init?.signal ?? undefined;
        return new Promise((_resolve, reject) => {
          timedSignal?.addEventListener('abort', () => {
            reject(timedSignal?.reason ?? new DOMException('Timed out', 'AbortError'));
          });
        });
      });
      const unmountController = new AbortController();
      const pending = fetchMMRADPdfBlob('https://mmrad.example/pdf/2', unmountController.signal);
      const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(30_000);
      await assertion;
      expect(timedSignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['text/html', 'application/json', 'application/octet-stream', ''])(
    'rejects a non-PDF MIME type (%s)',
    async type => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        blob: () => Promise.resolve(new Blob(['not a PDF'], { type })),
      });
      await expect(fetchMMRADPdfBlob('https://mmrad.example/pdf/1')).rejects.toThrow(
        'MMRAD no devolvió un PDF original válido.'
      );
    }
  );

  it('does not start a request after its owner cancelled during authentication', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      fetchMMRADPdfBlob('https://mmrad.example/pdf/1', controller.signal)
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('does not expose a failed PDF response body to callers', async () => {
    const readBody = vi.fn().mockResolvedValue({ error: 'private upstream exception' });
    mockFetch.mockResolvedValueOnce({ ok: false, json: readBody });
    await expect(fetchMMRADPdfBlob('https://mmrad.example/pdf/1')).rejects.toThrow(
      'No se pudo obtener el PDF original de MMRAD.'
    );
    expect(readBody).not.toHaveBeenCalled();
  });

  it('fetches the portal receipt HTML with auth headers', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      text: () => Promise.resolve('<html><body>Datos del paciente</body></html>'),
    });

    const result = await fetchMMRADPortalReceiptHtml(
      'https://ris.mmrad.cl/web/portalpaciente/comprobante?id=1459869'
    );

    expect(result).toContain('Datos del paciente');
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining(`${MMRAD_SANTIAGO}?action=portalReceipt&link=`),
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer token-123',
        }),
      })
    );
  });

  it('aborts a stalled MMRAD search after timeout instead of hanging or returning empty exams', async () => {
    vi.useFakeTimers();
    try {
      let receivedSignal: AbortSignal | undefined;
      mockFetch.mockImplementationOnce((_url: string, init?: RequestInit) => {
        receivedSignal = init?.signal ?? undefined;
        return new Promise((_resolve, reject) => {
          receivedSignal?.addEventListener('abort', () => {
            reject(receivedSignal?.reason ?? new DOMException('Timed out', 'AbortError'));
          });
        });
      });

      const pending = searchMMRADExams({ rut: '12.345.678-9' });
      const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      await vi.advanceTimersByTimeAsync(45_000);
      await assertion;
      expect(receivedSignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('forwards external cancellation to portal receipt requests', async () => {
    let receivedSignal: AbortSignal | undefined;
    mockFetch.mockImplementationOnce((_url: string, init?: RequestInit) => {
      receivedSignal = init?.signal ?? undefined;
      return new Promise((_resolve, reject) => {
        receivedSignal?.addEventListener('abort', () => {
          reject(new DOMException('Cancelled', 'AbortError'));
        });
      });
    });

    const controller = new AbortController();
    const pending = fetchMMRADPortalReceiptHtml(
      'https://ris.mmrad.cl/web/portalpaciente/comprobante?id=1459869',
      controller.signal
    );
    await Promise.resolve();
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(receivedSignal?.aborted).toBe(true);
  });
});
