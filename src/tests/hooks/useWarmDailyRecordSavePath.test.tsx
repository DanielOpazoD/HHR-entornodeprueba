// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dailyRecordWriteLogger } from '@/services/repositories/repositoryLoggers';
const loaders = vi.hoisted(() => ({
  write: vi.fn(),
  outbox: vi.fn(),
}));
vi.mock('@/application/ports/dailyRecordPort', () => ({
  loadDailyRecordWriteService: loaders.write,
}));
vi.mock('@/services/storage/sync/dailyRecordOutboxLoader', () => ({
  loadDailyRecordOutbox: loaders.outbox,
}));
import { useWarmDailyRecordSavePath } from '@/hooks/useWarmDailyRecordSavePath';

describe('authenticated save path preload', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    warnSpy = vi.spyOn(dailyRecordWriteLogger, 'warn').mockImplementation(() => {});
    loaders.write.mockResolvedValue({});
    loaders.outbox.mockResolvedValue({});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });
  it('loads once on mount, without repeating on renders or online after success', async () => {
    const { rerender, unmount } = renderHook(() => useWarmDailyRecordSavePath());
    await waitFor(() => expect(loaders.outbox).toHaveBeenCalledTimes(1));
    await act(async () => {});
    rerender();
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(loaders.write).toHaveBeenCalledTimes(1);
    unmount();
  });
  it('silently retries failed loading on online and removes the listener on unmount', async () => {
    loaders.write.mockRejectedValueOnce(new Error('synthetic offline module'));
    const { unmount } = renderHook(() => useWarmDailyRecordSavePath());
    await waitFor(() => expect(warnSpy).toHaveBeenCalledTimes(1));
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(loaders.write).toHaveBeenCalledTimes(2);
    expect(loaders.outbox).toHaveBeenCalledTimes(2);
    unmount();
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(loaders.write).toHaveBeenCalledTimes(2);
  });
});
