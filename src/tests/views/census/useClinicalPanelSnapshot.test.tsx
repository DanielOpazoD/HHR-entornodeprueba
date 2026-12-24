// @vitest-environment jsdom
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RayenClinicalPanelResult } from '@/features/rayen-import/bridge/clinicalPanelBridge';

const mocks = vi.hoisted(() => ({ request: vi.fn(), timing: vi.fn() }));
vi.mock('@/services/observability/dailyActionTiming', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/observability/dailyActionTiming')>()),
  recordDailyActionTiming: (...args: unknown[]) => mocks.timing(...args),
}));
vi.mock('@/features/rayen-import/clinical-panel', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/rayen-import/clinical-panel')>()),
  requestClinicalPanel: (...args: unknown[]) => mocks.request(...args),
}));
import { useClinicalPanelSnapshot } from '@/features/census/components/patient-row/useClinicalPanelSnapshot';

const payload = (label: string): RayenClinicalPanelResult => ({
  events: [],
  carePlan: { carePlanHeaders: [], medicationStates: [] },
  documents: [
    {
      id: label,
      name: label,
      classification: '',
      fileName: '',
      attachedBy: '',
      facility: '',
      createdAt: '',
    },
  ],
});
const deferred = () => {
  let resolve!: (value: RayenClinicalPanelResult) => void;
  const promise = new Promise<RayenClinicalPanelResult>(done => {
    resolve = done;
  });
  return { promise, resolve };
};

