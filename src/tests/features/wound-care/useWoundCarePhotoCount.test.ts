// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WoundCarePhotoCountProvider } from '@/features/wound-care/hooks/WoundCarePhotoCountContext';
import { useWoundCarePhotoCount } from '@/features/wound-care/hooks/useWoundCarePhotoCount';
import { WoundCarePhotoRepository } from '@/features/wound-care/services/WoundCarePhotoRepository';
import { logger } from '@/services/utils/loggerService';

vi.mock('@/features/wound-care/services/WoundCarePhotoRepository', () => ({
  WoundCarePhotoRepository: {
    listByEpisode: vi.fn(),
    countByEpisodeKeys: vi.fn(),
  },
}));

const counts = vi.mocked(WoundCarePhotoRepository.countByEpisodeKeys);
const deferred = () => Promise.withResolvers<Record<string, number>>();

const renderCount = (initial: string | null = 'episode-a') => {
  let episode: string | undefined = initial ?? undefined;
  const view = renderHook((token: number) => useWoundCarePhotoCount(episode, token), {
    initialProps: 0,
    wrapper: ({ children }) =>
      React.createElement(
        WoundCarePhotoCountProvider,
        { episodeKeys: episode ? [episode] : [] },
        children
      ),
  });
  return {
    ...view,
    rerender: (next: { episode?: string; token?: number }) => {
      if ('episode' in next) episode = next.episode;
      view.rerender(next.token ?? 0);
    },
  };
};

