import { beforeEach, describe, expect, it, vi } from 'vitest';

const bridgeMocks = vi.hoisted(() => ({
  status: vi.fn(),
  search: vi.fn(),
  details: vi.fn(),
  pdf: vi.fn(),
}));

vi.mock('@/features/laboratory/services/syslabExtensionBridge', () => ({
  cleanRutForSyslab: (rut: string) =>
    rut.replace(/\./g, '').replace(/-.*$/, '').replace(/\D/g, '').trim(),
  requestSyslabExtensionStatus: bridgeMocks.status,
  searchSyslabThroughExtension: bridgeMocks.search,
  fetchSyslabDetailsThroughExtension: bridgeMocks.details,
  openSyslabPdfThroughExtension: bridgeMocks.pdf,
  isSyslabExtensionLink: (link: string) =>
    /^hhr-syslab-extension:\/\/batch\/[0-9a-f-]{36}\/exam\/\d+$/i.test(link),
}));

vi.mock('@/services/auth/authRequestHeaders', () => ({
  resolveCurrentUserAuthHeaders: vi.fn().mockResolvedValue({ Authorization: 'Bearer test' }),
}));

vi.mock('@/services/utils/loggerScope', async () => {
  const { createLoggerScopeMock } = await import('@/tests/utils/loggerScopeMock');
  return createLoggerScopeMock();
});

import {
  checkSyslabConnection,
  fetchSyslabExamDetails,
  fetchSyslabPdfArrayBuffer,
  getSyslabBaseUrl,
  searchSyslabExams,
} from '@/features/laboratory/services/syslabService';

const OPAQUE_LINK =
  'hhr-syslab-extension://batch/123e4567-e89b-12d3-a456-426614174000/exam/43091284';

const setEnv = (values: Record<string, unknown>) =>
  Object.assign(import.meta.env as Record<string, unknown>, values);

