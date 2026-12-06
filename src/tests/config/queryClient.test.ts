import { describe, expect, it } from 'vitest';
import { queryClient } from '@/config/queryClient';
import { clearQueryCache } from '@/config/queryCacheClearRegistry';

describe('global query defaults', () => {
  it('refetches on tab return, mount and reconnect only when the data is stale', () => {
    const queries = queryClient.getDefaultOptions().queries;
    expect(queries?.refetchOnWindowFocus).toBe(true);
    expect(queries?.refetchOnReconnect).toBe(true);
    expect(queries?.refetchOnMount).toBe(true);
    expect(queries?.staleTime).toBe(5 * 60 * 1000);
    expect(queryClient.getDefaultOptions().mutations?.retry).toBe(false);
  });

  it('clears the singleton queryClient synchronously via the decoupled registry', () => {
    queryClient.setQueryData(['registry-clear-check'], { ok: true });
    expect(queryClient.getQueryData(['registry-clear-check'])).toEqual({ ok: true });

    clearQueryCache();

    expect(queryClient.getQueryData(['registry-clear-check'])).toBeUndefined();
  });
});