describe('useWoundCarePhotoCount', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    counts.mockReset().mockResolvedValue({ 'episode-a': 1, 'episode-b': 1 });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('distinguishes pending and unavailable reads from a confirmed empty result', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const pending = deferred();
    counts.mockReturnValueOnce(pending.promise);
    const { result } = renderCount();
    expect(result.current).toEqual({ status: 'loading', previousCount: null });
    await act(async () => pending.reject(new Error('offline')));
    expect(result.current).toEqual({ status: 'unavailable', previousCount: null });

    counts.mockResolvedValueOnce({});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_000);
    });
    expect(result.current).toEqual({ status: 'ready', count: 0 });
  });

  it.each([0, 1])(
    'preserves a confirmed count of %s during refresh and failure for the same episode',
    async count => {
      vi.spyOn(logger, 'warn').mockImplementation(() => {});
      counts.mockResolvedValueOnce({ 'episode-a': count });
      const { result, rerender } = renderCount();
      await act(async () => {});
      expect(result.current).toEqual({ status: 'ready', count });

      const refresh = deferred();
      counts.mockReturnValueOnce(refresh.promise);
      rerender({ token: 1, episode: 'episode-a' });
      expect(result.current).toEqual({ status: 'loading', previousCount: count });
      await act(async () => refresh.reject(new Error('offline')));
      expect(result.current).toEqual({ status: 'unavailable', previousCount: count });

      counts.mockRejectedValueOnce(new Error('offline'));
      await act(async () => rerender({ token: 1, episode: 'episode-b' }));
      expect(result.current).toEqual({ status: 'unavailable', previousCount: null });
    }
  );

  it('skips hidden polling and refreshes once when visible again', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const { result, unmount } = renderCount();
    await act(async () => {});
    expect(result.current).toEqual({ status: 'ready', count: 1 });

    visibility.mockReturnValue('hidden');
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(90_000);
    });
    expect(counts).toHaveBeenCalledTimes(1);

    const pending = deferred();
    counts.mockReturnValueOnce(pending.promise);
    visibility.mockReturnValue('visible');
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(counts).toHaveBeenCalledTimes(2);
    await act(async () => {
      pending.resolve({});
    });
    expect(result.current).toEqual({ status: 'ready', count: 0 });
    unmount();
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(counts).toHaveBeenCalledTimes(2);
  });

  it('defers an initially hidden episode until visible, using the latest selection', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const { result, rerender } = renderCount();
    rerender({ episode: 'episode-b' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(counts).not.toHaveBeenCalled();
    expect(result.current).toEqual({ status: 'loading', previousCount: null });
    visibility.mockReturnValue('visible');
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(counts).toHaveBeenCalledExactlyOnceWith(['episode-b']);
    expect(result.current).toEqual({ status: 'ready', count: 1 });
  });

  it('does not query without an episode', async () => {
    const { result } = renderCount(null);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(result.current).toEqual({ status: 'idle' });
    expect(counts).not.toHaveBeenCalled();
  });

  it('does not display the previous episode count while the next episode loads or is absent', async () => {
    const { result, rerender } = renderCount();
    await act(async () => {});
    expect(result.current).toEqual({ status: 'ready', count: 1 });
    const next = deferred();
    counts.mockReturnValueOnce(next.promise);
    rerender({ episode: 'episode-b' });
    expect(result.current).toEqual({ status: 'loading', previousCount: null });
    await act(async () => {
      next.resolve({ 'episode-a': 1, 'episode-b': 1 });
    });
    expect(result.current).toEqual({ status: 'ready', count: 1 });
    rerender({ episode: undefined });
    expect(result.current).toEqual({ status: 'idle' });
  });

  it('does not overlap slow polling reads and resumes after completion', async () => {
    const pending = deferred();
    counts.mockReturnValueOnce(pending.promise);
    const { result, unmount } = renderCount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(counts).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve({ 'episode-a': 1, 'episode-b': 1 });
    });
    expect(result.current).toEqual({ status: 'ready', count: 1 });
    counts.mockResolvedValueOnce({});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(240_000);
    });
    expect(counts).toHaveBeenCalledTimes(2);
    expect(result.current).toEqual({ status: 'ready', count: 0 });
    unmount();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(counts).toHaveBeenCalledTimes(2);
  });

  it('ignores a late response for the previous episode', async () => {
    const pending = deferred();
    counts.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({});
    const { result, rerender } = renderCount();
    await act(async () => {});
    expect(counts).toHaveBeenCalledTimes(1);
    await act(async () => {
      rerender({ episode: 'episode-b' });
    });
    await act(async () => {
      pending.resolve({ 'episode-a': 1, 'episode-b': 1 });
    });
    expect(result.current).toEqual({ status: 'ready', count: 0 });
  });

  it('discards a late read after leaving and returning to the same episode', async () => {
    const pending = deferred();
    counts.mockReturnValueOnce(pending.promise);
    const { result, rerender } = renderCount();
    await act(async () => {});
    expect(counts).toHaveBeenCalledTimes(1);
    rerender({ episode: undefined });
    await act(async () => rerender({ episode: 'episode-a' }));
    expect(result.current).toEqual({ status: 'ready', count: 1 });
    await act(async () => pending.resolve({ 'episode-a': 8 }));
    expect(result.current).toEqual({ status: 'ready', count: 1 });
  });

  it('refreshes a new episode on a quick return even after a recent read', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const { result, rerender } = renderCount();
    await act(async () => {});
    visibility.mockReturnValue('hidden');
    rerender({ episode: 'episode-b' });
    expect(counts).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue('visible');
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(counts).toHaveBeenLastCalledWith(['episode-b']);
    expect(result.current).toEqual({ status: 'ready', count: 1 });
  });

  it('allows the next poll after a rejected read', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    counts.mockRejectedValueOnce(new Error('offline'));
    const { result } = renderCount();
    await act(async () => {});
    expect(warn).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_000);
    });
    expect(result.current).toEqual({ status: 'ready', count: 1 });
    expect(counts).toHaveBeenCalledTimes(2);
  });

  it('refreshes every 5 minutes instead of every 30 seconds', async () => {
    renderCount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(299_999);
    });
    expect(counts).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(counts).toHaveBeenCalledTimes(2);
  });

  it('re-reads on tab return only when the count is older than a minute', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const switchTab = async (afterMs: number) => {
      visibility.mockReturnValue('hidden');
      act(() => document.dispatchEvent(new Event('visibilitychange')));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(afterMs);
      });
      visibility.mockReturnValue('visible');
      await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    };
    renderCount();
    await act(async () => {});

    await switchTab(30_000);
    expect(counts).toHaveBeenCalledTimes(1);
    await switchTab(30_000);
    expect(counts).toHaveBeenCalledTimes(2);
  });

  it('re-reads right away when the caller asks for a refresh', async () => {
    const { result, rerender } = renderCount();
    await act(async () => {});
    expect(result.current).toEqual({ status: 'ready', count: 1 });
    counts.mockResolvedValueOnce({});
    await act(async () => {
      rerender({ token: 1 });
    });
    expect(counts).toHaveBeenCalledTimes(2);
    expect(result.current).toEqual({ status: 'ready', count: 0 });
  });
});

