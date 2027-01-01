// @vitest-environment jsdom
import { act, renderHook as renderHookBare, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RepositoryProvider, createRepositoryContainer } from '@/context/RepositoryContext';
import { useCensusPromptState } from '@/features/census/hooks/useCensusPromptState';
import { DAILY_RECORD_STORE_CHANGED_EVENT } from '@/services/storage/indexeddb/indexedDbRecordEvents';
import { buildMockDailyRecordRepository } from '@/tests/factories/dailyRecordRepositoryMock';

const local = vi.fn();
const remote = vi.fn();
const previous = vi.fn();
const dates = vi.fn();
const repositories = createRepositoryContainer({
  dailyRecord: {
    ...buildMockDailyRecordRepository(),
    getLocalForDate: local,
    getForDateWithMeta: remote,
    getPreviousDayWithMeta: previous,
    getAvailableDates: dates,
  },
});
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(RepositoryProvider, { value: repositories }, children);
const renderHook = <Result, Props>(
  callback: (props: Props) => Result,
  options?: { initialProps: Props }
) => renderHookBare(callback, { wrapper, ...options });

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
};
const changed = () =>
  window.dispatchEvent(
    new CustomEvent(DAILY_RECORD_STORE_CHANGED_EVENT, {
      detail: { operation: 'save', dates: ['2026-02-14'] },
    })
  );

describe('census prompt reads only yesterday, on demand', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    local.mockResolvedValue({ date: '2026-02-14' });
    remote.mockResolvedValue({
      date: '2026-02-14',
      record: null,
      serverConfirmed: true,
      conflictSummary: { kind: 'remote_missing' },
    });
  });

  it('never lists census dates nor scans for an earlier day', async () => {
    const view = renderHook(() => useCensusPromptState('2026-02-15'));
    await waitFor(() => expect(view.result.current.status).toBe('available'));
    expect(dates).not.toHaveBeenCalled();
    expect(previous).not.toHaveBeenCalled();
  });

  it('answers from the device when yesterday is local, without a server read', async () => {
    const view = renderHook(() => useCensusPromptState('2026-02-15'));
    await waitFor(() =>
      expect(view.result.current).toEqual({ status: 'available', date: '2026-02-14' })
    );
    expect(local).toHaveBeenCalledExactlyOnceWith('2026-02-14');
    expect(remote).not.toHaveBeenCalled();
  });

  it('reads only yesterday from the server when the device lacks it', async () => {
    local.mockResolvedValue(null);
    remote.mockResolvedValue({ record: { date: '2026-02-14' } });
    const view = renderHook(() => useCensusPromptState('2026-02-15'));
    await waitFor(() => expect(view.result.current.status).toBe('available'));
    expect(remote).toHaveBeenCalledExactlyOnceWith('2026-02-14');
  });

  it('asks the server when the device cannot read yesterday', async () => {
    local.mockRejectedValue(new Error('synthetic device read failure'));
    remote.mockResolvedValue({ record: { date: '2026-02-14' } });
    const view = renderHook(() => useCensusPromptState('2026-02-15'));
    await waitFor(() => expect(view.result.current.status).toBe('available'));
    expect(remote).toHaveBeenCalledExactlyOnceWith('2026-02-14');
  });

  it('offers a retry after a failed read and enables copying after recovery', async () => {
    local.mockResolvedValue(null);
    remote
      .mockRejectedValueOnce(new Error('synthetic offline'))
      .mockResolvedValueOnce({ record: { date: '2026-02-14' } });
    const view = renderHook(() => useCensusPromptState('2026-02-15'));
    await waitFor(() => expect(view.result.current.status).toBe('unavailable'));
    act(() => {
      if (view.result.current.status === 'unavailable') view.result.current.retry();
    });
    await waitFor(() =>
      expect(view.result.current).toEqual({ status: 'available', date: '2026-02-14' })
    );
  });

  it('does not read on populated mount, reload or date changes', async () => {
    const first = renderHook(({ date }) => useCensusPromptState(date, false), {
      initialProps: { date: '2026-02-15' },
    });
    await act(async () => {
      changed();
    });
    first.rerender({ date: '2026-02-16' });
    first.unmount();
    renderHook(() => useCensusPromptState('2026-02-16', false));
    await act(async () => {
      changed();
    });
    expect(local).not.toHaveBeenCalled();
    expect(remote).not.toHaveBeenCalled();
  });

  it('reads when an empty day needs it, stops on a populated day, and hides stale answers', async () => {
    const view = renderHook(({ enabled }) => useCensusPromptState('2026-02-15', enabled), {
      initialProps: { enabled: false },
    });
    view.rerender({ enabled: true });
    await waitFor(() => expect(view.result.current.status).toBe('available'));
    expect(local).toHaveBeenCalledTimes(1);
    view.rerender({ enabled: false });
    await act(async () => {
      changed();
    });
    expect(local).toHaveBeenCalledTimes(1);
    const fresh = deferred<{ date: string } | null>();
    local.mockImplementationOnce(() => fresh.promise);
    view.rerender({ enabled: true });
    expect(view.result.current.status).not.toBe('available');
    await act(async () => {
      fresh.resolve(null);
    });
    expect(local).toHaveBeenCalledTimes(2);
    expect(view.result.current.status).not.toBe('available');
  });

  it('ignores a response from a disabled or older day and exposes no stale copy date', async () => {
    const old = deferred<{ date: string }>();
    const current = deferred<{ date: string }>();
    local.mockImplementationOnce(() => old.promise).mockImplementationOnce(() => current.promise);
    const view = renderHook(({ date, enabled }) => useCensusPromptState(date, enabled), {
      initialProps: { date: '2026-02-15', enabled: true },
    });
    view.rerender({ date: '2026-02-16', enabled: false });
    await act(async () => {
      old.resolve({ date: '2026-02-14' });
    });
    expect(view.result.current.status).not.toBe('available');
    view.rerender({ date: '2026-02-16', enabled: true });
    await act(async () => {
      current.resolve({ date: '2026-02-15' });
    });
    await waitFor(() =>
      expect(view.result.current).toEqual({ status: 'available', date: '2026-02-15' })
    );
  });

  it('ignores current-day writes and refreshes after yesterday changes', async () => {
    const view = renderHook(() => useCensusPromptState('2026-02-15'));
    await waitFor(() => expect(view.result.current.status).toBe('available'));
    expect(local).toHaveBeenCalledTimes(1);
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(DAILY_RECORD_STORE_CHANGED_EVENT, {
          detail: { operation: 'save', dates: ['2026-02-15'] },
        })
      );
    });
    expect(local).toHaveBeenCalledTimes(1);
    local.mockResolvedValueOnce(null);
    await act(async () => {
      changed();
    });
    await waitFor(() => expect(view.result.current.status).not.toBe('available'));
    expect(local).toHaveBeenCalledTimes(2);
  });

  it('ignores an older date response that arrives after the new date is already ready', async () => {
    const old = deferred<{ date: string }>();
    local.mockImplementationOnce(() => old.promise).mockResolvedValueOnce({ date: '2026-02-15' });
    const view = renderHook(({ date }) => useCensusPromptState(date), {
      initialProps: { date: '2026-02-15' },
    });
    view.rerender({ date: '2026-02-16' });
    await waitFor(() =>
      expect(view.result.current).toEqual({ status: 'available', date: '2026-02-15' })
    );
    await act(async () => {
      old.resolve({ date: '2026-02-14' });
    });
    expect(view.result.current).toEqual({ status: 'available', date: '2026-02-15' });
  });
});
