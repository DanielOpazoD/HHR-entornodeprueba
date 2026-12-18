// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { SyncStatusIndicator } from '@/components/layout/SyncStatusIndicator';
import { OperationalSyncBanner } from '@/components/ui/OperationalSyncBanner';
const counts = vi.hoisted(() => ({ failed: 0, conflict: 0 }));
vi.mock('@/hooks/useSyncQueueAlertCounts', () => ({ useSyncQueueAlertCounts: () => counts }));

const mockUseDailyRecordStatus = vi.hoisted(() => vi.fn());

vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordStatus: () => mockUseDailyRecordStatus(),
}));

describe('layout SyncStatusIndicator', () => {
  it.each(['idle', 'saved', 'local'] as const)(
    'keeps a reserved right-bar slot when sync status is %s',
    syncStatus => {
      mockUseDailyRecordStatus.mockReturnValue({ syncStatus, lastSyncTime: null });

      render(<SyncStatusIndicator />);

      const slot = screen.getByTestId('sync-status-indicator-slot');
      expect(slot).toHaveClass('h-8');
      expect(slot).toHaveClass('w-[88px]');
      expect(slot).toHaveClass('invisible');
    }
  );

  it('shows a confirmed save in the same slot without a queue action', () => {
    mockUseDailyRecordStatus.mockReturnValue({ syncStatus: 'saved', lastSyncTime: new Date() });
    render(<SyncStatusIndicator />);
    expect(screen.getByRole('status', { name: /servidor confirmó/ })).toHaveClass('sm:w-[88px]');
    expect(screen.getByText('Guardado')).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each(['error'])('shows %s without an action to manage a queue', syncStatus => {
    mockUseDailyRecordStatus.mockReturnValue({ syncStatus, lastSyncTime: null });
    render(<SyncStatusIndicator />);
    expect(screen.getByRole('status')).not.toHaveAccessibleName(/cola local/i);
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('does not imply confirmation when a manual change is held', () => {
    mockUseDailyRecordStatus.mockReturnValue({ syncStatus: 'saved', lastSyncTime: new Date() });
    counts.conflict = 1;
    render(<SyncStatusIndicator />);
    counts.conflict = 0;
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(/Pendiente|Guardado/)).toBeNull();
  });

  it('uses the same reserved width while saving', () => {
    mockUseDailyRecordStatus.mockReturnValue({ syncStatus: 'saving', lastSyncTime: null });

    render(<SyncStatusIndicator />);

    const indicator = screen.getByTestId('sync-status-indicator-slot');
    expect(indicator).toHaveClass('h-8');
    expect(indicator).toHaveClass('sm:w-[88px]');
    expect(indicator).not.toHaveClass('invisible');
    expect(screen.getByText('Guardando')).toBeInTheDocument();
  });
});

describe('OperationalSyncBanner', () => {
  it('keeps the real save error without a queue action', () => {
    render(
      <OperationalSyncBanner
        visible
        label="Error de sincronización"
        message="Comprueba tu conexión."
        severity="error"
      />
    );

    expect(screen.getByRole('alert')).toHaveTextContent(/Error de sincronización/);
    expect(screen.queryByRole('button', { name: /cola local/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Recargar' })).toBeVisible();
  });
});
