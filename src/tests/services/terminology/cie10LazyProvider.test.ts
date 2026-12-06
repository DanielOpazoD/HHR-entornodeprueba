import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/clinical-documents/services/aiRequestManager', () => ({
  aiRequestManager: { enqueue: vi.fn((_id, recipe, signal) => recipe(signal)) },
}));
vi.mock('@/services/auth/authRequestHeaders', () => ({
  resolveCurrentUserAuthHeaders: vi.fn().mockResolvedValue({}),
}));

const fetchMock = vi.fn<typeof fetch>();
const serverlessResponse = (available: boolean) =>
  ({ ok: true, json: async () => ({ available, results: [] }) }) as Response;
const geminiRestResponse = (entries: unknown[]) =>
  ({
    ok: true,
    json: async () => ({
      candidates: [{ content: { parts: [{ text: JSON.stringify(entries) }] } }],
    }),
  }) as Response;

describe('CIE-10 local provider loading', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('DEV', true);
    vi.stubEnv('VITE_LOCAL_AI_PROVIDER', 'gemini');
    vi.stubEnv('VITE_LOCAL_GEMINI_API_KEY', 'test-local-key');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('calls Gemini REST only when the development fallback is actually needed', async () => {
    const { searchCIE10WithAI } =
      await import('@/features/clinical-documents/services/cie10AISearch');
    fetchMock.mockResolvedValueOnce(serverlessResponse(true));
    await searchCIE10WithAI('synthetic');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.stubEnv('DEV', false);
    fetchMock.mockResolvedValueOnce(serverlessResponse(false));
    await expect(searchCIE10WithAI('synthetic')).resolves.toEqual([]);
    const { callLocalAI } = await import('@/features/clinical-documents/services/aiProviderConfig');
    await expect(callLocalAI('synthetic')).resolves.toBe('');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    vi.stubEnv('DEV', true);
    fetchMock
      .mockResolvedValueOnce(serverlessResponse(false))
      .mockResolvedValueOnce(
        geminiRestResponse([{ code: 'Z00', description: 'Synthetic result' }])
      );
    const controller = new AbortController();
    await expect(searchCIE10WithAI('synthetic', controller.signal)).resolves.toEqual([
      { code: 'Z00', description: 'Synthetic result', category: 'IA' },
    ]);
    expect(fetchMock).toHaveBeenLastCalledWith(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent',
      expect.objectContaining({
        method: 'POST',
        signal: controller.signal,
        headers: expect.objectContaining({ 'x-goog-api-key': 'test-local-key' }),
      })
    );
  });

  it('does not call Gemini REST when already aborted before fallback runs', async () => {
    const { callLocalAI } = await import('@/features/clinical-documents/services/aiProviderConfig');
    const controller = new AbortController();
    controller.abort(new DOMException('Aborted', 'AbortError'));
    await expect(callLocalAI('synthetic', { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('delegates Anthropic local fallback through callLocalAI with browser access header and signal', async () => {
    vi.stubEnv('VITE_LOCAL_AI_PROVIDER', 'anthropic');
    vi.stubEnv('VITE_LOCAL_ANTHROPIC_API_KEY', 'test-anthropic-key');
    fetchMock.mockResolvedValueOnce(serverlessResponse(false)).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify([{ code: 'J18.9', description: 'Neumonía' }]),
          },
        ],
      }),
    } as Response);

    const { searchCIE10WithAI } =
      await import('@/features/clinical-documents/services/cie10AISearch');
    const controller = new AbortController();
    const results = await searchCIE10WithAI('neumonia', controller.signal);

    expect(results).toEqual([{ code: 'J18.9', description: 'Neumonía', category: 'IA' }]);
    expect(fetchMock).toHaveBeenLastCalledWith(
      'https://api.anthropic.com/v1/messages',
      expect.objectContaining({
        signal: controller.signal,
        headers: expect.objectContaining({
          'anthropic-dangerous-direct-browser-access': 'true',
        }),
      })
    );
  });
});
