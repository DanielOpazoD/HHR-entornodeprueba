// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const { mockReload, mockUseDatabaseFallbackStatus } = vi.hoisted(() => ({
  mockReload: vi.fn(),
  mockUseDatabaseFallbackStatus: vi.fn(),
}));

vi.mock('@/services/storage/indexeddb/indexedDbMaintenanceService', () => ({
  resetLocalDatabase: vi.fn(),
}));

vi.mock('@/hooks/useDatabaseFallbackStatus', () => ({
  useDatabaseFallbackStatus: (...args: unknown[]) => mockUseDatabaseFallbackStatus(...args),
}));

vi.mock('@/shared/runtime/browserWindowRuntimeCore', async () => {
  const { createMockBrowserWindowRuntime } = await import('@/tests/utils/browserWindowRuntimeMock');

  return {
    defaultBrowserWindowRuntime: createMockBrowserWindowRuntime({
      reload: mockReload,
    }),
  };
});

import { resetLocalDatabase } from '@/services/storage/indexeddb/indexedDbMaintenanceService';
import StorageStatusBadge from '@/components/layout/StorageStatusBadge';

describe('StorageStatusBadge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    window.sessionStorage.clear();
    mockUseDatabaseFallbackStatus.mockReturnValue(false);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not render when fallback mode is disabled', () => {
    render(<StorageStatusBadge />);
    expect(screen.queryByText('Guardado local limitado')).not.toBeInTheDocument();
  });

  it('never auto-reloads on fallback so unsent in-memory edits are preserved, and offers manual reload/reset', () => {
    mockUseDatabaseFallbackStatus.mockReturnValue(true);
    render(<StorageStatusBadge />);

    expect(mockReload).not.toHaveBeenCalled();
    expect(screen.queryByText('Guardado local limitado')).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(11_999);
    });
    expect(screen.queryByText('Guardado local limitado')).not.toBeInTheDocument();
    expect(mockReload).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByText('Guardado local limitado')).toBeInTheDocument();
    expect(mockReload).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Recargar/i }));
    expect(mockReload).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Más información/i }));
    fireEvent.click(screen.getByRole('button', { name: /Reiniciar guardado local/i }));
    expect(resetLocalDatabase).toHaveBeenCalled();
  });
});
