import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createCensusLaboratoryJob,
  readCensusLaboratoryState,
  readRemoteSyslabDetailsJob,
  requestSyslabJob,
} from '@/features/laboratory/services/syslabJobs';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';

vi.mock('@/services/auth/authRequestHeaders', () => ({
  resolveCurrentUserAuthHeaders: vi.fn(async () => ({ Authorization: 'Bearer synthetic' })),
}));
const jobId = '123e4567-e89b-12d3-a456-426614174000';
const links = Array.from({ length: 32 }, (_, i) => `hhr-syslab-remote://report/synthetic-${i}`);
const json = (value: unknown) =>
  new Response(JSON.stringify({ success: true, ...(value as object) }), {
    headers: { 'Content-Type': 'application/json' },
  });
const job = (completed: number, status = 'running') => ({
  id: jobId,
  kind: 'details',
  status,
  completed,
  total: links.length,
});

describe('remote Syslab durable details', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setSessionGeneration(null);
  });

  it('sends the same custom dates to creation and inbox reads while preserving the census date and excluding display data', async () => {
    const fetch = vi.fn(async () => json({}));
    vi.stubGlobal('fetch', fetch);
    const input = {
      censusDate: '2026-11-01',
      dateRange: { from: '2026-10-01', to: '2026-11-07' },
      patients: [
        {
          rutBody: '11111111',
          episodeId: 'synthetic',
          admissionDate: '2026-10-28',
          patientName: 'SYNTHETIC',
          bedLabel: 'TEST',
        },
      ],
    };
    await createCensusLaboratoryJob(input);
    await readCensusLaboratoryState(input);
    for (const call of fetch.mock.calls) {
      const body = JSON.parse((call as unknown as [string, RequestInit])[1].body as string);
      expect(body.dateRange).toEqual(input.dateRange);
      expect(body.censusDate).toBe(input.censusDate);
      expect(body.patients).toEqual([
        { rutBody: '11111111', episodeId: 'synthetic', admissionDate: '2026-10-28' },
      ]);
    }
  });

  it('creates one job for 32 reports and assembles paginated results before publishing', async () => {
    const actions: string[] = [];
    let polls = 0;
    const fetch = vi.fn(async (url: string, options: RequestInit) => {
      const query = new URL(url, 'https://hhr.test').searchParams;
      const action = query.get('action')!;
      const body = JSON.parse(options.body as string);
      expect([...query.keys()]).toEqual(['action']);
      expect(options.method).toBe('POST');
      actions.push(action);
      if (action === 'job-create') {
        expect(body.links).toEqual(links);
        return json({ job: job(0, 'queued') });
      }
      expect(body.id).toBe(jobId);
      if (action === 'job-status')
        return json({ job: ++polls === 1 ? job(16) : job(32, 'completed') });
      const offset = body.offset;
      return json({
        data: links
          .slice(offset, offset + 16)
          .map((_url, index) => ({ index: offset + index, findings: [] })),
        omittedIndices: [],
        nextOffset: offset === 0 ? 16 : null,
      });
    });
    vi.stubGlobal('fetch', fetch);
    const progress: number[] = [];
    const result = readRemoteSyslabDetailsJob(links, {
      onProgress: value => progress.push(value.completed),
    });
    await vi.runAllTimersAsync();
    expect((await result).data).toHaveLength(32);
    expect(actions).toEqual(['job-create', 'job-status', 'job-status', 'job-result', 'job-result']);
    expect(progress).toEqual([0, 16, 32]);
  });

  it.each([
    { ...job(32, 'completed'), id: 'another-job' },
    { ...job(32, 'completed'), kind: 'census' },
    job(-1),
    job(33),
    job(31, 'completed'),
  ])(
    'stops before reading results when progress no longer matches the request (%#)',
    async progress => {
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(json({ job: job(0) }))
        .mockResolvedValueOnce(json({ job: progress }))
        .mockRejectedValue(new Error('Unexpected read'));
      vi.stubGlobal('fetch', fetch);
      const rejection = expect(readRemoteSyslabDetailsJob(links, {})).rejects.toThrow(
        'progreso no válido'
      );
      await vi.advanceTimersByTimeAsync(5000);
      expect(fetch).toHaveBeenCalledTimes(2);
      await rejection;
    }
  );

  it('does not publish or schedule another poll when the session changes', async () => {
    let resolve!: (response: Response) => void;
    const fetch = vi.fn(
      () =>
        new Promise<Response>(done => {
          resolve = done;
        })
    );
    vi.stubGlobal('fetch', fetch);
    const result = readRemoteSyslabDetailsJob(links, {});
    const rejected = expect(result).rejects.toThrow('cancelada');
    await vi.advanceTimersByTimeAsync(0);
    setSessionGeneration('new-synthetic-session');
    resolve(json({ job: job(32, 'completed') }));
    await rejected;
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    { indexes: [0, 0], nextOffset: 2 },
    { indexes: [], nextOffset: 1 },
    { indexes: [0], nextOffset: 33 },
  ])(
    'rejects a broken result page before fetching another one (%#)',
    async ({ indexes, nextOffset }) => {
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(json({ job: job(32, 'completed') }))
        .mockResolvedValueOnce(
          json({
            data: indexes.map(index => ({ index, findings: [] })),
            omittedIndices: [],
            nextOffset,
          })
        )
        .mockRejectedValue(new Error('Unexpected read'));
      vi.stubGlobal('fetch', fetch);
      await expect(readRemoteSyslabDetailsJob(links, {})).rejects.toThrow(
        'Página de resultados no válida'
      );
      expect(fetch).toHaveBeenCalledTimes(2);
    }
  );

  it('rejects a completed job that lost a report instead of returning partial clinical data', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.includes('job-create')
          ? json({ job: job(32, 'completed') })
          : json({
              data: links.slice(1).map((_url, index) => ({ index: index + 1, findings: [] })),
              omittedIndices: [],
              nextOffset: null,
            })
      )
    );
    await expect(readRemoteSyslabDetailsJob(links, {})).rejects.toThrow('incompleto');
  });
  it('honors Retry-After for progress without changing the server request budget', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: false }), {
          status: 429,
          headers: { 'Retry-After': '60' },
        })
      )
      .mockResolvedValueOnce(json({ job: job(32, 'completed') }));
    vi.stubGlobal('fetch', fetch);
    const pending = requestSyslabJob('job-status', undefined, jobId);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject({ job: { status: 'completed' } });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('never retries a throttled job creation and stops a waiting read when its session changes', async () => {
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: false, error: 'Rate limited' }), {
          status: 429,
          headers: { 'Retry-After': '60' },
        })
    );
    vi.stubGlobal('fetch', fetch);
    await expect(requestSyslabJob('job-create', { kind: 'census' })).rejects.toThrow(
      'Rate limited'
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    const pending = requestSyslabJob('job-status', undefined, jobId);
    const rejection = expect(pending).rejects.toThrow('cancelada');
    await vi.advanceTimersByTimeAsync(0);
    setSessionGeneration('changed-during-backoff');
    await vi.advanceTimersByTimeAsync(60_000);
    await rejection;
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('rejects non-JSON gateway responses with a clear error instead of raw SyntaxError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('<html><body>502 Bad Gateway</body></html>', {
            status: 502,
            headers: { 'Content-Type': 'text/html' },
          })
      )
    );

    await expect(requestSyslabJob('job-status', undefined, jobId)).rejects.toThrow(
      'No se pudo consultar la cola del Mac mini.'
    );
  });

  it('honors Retry-After on a plain-text 429 response and cancels waits immediately on session change', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('Too Many Requests', {
          status: 429,
          headers: { 'Retry-After': '10' },
        })
      )
      .mockResolvedValueOnce(json({ job: job(16, 'running') }));
    vi.stubGlobal('fetch', fetch);

    const pending = requestSyslabJob('job-status', undefined, jobId);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(pending).resolves.toMatchObject({ job: { status: 'running' } });
    expect(fetch).toHaveBeenCalledTimes(2);

    fetch.mockResolvedValueOnce(json({ job: job(0, 'queued') }));
    const waiting = readRemoteSyslabDetailsJob(links, {});
    const rejection = expect(waiting).rejects.toThrow('cancelada');
    await vi.advanceTimersByTimeAsync(0);
    setSessionGeneration('switched-while-polling');
    await rejection;
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('releases a pending status timer when the hospitalization changes', async () => {
    const fetch = vi.fn(async () => json({ job: job(0) }));
    vi.stubGlobal('fetch', fetch);
    const viewer = new AbortController();
    const pending = readRemoteSyslabDetailsJob(links, { signal: viewer.signal });
    const rejection = expect(pending).rejects.toThrow('cancelada');
    await vi.advanceTimersByTimeAsync(0);
    viewer.abort();
    expect(vi.getTimerCount()).toBe(0);
    await rejection;
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('cancels the inbox retry timer when switching pages', async () => {
    const fetch = vi.fn(
      async () => new Response('', { status: 429, headers: { 'Retry-After': '60' } })
    );
    vi.stubGlobal('fetch', fetch);
    const page = new AbortController();
    const pending = readCensusLaboratoryState(
      { patients: [], censusDate: '2026-11-01' },
      undefined,
      page.signal
    );
    const rejection = expect(pending).rejects.toThrow('cancelada');
    await vi.advanceTimersByTimeAsync(0);
    page.abort();
    expect(vi.getTimerCount()).toBe(0);
    await rejection;
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(['session', 'page'])('aborts a Syslab read when changing %s', async change => {
    let capturedSignal: AbortSignal | undefined;
    const fetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          capturedSignal = init?.signal ?? undefined;
          capturedSignal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError'))
          );
        })
    );
    vi.stubGlobal('fetch', fetch);

    const page = new AbortController();
    const pending = readCensusLaboratoryState(
      { patients: [], censusDate: '2026-11-01' },
      undefined,
      page.signal
    );
    const rejection = expect(pending).rejects.toThrow('cancelada');
    await vi.advanceTimersByTimeAsync(0);
    expect(capturedSignal?.aborted).toBe(false);
    if (change === 'session') setSessionGeneration('switched-mid-fetch');
    else page.abort();
    expect(capturedSignal?.aborted).toBe(true);
    await rejection;
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
