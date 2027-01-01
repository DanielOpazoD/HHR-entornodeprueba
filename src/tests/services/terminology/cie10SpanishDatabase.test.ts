import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/observability/operationalTelemetryOutcomeRecorder', () => ({
  recordOperationalErrorTelemetry: vi.fn(),
}));

const entries = [{ code: 'I10', description: 'Hipertensión esencial', category: 'Circulatorio' }];

describe('Carga local de CIE-10', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('comparte una petición entre lecturas simultáneas y reutiliza el catálogo completo', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(entries));
    const { loadCIE10Database } = await import('@/features/census/services/cie10SpanishDatabase');
    const [first, second] = await Promise.all([loadCIE10Database(), loadCIE10Database()]);
    expect(first).toEqual(entries);
    expect(second).toBe(first);
    expect(await loadCIE10Database()).toBe(first);
    expect(fetchSpy).toHaveBeenCalledExactlyOnceWith(
      '/data/cie10_spanish.json',
      expect.any(Object)
    );
  });

  it.each(['sin conexión', 'HTTP', 'formato'])(
    'permite reintentar después de un fallo de tipo %s',
    async failure => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      if (failure === 'sin conexión') fetchSpy.mockRejectedValueOnce(new Error('offline'));
      else
        fetchSpy.mockResolvedValueOnce(
          failure === 'HTTP' ? new Response(null, { status: 503 }) : Response.json({})
        );
      fetchSpy.mockResolvedValueOnce(Response.json(entries));
      const { loadCIE10Database } = await import('@/features/census/services/cie10SpanishDatabase');
      await expect(loadCIE10Database()).rejects.toThrow();
      await expect(loadCIE10Database()).resolves.toEqual(entries);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    }
  );
});
