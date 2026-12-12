// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createComponentLoader } from '@/components/ui/createComponentLoader';

it('waits for activation, shares the download and reopens immediately', async () => {
  const component = () => null;
  const resolve = vi.fn(async () => component);
  const { useLoaded } = createComponentLoader(resolve);
  const first = renderHook((enabled: boolean) => useLoaded(enabled), { initialProps: false });
  expect(resolve).not.toHaveBeenCalled();
  first.rerender(true);
  const second = renderHook(() => useLoaded());
  first.unmount();
  await waitFor(() => expect(second.result.current).toBe(component));
  expect(renderHook(() => useLoaded()).result.current).toBe(component);
  expect(resolve).toHaveBeenCalledTimes(1);
});

it('allows a new opening to retry after a failed download', async () => {
  const resolve = vi.fn(async () => 'ready').mockRejectedValueOnce(new Error('offline'));
  const { useLoaded } = createComponentLoader(resolve);
  const first = renderHook(() => useLoaded());
  await waitFor(() => expect(first.result.current).toBeNull());
  first.unmount();
  const retry = renderHook(() => useLoaded());
  await waitFor(() => expect(retry.result.current).toBe('ready'));
  expect(resolve).toHaveBeenCalledTimes(2);
});
