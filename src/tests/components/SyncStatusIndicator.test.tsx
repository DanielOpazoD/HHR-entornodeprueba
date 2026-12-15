// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { SyncStatusIndicator } from '@/components/layout/SyncStatusIndicator';
import { OperationalSyncBanner } from '@/components/ui/OperationalSyncBanner';
import { subscribeOpenLocalSyncQueue } from '@/shared/runtime/localSyncQueueEvent';

const mockUseDailyRecordStatus = vi.hoisted(() => vi.fn());

vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordStatus: () => mockUseDailyRecordStatus(),
}));

describe('layout SyncStatusIndicator', () => {
  it.each(['idle', 'saved'] as const)(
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

  it('shows a clickable local-only status button that opens the local sync queue', () => {
    mockUseDailyRecordStatus.mockReturnValue({ syncStatus: 'local', lastSyncTime: null });
    const onOpenQueue = vi.fn();
    const unsubscribe = subscribeOpenLocalSyncQueue(onOpenQueue);

    render(<SyncStatusIndicator />);

    const indicator = screen.getByTestId('sync-status-indicator-slot');
    expect(indicator.tagName).toBe('BUTTON');
    expect(indicator).not.toHaveClass('invisible');
    expect(screen.getByText('Pendiente')).toBeInTheDocument();

    fireEvent.click(indicator);
    expect(onOpenQueue).toHaveBeenCalledOnce();
    unsubscribe();
  });

  it('opens the local sync queue when clicking an error status indicator', () => {
    mockUseDailyRecordStatus.mockReturnValue({ syncStatus: 'error', lastSyncTime: null });
    const onOpenQueue = vi.fn();
    const unsubscribe = subscribeOpenLocalSyncQueue(onOpenQueue);

    render(<SyncStatusIndicator />);

    fireEvent.click(screen.getByRole('button', { name: /Error:/i }));
    expect(onOpenQueue).toHaveBeenCalledOnce();
    unsubscribe();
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
  it('uses role="alert" on errors and opens the local sync queue from its button', () => {
    const onOpenQueue = vi.fn();
    const unsubscribe = subscribeOpenLocalSyncQueue(onOpenQueue);

    render(
      <OperationalSyncBanner
        visible
        label="Error de sincronización"
        message="Revisa la cola local."
        severity="error"
        showLocalQueueAction
      />
    );

    expect(screen.getByRole('alert')).toHaveTextContent(/Error de sincronización/);
    fireEvent.click(screen.getByRole('button', { name: 'Ver cola local' }));
    expect(onOpenQueue).toHaveBeenCalledOnce();
    unsubscribe();
  });
});
