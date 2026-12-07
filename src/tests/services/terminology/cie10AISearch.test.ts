/**
 * Tests: Búsqueda IA CIE-10 (cie10AISearch)
 *
 * FLUJO DE FALLBACK:
 * ┌──────────────────────────────────────────────────────────┐
 * │ 1. Intenta endpoint serverless (Netlify Functions)      │
 * │    POST /.netlify/functions/cie10-ai-search              │
 * │    → Si responde available:true → usa esos resultados   │
 * │                                                          │
 * │ 2. Si serverless NO disponible (404 en local dev):      │
 * │    → Fallback directo a Gemini API con key local        │
 * │    → Usa VITE_LOCAL_GEMINI_API_KEY de .env.local        │
 * │    → Modelo: gemini-3-flash-preview                     │
 * │                                                          │
 * │ 3. Si ninguno funciona → retorna []                     │
 * └──────────────────────────────────────────────────────────┘
 *
 * FUNCIONES EXPORTADAS:
 *  - searchCIE10WithAI(query, signal?) → CIE10Entry[]
 *
 * SEGURIDAD:
 *  - En producción: SOLO usa endpoint serverless (key nunca en frontend)
 *  - En desarrollo: fallback directo a Gemini con key local en .env.local
 *  - API key NUNCA se commitea a Git (.env.local está en .gitignore)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
let aiRequestManager: typeof import('@/features/clinical-documents/services/aiRequestManager').aiRequestManager;
let cie10Module: typeof import('@/features/clinical-documents/services/cie10AISearch');

// Mock AI Request Manager — simula el rate limiter
vi.mock('@/features/clinical-documents/services/aiRequestManager', () => ({
  aiRequestManager: {
    enqueue: vi.fn((_id, fn, signal) => fn(signal)),
  },
}));

vi.mock('@/services/auth/authRequestHeaders', () => ({
  resolveCurrentUserAuthHeaders: vi.fn().mockResolvedValue({
    Authorization: 'Bearer token-123',
  }),
}));

// Mock fetch — simula el endpoint serverless y el fallback REST local
const mockFetch = vi.fn<typeof fetch>();

describe('Búsqueda IA CIE-10 (cie10AISearch)', () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    mockFetch.mockReset();
    vi.stubGlobal('fetch', mockFetch);
    ({ aiRequestManager } =
      await import('@/features/clinical-documents/services/aiRequestManager'));
    cie10Module = await import('@/features/clinical-documents/services/cie10AISearch');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  // ── Validaciones de entrada ──
  describe('Validaciones de entrada', () => {
    it('retorna [] si la consulta tiene menos de 2 caracteres', async () => {
      const result = await cie10Module.searchCIE10WithAI('a');
      expect(result).toEqual([]);
      expect(aiRequestManager.enqueue).not.toHaveBeenCalled();
    });
  });

  // ── searchCIE10WithAI: búsqueda principal ──
  describe('searchCIE10WithAI() — Búsqueda con cadena de fallback', () => {
    it('usa resultados de serverless si está disponible', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          available: true,
          results: [{ code: 'B01', description: 'Varicela' }],
        }),
      } as Response);

      const controller = new AbortController();
      const results = await cie10Module.searchCIE10WithAI('varicela', controller.signal);
      expect(aiRequestManager.enqueue).toHaveBeenCalledExactlyOnceWith(
        'cie10-varicela',
        expect.any(Function),
        controller.signal
      );
      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ signal: controller.signal })
      );

      expect(results).toEqual([{ code: 'B01', description: 'Varicela' }]);
    });

    it('ignora payloads malformados del serverless y cae a no disponible', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          available: 'si',
          results: 'invalidos',
        }),
      } as Response);

      vi.stubEnv('VITE_LOCAL_GEMINI_API_KEY', '');
      const results = await cie10Module.searchCIE10WithAI('varicela');
      vi.unstubAllEnvs();

      expect(results).toEqual([]);
    });

    it('retorna [] si serverless no disponible Y no hay API key local', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ available: false }),
      } as Response);

      vi.stubEnv('VITE_LOCAL_GEMINI_API_KEY', '');

      const results = await cie10Module.searchCIE10WithAI('query-sin-key');
      vi.unstubAllEnvs();

      expect(results).toEqual([]);
    });

    it('usa fallback local (Gemini directo) cuando serverless no disponible Y hay API key', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ available: false }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify([
                        { code: 'A00', description: 'Cólera', category: 'Infecciosas' },
                      ]),
                    },
                  ],
                },
              },
            ],
          }),
        } as Response);

      vi.stubEnv('VITE_LOCAL_GEMINI_API_KEY', 'test-local-key');
      const results = await cie10Module.searchCIE10WithAI('colera');
      vi.unstubAllEnvs();

      expect(results).toEqual([{ code: 'A00', description: 'Cólera', category: 'Infecciosas' }]);
    });
  });
  it('propaga la cancelación del transporte sin devolver resultados ni activar fallback', async () => {
    const controller = new AbortController();
    mockFetch.mockImplementationOnce(async () => {
      controller.abort();
      throw controller.signal.reason;
    });
    await expect(
      cie10Module.searchCIE10WithAI('synthetic', controller.signal)
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
