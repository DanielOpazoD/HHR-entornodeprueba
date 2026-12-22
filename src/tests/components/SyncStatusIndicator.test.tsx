// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { UIProvider } from '@/context/UIContext';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import { SyncStatusIndicator } from '@/components/layout/SyncStatusIndicator';
import { OperationalSyncBanner } from '@/components/ui/OperationalSyncBanner';
const counts = vi.hoisted(() => ({ failed: 0, conflict: 0 }));
vi.mock('@/hooks/useSyncQueueAlertCounts', () => ({ useSyncQueueAlertCounts: () => counts }));

const fallback = vi.hoisted(() => vi.fn(() => false));
vi.mock('@/hooks/useDatabaseFallbackStatus', () => ({ useDatabaseFallbackStatus: fallback }));

const mockUseDailyRecordStatus = vi.hoisted(() => vi.fn());

vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordStatus: () => mockUseDailyRecordStatus(),
}));

describe('layout SyncStatusIndicator', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    counts.failed = 0;
    counts.conflict = 0;
    fallback.mockReturnValue(false);
  });

  it.each(['idle', 'saved'] as const)(
    'keeps a reserved right-bar slot when sync status is %s',
    syncStatus => {
      mockUseDailyRecordStatus.mockReturnValue({ syncStatus, lastSyncTime: null });

      render(<SyncStatusIndicator />);

      const slot = screen.getByTestId('sync-status-indicator-slot');
      expect(slot).toHaveClass('h-8');
      expect(slot).toHaveClass('sm:w-[88px]');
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

  it.each([
    ['idle', 1, 1, true, false, 'Error'],
    ['saved', 1, 0, false, true, 'Error'],
    ['saving', 1, 1, false, true, 'Error'],
    ['error', 0, 1, false, true, 'Error'],
    ['saved', 0, 1, true, false, 'Revisar'],
    ['idle', 0, 1, false, true, 'Revisar'],
    ['saving', 0, 0, true, false, 'Limitado'],
    ['saving', 0, 0, false, false, 'Sin red'],
    ['local', 0, 0, false, true, 'Local'],
  ] as const)(
    'prioriza %s con fallos=%i, conflictos=%i, limitado=%s y red=%s → %s',
    (syncStatus, failed, conflict, limited, connected, label) => {
      mockUseDailyRecordStatus.mockReturnValue({ syncStatus, lastSyncTime: new Date() });
      Object.assign(counts, { failed, conflict });
      fallback.mockReturnValue(limited);
      render(<SyncStatusIndicator isFirebaseConnected={connected} />, { wrapper: UIProvider });
      const trigger = screen.getByRole('button');
      expect(trigger).toHaveTextContent(label);
      expect(screen.getByRole(label === 'Error' ? 'alert' : 'status')).not.toBeEmptyDOMElement();
      expect(trigger).toHaveClass('sm:w-[88px]');
      expect(screen.queryByText('Guardado')).toBeNull();
      expect(screen.queryByRole('region')).toBeNull();
      fireEvent.click(trigger);
      expect(screen.getByRole('region').id).toBe(trigger.getAttribute('aria-controls'));
      expect(screen.getByRole('button', { name: 'Recargar' })).toBeVisible();
      fireEvent.keyDown(trigger, { key: 'Escape' });
      expect(screen.queryByRole('region')).toBeNull();
      expect(trigger).toHaveFocus();
    }
  );

  it('conserva el detalle y la recuperación local si además hay fallos y conflictos', async () => {
    mockUseDailyRecordStatus.mockReturnValue({ syncStatus: 'saved', lastSyncTime: new Date() });
    counts.failed = 2;
    counts.conflict = 3;
    fallback.mockReturnValue(true);
    const reload = vi.spyOn(defaultBrowserWindowRuntime, 'reload').mockImplementation(() => {});
    render(<SyncStatusIndicator isFirebaseConnected={false} />, { wrapper: UIProvider });
    const trigger = screen.getByRole('button', { name: /Error/ });
    fireEvent.click(trigger);
    const panel = screen.getByRole('region');
    expect(panel).toHaveTextContent('2 cambios con error');
    expect(panel).toHaveTextContent('3 conflictos pendientes de revisión');
    expect(panel).toHaveTextContent('Sin conexión al servidor');
    expect(reload).not.toHaveBeenCalled();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('region')).toBeNull();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Reiniciar guardado local' }));
    expect(screen.queryByRole('region')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar' }));
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Recargar' }));
    expect(reload).toHaveBeenCalledOnce();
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
