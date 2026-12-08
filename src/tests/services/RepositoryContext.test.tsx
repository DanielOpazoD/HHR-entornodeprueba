// @vitest-environment jsdom
import React from 'react';
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  RepositoryProvider,
  createRepositoryContainer,
  useRepositories,
} from '@/context/RepositoryContext';
import { defaultDailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';

describe('RepositoryContext', () => {
  it('returns the default repository container without requiring a wrapper', () => {
    const { result } = renderHook(() => useRepositories());
    expect(result.current.dailyRecord).toBe(defaultDailyRecordRepositoryPort);
  });

  it('allows tests to inject explicit repository doubles', () => {
    const customDailyRecordRepository = {
      getForDate: vi.fn(),
    } as never;

    const repositories = createRepositoryContainer({
      dailyRecord: customDailyRecordRepository,
    });

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <RepositoryProvider value={repositories}>{children}</RepositoryProvider>
    );

    const { result } = renderHook(() => useRepositories(), { wrapper });

    expect(result.current.dailyRecord).toBe(customDailyRecordRepository);
  });
});