describe('WoundCarePhotoCountProvider', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(WoundCarePhotoRepository.listByEpisode).mockReset();
    vi.mocked(WoundCarePhotoRepository.countByEpisodeKeys)
      .mockReset()
      .mockResolvedValue({ 'ep-1': 2, 'ep-2': 0, 'ep-3': 1 });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('accepts counts after React remounts effects in Strict Mode', async () => {
    const { result } = renderHook(() => useWoundCarePhotoCount('ep-1'), {
      reactStrictMode: true,
      wrapper: ({ children }) =>
        React.createElement(WoundCarePhotoCountProvider, { episodeKeys: ['ep-1'] }, children),
    });
    await act(async () => {});
    expect(counts).toHaveBeenCalledExactlyOnceWith(['ep-1']);
    expect(result.current).toEqual({ status: 'ready', count: 2 });
  });

  it('reads just the new bed and keeps the original round deadline', async () => {
    const beds = Array.from({ length: 17 }, (_, i) => 'bed-' + i);
    const table = (episodeKeys: string[]) =>
      React.createElement(WoundCarePhotoCountProvider, { episodeKeys });
    const view = render(table(beds));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(240_000);
    });
    expect(counts).toHaveBeenCalledTimes(1);
    await act(async () => view.rerender(table([...beds, 'new'])));
    expect(counts).toHaveBeenLastCalledWith(['new']);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(counts).toHaveBeenCalledTimes(3);
    expect(counts).toHaveBeenLastCalledWith([...beds, 'new'].sort());
  });

  it('does not start a second read for a pending bed when a neighbor arrives', async () => {
    const pending = deferred();
    counts.mockReturnValueOnce(pending.promise);
    const table = (episodeKeys: string[]) =>
      React.createElement(WoundCarePhotoCountProvider, { episodeKeys });
    const view = render(table(['ep-1']));
    await act(async () => {});
    await act(async () => view.rerender(table(['ep-1', 'ep-2'])));
    expect(counts.mock.calls).toEqual([[['ep-1']], [['ep-2']]]);
    await act(async () => pending.resolve({ 'ep-1': 3 }));
  });

  it('batches N episodes into one query, one interval, and one visibility listener, and isolates single-episode refreshes', async () => {
    const addListenerSpy = vi.spyOn(document, 'addEventListener');
    const renderCounts = { 'ep-1': 0, 'ep-2': 0, 'ep-3': 0 };
    const latestStates: Record<string, ReturnType<typeof useWoundCarePhotoCount>> = {};

    const Probe = React.memo(function Probe({
      episodeKey,
      token = 0,
    }: {
      episodeKey: 'ep-1' | 'ep-2' | 'ep-3';
      token?: number;
    }) {
      renderCounts[episodeKey] += 1;
      latestStates[episodeKey] = useWoundCarePhotoCount(episodeKey, token);
      return null;
    });

    const episodeKeys = ['ep-1', 'ep-2', 'ep-3'];
    const { rerender, unmount } = render(
      React.createElement(
        WoundCarePhotoCountProvider,
        { episodeKeys },
        React.createElement(Probe, { episodeKey: 'ep-1', token: 0 }),
        React.createElement(Probe, { episodeKey: 'ep-2', token: 0 }),
        React.createElement(Probe, { episodeKey: 'ep-3', token: 0 })
      )
    );

    await act(async () => {});

    expect(WoundCarePhotoRepository.countByEpisodeKeys).toHaveBeenCalledTimes(1);
    expect(WoundCarePhotoRepository.countByEpisodeKeys).toHaveBeenCalledWith([
      'ep-1',
      'ep-2',
      'ep-3',
    ]);
    expect(WoundCarePhotoRepository.listByEpisode).not.toHaveBeenCalled();
    const visibilityRegistrations = addListenerSpy.mock.calls.filter(
      ([type]) => type === 'visibilitychange'
    );
    expect(visibilityRegistrations).toHaveLength(1);
    expect(latestStates['ep-1']).toEqual({ status: 'ready', count: 2 });
    expect(latestStates['ep-2']).toEqual({ status: 'ready', count: 0 });
    expect(latestStates['ep-3']).toEqual({ status: 'ready', count: 1 });

    // Bumping refreshToken on ep-1 refreshes only ep-1 and never re-renders ep-2/ep-3.
    const ep2RendersBefore = renderCounts['ep-2'];
    const ep3RendersBefore = renderCounts['ep-3'];
    counts.mockResolvedValueOnce({ 'ep-1': 3 });

    rerender(
      React.createElement(
        WoundCarePhotoCountProvider,
        { episodeKeys },
        React.createElement(Probe, { episodeKey: 'ep-1', token: 1 }),
        React.createElement(Probe, { episodeKey: 'ep-2', token: 0 }),
        React.createElement(Probe, { episodeKey: 'ep-3', token: 0 })
      )
    );

    await act(async () => {});

    expect(counts).toHaveBeenLastCalledWith(['ep-1']);
    expect(latestStates['ep-1']).toEqual({ status: 'ready', count: 3 });
    expect(renderCounts['ep-2']).toBe(ep2RendersBefore);
    expect(renderCounts['ep-3']).toBe(ep3RendersBefore);

    // 5-minute poll fires one batched read, not N per-row reads.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_000);
    });
    expect(counts).toHaveBeenCalledTimes(3);
    expect(WoundCarePhotoRepository.listByEpisode).not.toHaveBeenCalled();

    unmount();
  });

  it('marks batched episodes unavailable on failure without collapsing to zero and preserves previousCount', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.mocked(WoundCarePhotoRepository.countByEpisodeKeys).mockRejectedValueOnce(
      new Error('offline')
    );

    const { result } = renderHook(() => useWoundCarePhotoCount('ep-1'), {
      wrapper: ({ children }) =>
        React.createElement(WoundCarePhotoCountProvider, { episodeKeys: ['ep-1'] }, children),
    });

    await act(async () => {});
    expect(result.current).toEqual({ status: 'unavailable', previousCount: null });

    vi.mocked(WoundCarePhotoRepository.countByEpisodeKeys).mockResolvedValueOnce({ 'ep-1': 4 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_000);
    });
    expect(result.current).toEqual({ status: 'ready', count: 4 });

    vi.mocked(WoundCarePhotoRepository.countByEpisodeKeys).mockRejectedValueOnce(
      new Error('network')
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_000);
    });
    expect(result.current).toEqual({ status: 'unavailable', previousCount: 4 });
  });

  it('ignores an older in-flight batch resolution for an episode refreshed more recently', async () => {
    let resolveBatch!: (value: Record<string, number>) => void;
    vi.mocked(WoundCarePhotoRepository.countByEpisodeKeys).mockReturnValueOnce(
      new Promise<Record<string, number>>(res => {
        resolveBatch = res;
      })
    );
    counts.mockResolvedValueOnce({ 'ep-1': 2 });

    const { result, rerender } = renderHook(({ token }) => useWoundCarePhotoCount('ep-1', token), {
      initialProps: { token: 0 },
      wrapper: ({ children }) =>
        React.createElement(WoundCarePhotoCountProvider, { episodeKeys: ['ep-1'] }, children),
    });

    expect(result.current).toEqual({ status: 'loading', previousCount: null });

    await act(async () => {});
    // Modal closes and runs targeted refresh while initial batch is still pending.
    await act(async () => {
      rerender({ token: 1 });
    });
    expect(result.current).toEqual({ status: 'ready', count: 2 });

    // Stale batch resolves with older count 0; must not overwrite fresher count 2.
    await act(async () => {
      resolveBatch({ 'ep-1': 0 });
    });
    expect(result.current).toEqual({ status: 'ready', count: 2 });
  });

  it('skips batch polling while offline and refreshes when connectivity returns', async () => {
    const onlineSpy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    vi.mocked(WoundCarePhotoRepository.countByEpisodeKeys).mockResolvedValue({ 'ep-1': 3 });

    const { result } = renderHook(() => useWoundCarePhotoCount('ep-1'), {
      wrapper: ({ children }) =>
        React.createElement(WoundCarePhotoCountProvider, { episodeKeys: ['ep-1'] }, children),
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_000);
    });
    expect(WoundCarePhotoRepository.countByEpisodeKeys).not.toHaveBeenCalled();

    onlineSpy.mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(WoundCarePhotoRepository.countByEpisodeKeys).toHaveBeenCalledTimes(1);
    expect(result.current).toEqual({ status: 'ready', count: 3 });
  });
});