describe('Syslab service extension transport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('location', { hostname: 'localhost', port: '3000' });
    setEnv({ PROD: false, VITE_SYSLAB_API_URL: undefined, VITE_SYSLAB_TRANSPORT: undefined });
    bridgeMocks.status.mockResolvedValue({
      bridgeAvailable: false,
      connected: false,
      loginRequired: false,
      message: 'La extensión no respondió.',
    });
    bridgeMocks.search.mockResolvedValue({ bridgeAvailable: false });
  });

  it('does not treat the HHR Vite server as the default Syslab proxy', () => {
    expect(getSyslabBaseUrl()).toBe('');
  });

  it('uses the connected extension session for the LAB health check', async () => {
    bridgeMocks.status.mockResolvedValue({
      bridgeAvailable: true,
      connected: true,
      loginRequired: false,
      message: 'Sesión de Syslab activa.',
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await expect(checkSyslabConnection()).resolves.toEqual({
      available: true,
      message: 'Conectado mediante la extensión Eloísa',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('explains that Syslab must be connected when the extension session expired', async () => {
    bridgeMocks.status.mockResolvedValue({
      bridgeAvailable: true,
      connected: false,
      loginRequired: true,
      message: 'Syslab requiere iniciar sesión.',
    });

    await expect(checkSyslabConnection()).resolves.toEqual({
      available: false,
      message: 'Conecta Syslab desde el módulo Laboratorio de la extensión Eloísa.',
    });
  });

  it('searches through the extension and keeps only its opaque batch locator', async () => {
    bridgeMocks.search.mockResolvedValue({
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
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const result = await searchSyslabExams('10.000.131-4');

    expect(result.data[0].link).toBe(OPAQUE_LINK);
    expect(bridgeMocks.search).toHaveBeenCalledWith('10.000.131-4');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('uses the remote server explicitly even if a local extension is disconnected', async () => {
    setEnv({ PROD: true, VITE_SYSLAB_TRANSPORT: 'remote' });
    bridgeMocks.status.mockResolvedValue({
      bridgeAvailable: true,
      connected: false,
      loginRequired: true,
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: [] }), {
        headers: { 'Content-Type': 'application/json' },
      })
    );
    await expect(searchSyslabExams('11.111.111-1')).resolves.toMatchObject({ success: true });
    expect(bridgeMocks.search).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringMatching(
        /southamerica-west1-.*\.cloudfunctions\.net\/syslabProxySantiago\?action=search$/
      ),
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ rut: '11111111' }) })
    );
  });

  it('checks remote health without depending on the extension', async () => {
    setEnv({ PROD: true, VITE_SYSLAB_TRANSPORT: 'remote' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ connected: false }), {
        headers: { 'Content-Type': 'application/json' },
      })
    );
    await expect(checkSyslabConnection()).resolves.toMatchObject({ available: false });
    expect(bridgeMocks.status).not.toHaveBeenCalled();
  });

  it('uses local health and search in auto mode only after a fresh network verification', async () => {
    setEnv({ PROD: true, VITE_SYSLAB_TRANSPORT: 'auto' });
    bridgeMocks.status.mockResolvedValue({
      bridgeAvailable: true,
      connected: true,
      networkVerified: true,
    });
    bridgeMocks.search.mockResolvedValue({
      bridgeAvailable: true,
      data: { success: true, data: [] },
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await expect(checkSyslabConnection()).resolves.toMatchObject({ available: true });
    await expect(searchSyslabExams('11.111.111-1')).resolves.toEqual({ success: true, data: [] });
    expect(bridgeMocks.status).toHaveBeenCalledWith(4_500, true);
    expect(bridgeMocks.search).toHaveBeenCalledOnce();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    { bridgeAvailable: false, connected: false },
    { bridgeAvailable: true, connected: true }, // Old extension: a cached tab is insufficient.
    { bridgeAvailable: true, connected: true, networkVerified: false },
    { bridgeAvailable: true, connected: false, loginRequired: true, networkVerified: true },
  ])('uses the gateway when local access is not ready in auto mode: %j', async status => {
    setEnv({ PROD: true, VITE_SYSLAB_TRANSPORT: 'auto' });
    bridgeMocks.status.mockResolvedValue(status);
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(
        async url =>
          new Response(
            JSON.stringify(
              String(url).includes('action=health')
                ? { connected: true }
                : { success: true, data: [] }
            ),
            { headers: { 'Content-Type': 'application/json' } }
          )
      );
    await expect(checkSyslabConnection()).resolves.toMatchObject({ available: true });
    await expect(searchSyslabExams('11.111.111-1')).resolves.toMatchObject({ success: true });
    expect(bridgeMocks.search).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringMatching(
        /southamerica-west1-.*\.cloudfunctions\.net\/syslabProxySantiago\?action=search$/
      ),
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ rut: '11111111' }) })
    );
  });

  it.each([
    { bridgeAvailable: true, error: 'El informe no corresponde al RUN.' },
    { bridgeAvailable: false }, // The extension timed out after the local search was dispatched.
  ])('does not repeat a dispatched local search through the tunnel: %j', async response => {
    setEnv({ PROD: true, VITE_SYSLAB_TRANSPORT: 'auto' });
    bridgeMocks.status.mockResolvedValue({
      bridgeAvailable: true,
      connected: true,
      networkVerified: true,
    });
    bridgeMocks.search.mockResolvedValue(response);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(searchSyslabExams('11.111.111-1')).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('keeps existing report links on their original transport after the network changes', async () => {
    setEnv({ PROD: true, VITE_SYSLAB_TRANSPORT: 'auto' });
    bridgeMocks.status.mockResolvedValue({
      bridgeAvailable: true,
      connected: true,
      networkVerified: true,
    });
    bridgeMocks.details.mockResolvedValue({
      success: true,
      data: [{ url: OPAQUE_LINK, findings: [] }],
    });
    await fetchSyslabExamDetails([OPAQUE_LINK]);
    const remoteLink = 'hhr-syslab-remote://report/synthetic';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async url =>
        new Response(
          JSON.stringify(
            String(url).includes('action=job-create')
              ? {
                  success: true,
                  job: {
                    id: '123e4567-e89b-12d3-a456-426614174000',
                    status: 'completed',
                    completed: 1,
                    total: 1,
                  },
                }
              : {
                  success: true,
                  data: [{ index: 0, findings: [] }],
                  omittedIndices: [],
                  nextOffset: null,
                }
          ),
          { headers: { 'Content-Type': 'application/json' } }
        )
    );
    await expect(fetchSyslabExamDetails([remoteLink])).resolves.toMatchObject({
      data: [{ url: remoteLink, findings: [] }],
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('syslabProxySantiago?action=job-create'),
      expect.any(Object)
    );
    expect(bridgeMocks.status).not.toHaveBeenCalled();
  });

  it('requires the extension when no explicit legacy proxy is configured', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await expect(searchSyslabExams('10.000.131-4')).rejects.toThrow(
      'El acceso web directo a Syslab no está configurado'
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('keeps external RUN lookup on the Santiago proxy when no episode is available', async () => {
    setEnv({ PROD: true, VITE_SYSLAB_API_URL: undefined });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await expect(searchSyslabExams('10.000.131-4')).resolves.toEqual({
      success: true,
      data: [],
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringMatching(
        /southamerica-west1-.*\.cloudfunctions\.net\/syslabProxySantiago\?action=search$/
      ),
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ rut: '10000131' }) })
    );
  });

  it('classifies an HTML Vite or login response instead of exposing a JSON parser error', async () => {
    setEnv({ VITE_SYSLAB_API_URL: 'http://localhost:3100' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<!DOCTYPE html><html><body>Vite app</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })
    );

    await expect(searchSyslabExams('10.000.131-4')).rejects.toThrow(
      'Syslab respondió con una página web en vez de datos'
    );
  });

  it('turns a Syslab login page into a clear session instruction', async () => {
    setEnv({ VITE_SYSLAB_API_URL: 'http://localhost:3100' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        '<!DOCTYPE html><html><body>Iniciar sesión · Usuario · Contraseña</body></html>',
        {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }
      )
    );

    await expect(searchSyslabExams('10.000.131-4')).rejects.toThrow(
      'Syslab solicitó iniciar sesión'
    );
  });

  it('routes detail reads back through the same extension batch', async () => {
    bridgeMocks.details.mockResolvedValue({
      success: true,
      data: [{ url: OPAQUE_LINK, findings: [] }],
    });

    const { signal } = new AbortController();
    await expect(fetchSyslabExamDetails([OPAQUE_LINK], { signal })).resolves.toEqual({
      success: true,
      data: [{ url: OPAQUE_LINK, findings: [] }],
    });
    await expect(fetchSyslabPdfArrayBuffer(OPAQUE_LINK)).rejects.toThrow(
      'se abre de forma segura mediante la extensión Eloísa'
    );
    expect(bridgeMocks.details).toHaveBeenCalledWith([OPAQUE_LINK], signal);
  });
  it('analyzes 26 selected reports in bounded sequential requests, with real progress', async () => {
    const links = Array.from({ length: 26 }, (_, i) =>
      OPAQUE_LINK.replace(/exam\/\d+$/, `exam/${100 + i}`)
    );
    let active = 0;
    let peak = 0;
    bridgeMocks.details.mockImplementation(async (batch: string[]) => {
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active -= 1;
      if (batch.length > 24) throw new Error('maximum 24 reports');
      return { success: true, data: batch.map(url => ({ url, findings: [] })) };
    });
    const progress = vi.fn();
    const result = await fetchSyslabExamDetails(links, { onProgress: progress });
    expect(result.data.map(detail => detail.url)).toEqual(links);
    expect(peak).toBe(1);
    expect(bridgeMocks.details.mock.calls.every(([batch]) => batch.length <= 3)).toBe(true);
    expect(progress).toHaveBeenLastCalledWith({ completed: 26, total: 26 });
  });

  it('continues later batches after explicit pending orders and counts all processed orders', async () => {
    const links = Array.from({ length: 5 }, (_, i) =>
      OPAQUE_LINK.replace(/exam\/\d+$/, `exam/${100 + i}`)
    );
    bridgeMocks.details.mockImplementation(async (batch: string[]) => ({
      success: true,
      data: batch.slice(1).map(url => ({ url, findings: [] })),
      omittedUrls: [batch[0]],
    }));
    const progress = vi.fn();
    const result = await fetchSyslabExamDetails(links, { onProgress: progress });
    expect(result.data.map(detail => detail.url)).toEqual([links[1], links[2], links[4]]);
    expect(result.omittedUrls).toEqual([links[0], links[3]]);
    expect(progress).toHaveBeenLastCalledWith({ completed: 5, total: 5 });
  });
  it('allows all orders explicitly pending but rejects duplicate or foreign omissions', async () => {
    bridgeMocks.details.mockResolvedValue({ success: true, data: [], omittedUrls: [OPAQUE_LINK] });
    await expect(fetchSyslabExamDetails([OPAQUE_LINK])).resolves.toEqual({
      success: true,
      data: [],
      omittedUrls: [OPAQUE_LINK],
    });
    for (const omittedUrls of [[OPAQUE_LINK, OPAQUE_LINK], ['unknown']]) {
      bridgeMocks.details.mockResolvedValue({ success: true, data: [], omittedUrls });
      await expect(fetchSyslabExamDetails([OPAQUE_LINK])).rejects.toThrow(/incompleto/);
    }
  });

  it('rejects mixed search batches before sending any report', async () => {
    const otherBatch = OPAQUE_LINK.replace('426614174000', '426614174001');
    await expect(fetchSyslabExamDetails([OPAQUE_LINK, otherBatch])).rejects.toThrow(/búsquedas/);
    expect(bridgeMocks.details).not.toHaveBeenCalled();
  });

  it('does not present an incomplete successful response as a complete analysis', async () => {
    bridgeMocks.details.mockResolvedValue({ success: true, data: [] });
    await expect(fetchSyslabExamDetails([OPAQUE_LINK])).rejects.toThrow(/incompleto/);
  });

  it('stops before the next batch after the patient changes', async () => {
    let current = true;
    const links = Array.from({ length: 8 }, (_, i) =>
      OPAQUE_LINK.replace(/exam\/\d+$/, `exam/${100 + i}`)
    );
    bridgeMocks.details.mockImplementation(async (batch: string[]) => {
      current = false;
      return { success: true, data: batch.map(url => ({ url, findings: [] })) };
    });
    await expect(fetchSyslabExamDetails(links, { isCurrent: () => current })).rejects.toThrow(
      /cancelado/
    );
    expect(bridgeMocks.details).toHaveBeenCalledTimes(1);
  });
});