describe('clinical panel snapshot ownership', () => {
  beforeEach(() => {
    mocks.request.mockReset();
    mocks.timing.mockReset();
  });

  it('shows the panel before asking for documents and reads them when the manager opens', async () => {
    const list = deferred();
    mocks.request
      .mockResolvedValueOnce({ ...payload('panel'), documents: undefined, documentsDeferred: true })
      .mockReturnValueOnce(list.promise);
    const { result, rerender } = renderHook(
      ({ open }) => useClinicalPanelSnapshot('episode-a', open),
      { initialProps: { open: false } }
    );

    await waitFor(() => expect(result.current.state.phase).toBe('ready'));
    expect(result.current.documentState.phase).toBe('deferred');
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith(
      'episode-a',
      undefined,
      expect.any(AbortSignal),
      { section: 'clinical' }
    );

    rerender({ open: true });
    expect(result.current.state.phase).toBe('ready');
    expect(result.current.documentState.phase).toBe('loading');
    expect(mocks.request).toHaveBeenLastCalledWith(
      'episode-a',
      undefined,
      expect.any(AbortSignal),
      { section: 'documents' }
    );
    await act(async () => list.resolve(payload('current-documents')));
    expect(result.current.documentState).toMatchObject({
      phase: 'ready',
      documents: [{ id: 'current-documents' }],
    });
    rerender({ open: false });
    rerender({ open: true });
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });

  it('aborts a deferred listing when the user changes the episode', async () => {
    const stale = deferred();
    mocks.request
      .mockResolvedValueOnce({ ...payload('panel'), documents: undefined, documentsDeferred: true })
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(payload('new-episode'));
    const { result, rerender } = renderHook(
      ({ episode }) => useClinicalPanelSnapshot(episode, true),
      {
        initialProps: { episode: 'episode-a' },
      }
    );
    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
    const signal = mocks.request.mock.calls[1][2] as AbortSignal;

    rerender({ episode: 'episode-b' });
    expect(signal.aborted).toBe(true);
    await act(async () => stale.resolve(payload('old-episode')));

    expect(result.current.documentState).toMatchObject({
      phase: 'ready',
      documents: [{ id: 'new-episode' }],
    });
  });

  it('discards a late read and clears documents when the session changes in the same episode', async () => {
    const stale = deferred();
    const next = deferred();
    mocks.request
      .mockResolvedValueOnce(payload('old'))
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(next.promise);
    const { result } = renderHook(() => useClinicalPanelSnapshot('same-episode'));
    await waitFor(() => expect(result.current.state.phase).toBe('ready'));
    act(() => result.current.reload());
    const signal = mocks.request.mock.calls[1][2] as AbortSignal;
    act(() => setSessionGeneration('replacement-session'));
    expect(result.current.documentState.phase).toBe('loading');
    expect(signal.aborted).toBe(true);
    await act(async () => next.resolve(payload('new')));
    await act(async () => stale.resolve(payload('stale')));
    expect(result.current.documentState).toMatchObject({
      phase: 'ready',
      documents: [{ id: 'new' }],
    });
  });

  it('hides an already settled snapshot while the same episode is read in the new session', async () => {
    const next = deferred();
    mocks.request.mockResolvedValueOnce(payload('old-ready')).mockReturnValueOnce(next.promise);
    const { result } = renderHook(() => useClinicalPanelSnapshot('same-episode'));
    await waitFor(() =>
      expect(result.current.documentState).toMatchObject({
        phase: 'ready',
        documents: [{ id: 'old-ready' }],
      })
    );
    act(() => setSessionGeneration('settled-replacement-session'));
    expect(result.current.state.phase).toBe('loading');
    expect(result.current.documentState.phase).toBe('loading');
    await act(async () => next.resolve(payload('new-ready')));
    expect(result.current.documentState).toMatchObject({
      phase: 'ready',
      documents: [{ id: 'new-ready' }],
    });
  });

  it('coalesces repeated refresh clicks while the current request is pending', async () => {
    const pending = deferred();
    mocks.request.mockReturnValue(pending.promise);
    const { result } = renderHook(() => useClinicalPanelSnapshot('episode-a'));
    act(() => {
      result.current.reload();
      result.current.reload();
    });
    expect(mocks.request).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(payload('current')));
    expect(result.current.documentState).toMatchObject({
      phase: 'ready',
      documents: [{ id: 'current' }],
    });
  });

  it('clears the old snapshot and aborts an old reload when the episode changes', async () => {
    const stale = deferred();
    const next = deferred();
    mocks.request
      .mockResolvedValueOnce(payload('a'))
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(next.promise);
    const { result, rerender } = renderHook(({ episode }) => useClinicalPanelSnapshot(episode), {
      initialProps: { episode: 'a' },
    });
    await waitFor(() => expect(result.current.state.phase).toBe('ready'));
    act(() => result.current.reload());
    const oldSignal = mocks.request.mock.calls[1][2] as AbortSignal;
    rerender({ episode: 'b' });
    expect(result.current.state.phase).toBe('loading');
    expect(result.current.documentState.phase).toBe('loading');
    expect(oldSignal?.aborted).toBe(true);
    await act(async () => next.resolve(payload('b')));
    await act(async () => stale.resolve(payload('a-stale')));
    expect(result.current.documentState).toMatchObject({
      phase: 'ready',
      documents: [{ id: 'b' }],
    });
  });

  it('aborts on unmount and allows a fresh request on reopen', async () => {
    const pending = deferred();
    mocks.request.mockReturnValue(pending.promise);
    const first = renderHook(() => useClinicalPanelSnapshot('a'));
    const signal = mocks.request.mock.calls[0][2] as AbortSignal;
    first.unmount();
    expect(signal?.aborted).toBe(true);
    const second = renderHook(() => useClinicalPanelSnapshot('a'));
    expect(mocks.request).toHaveBeenCalledTimes(2);
    second.unmount();
    await act(async () => pending.resolve(payload('late')));
  });

  it('turns a rejected request into a retryable error', async () => {
    mocks.request
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValueOnce(payload('retry'));
    const { result } = renderHook(() => useClinicalPanelSnapshot('a'));
    await waitFor(() => expect(result.current.state.phase).toBe('error'));
    expect(result.current.documentState.phase).toBe('error');
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.state.phase).toBe('ready'));
  });

  it('times each read the person sees, and not one they closed before it arrived', async () => {
    const closed = deferred();
    mocks.request
      .mockReturnValueOnce(closed.promise)
      .mockResolvedValueOnce(payload('shown'))
      .mockResolvedValueOnce({ ...payload('failed'), error: 'Eloísa no respondió' });
    const first = renderHook(() => useClinicalPanelSnapshot('a'));
    first.unmount();
    await act(async () => closed.resolve(payload('late')));

    const { result } = renderHook(() => useClinicalPanelSnapshot('a'));
    await waitFor(() => expect(result.current.state.phase).toBe('ready'));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.refreshError).toBe('Eloísa no respondió'));
    expect(result.current.state.phase).toBe('ready');
    expect(result.current.isRefreshing).toBe(false);

    expect(mocks.timing.mock.calls.map(([action, , completed]) => [action, completed])).toEqual([
      ['clinical_panel_ready', true],
      ['clinical_panel_ready', false],
    ]);
  });

  it('keeps the loaded panel visible during manual refresh and auto-recovers from refresh or deferred document errors', async () => {
    const refreshDeferred = deferred();
    mocks.request
      .mockResolvedValueOnce({ ...payload('panel'), documents: undefined, documentsDeferred: true })
      .mockResolvedValueOnce({
        ...payload('docs-err'),
        documents: undefined,
        documentError: 'Timeout documentos',
      })
      .mockResolvedValueOnce(payload('docs-recovered'))
      .mockReturnValueOnce(refreshDeferred.promise);

    const { result } = renderHook(() => useClinicalPanelSnapshot('episode-smooth', true));
    await waitFor(() => expect(result.current.state.phase).toBe('ready'));
    await waitFor(() =>
      expect(result.current.documentState).toEqual({
        phase: 'error',
        message: 'Timeout documentos',
      })
    );

    // Document error auto-recovers when browser comes back online without wiping the clinical panel.
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() =>
      expect(result.current.documentState).toMatchObject({
        phase: 'ready',
        documents: [{ id: 'docs-recovered' }],
      })
    );
    expect(result.current.state.phase).toBe('ready');

    // Manual refresh stays non-destructive (`state.phase === 'ready'`, `isRefreshing === true`).
    act(() => result.current.reload());
    expect(result.current.state.phase).toBe('ready');
    expect(result.current.isRefreshing).toBe(true);
    await act(async () => refreshDeferred.resolve(payload('refreshed')));
    expect(result.current.isRefreshing).toBe(false);
    expect(result.current.refreshError).toBeNull();
    expect(result.current.documentState).toMatchObject({
      phase: 'ready',
      documents: [{ id: 'refreshed' }],
    });
  });

  it('auto-recovers from an error state when Eloísa health pushes ready or network comes back online', async () => {
    mocks.request
      .mockResolvedValueOnce({ ...payload('err-1'), error: 'Eloísa no pudo completar la consulta' })
      .mockResolvedValueOnce(payload('recovered-health'))
      .mockResolvedValueOnce({ ...payload('err-2'), error: 'Fallo temporal' })
      .mockResolvedValueOnce(payload('recovered-online'));

    const { result } = renderHook(() => useClinicalPanelSnapshot('episode-recover'));
    await waitFor(() => expect(result.current.state.phase).toBe('error'));

    // Extension pushes healthy Ficha Médico report → panel recovers automatically without manual click.
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: window,
          origin: window.location.origin,
          data: {
            type: 'HHR_RAYEN_EXTENSION_HEALTH_PUSH',
            report: {
              version: '0.48.925',
              protocolVersion: 5,
              checkedAt: new Date().toISOString(),
              fichaMedico: { status: 'ready', reason: 'connected', message: 'Disponible' },
              gestionCamas: { status: 'ready', reason: 'connected', message: 'Disponible' },
            },
          },
        })
      );
    });
    await waitFor(() => expect(result.current.state.phase).toBe('ready'));
    expect(result.current.documentState).toMatchObject({
      phase: 'ready',
      documents: [{ id: 'recovered-health' }],
    });

    // Trigger a non-destructive refresh error, then recover automatically on browser `online` event.
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.refreshError).toBe('Fallo temporal'));
    expect(result.current.state.phase).toBe('ready');
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() =>
      expect(result.current.documentState).toMatchObject({
        phase: 'ready',
        documents: [{ id: 'recovered-online' }],
      })
    );
    expect(result.current.refreshError).toBeNull();
    expect(result.current.isRefreshing).toBe(false);
  });

  it('enforces the 2 s cooldown and 3-attempt auto-recovery cap, and resets on manual reload or episode change', async () => {
    let now = 10_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    mocks.request.mockResolvedValue({ ...payload('err'), error: 'Fallo temporal' });

    try {
      const { result, rerender } = renderHook(({ episode }) => useClinicalPanelSnapshot(episode), {
        initialProps: { episode: 'episode-cap' },
      });
      await waitFor(() => expect(result.current.state.phase).toBe('error'));
      expect(mocks.request).toHaveBeenCalledTimes(1);

      const emitOnline = async () => {
        await act(async () => {
          window.dispatchEvent(new Event('online'));
        });
        await waitFor(() => expect(result.current.state.phase).toBe('error'));
      };

      // Attempt 1 succeeds immediately; event inside 2 s cooldown is ignored.
      await emitOnline();
      expect(mocks.request).toHaveBeenCalledTimes(2);
      now += 1_000;
      await emitOnline();
      expect(mocks.request).toHaveBeenCalledTimes(2);

      // Attempts 2 and 3 run after cooldown; 4th consecutive auto-recovery is capped.
      now += 2_100;
      await emitOnline();
      expect(mocks.request).toHaveBeenCalledTimes(3);
      now += 2_100;
      await emitOnline();
      expect(mocks.request).toHaveBeenCalledTimes(4);
      now += 5_000;
      await emitOnline();
      expect(mocks.request).toHaveBeenCalledTimes(4);

      // Manual reload resets the cap so auto-recovery works again.
      await act(async () => result.current.reload());
      await waitFor(() => expect(result.current.state.phase).toBe('error'));
      expect(mocks.request).toHaveBeenCalledTimes(5);
      now += 2_100;
      await emitOnline();
      expect(mocks.request).toHaveBeenCalledTimes(6);

      // Switching episodes resets the cap too.
      rerender({ episode: 'episode-next' });
      await waitFor(() => expect(result.current.state.phase).toBe('error'));
      expect(mocks.request).toHaveBeenCalledTimes(7);
      now += 2_100;
      await emitOnline();
      expect(mocks.request).toHaveBeenCalledTimes(8);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
