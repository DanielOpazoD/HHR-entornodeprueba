// @vitest-environment jsdom
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DailyRecordProvider } from '@/context/DailyRecordContext';
import type { DailyRecordContextType } from '@/context/dailyRecordContextContracts';
import { UIProvider } from '@/context/UIContext';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import { SyncStatusIndicator } from '@/components/layout/SyncStatusIndicator';
import { OperationalSyncBanner } from '@/components/ui/OperationalSyncBanner';
import { createCensusTestDailyRecordValue } from '@/tests/support/censusTestHarness';

const counts = vi.hoisted(() => ({ failed: 0, conflict: 0 }));
vi.mock('@/hooks/useSyncQueueAlertCounts', () => ({ useSyncQueueAlertCounts: () => counts }));

const fallback = vi.hoisted(() => vi.fn(() => false));
vi.mock('@/hooks/useDatabaseFallbackStatus', () => ({ useDatabaseFallbackStatus: fallback }));

const renderIndicator = (
  element: React.ReactElement,
  status: Pick<DailyRecordContextType, 'syncStatus' | 'lastSyncTime'>,
  withUI = false
) => {
  const dailyRecord = createCensusTestDailyRecordValue({ overrides: status });
  return render(element, {
    wrapper: ({ children }) => {
      const content = <DailyRecordProvider value={dailyRecord}>{children}</DailyRecordProvider>;
      return withUI ? <UIProvider>{content}</UIProvider> : content;
    },
  });
};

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
      renderIndicator(<SyncStatusIndicator />, { syncStatus, lastSyncTime: null });

      const slot = screen.getByTestId('sync-status-indicator-slot');
      expect(slot).toHaveClass('h-8');
      expect(slot).toHaveClass('sm:w-[88px]');
      expect(slot).toHaveClass('invisible');
    }
  );

  it('shows a confirmed save in the same slot without a queue action', () => {
    renderIndicator(<SyncStatusIndicator />, { syncStatus: 'saved', lastSyncTime: new Date() });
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
      Object.assign(counts, { failed, conflict });
      fallback.mockReturnValue(limited);
      renderIndicator(
        <SyncStatusIndicator isFirebaseConnected={connected} />,
        { syncStatus, lastSyncTime: new Date() },
        true
      );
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
    counts.failed = 2;
    counts.conflict = 3;
    fallback.mockReturnValue(true);
    const reload = vi.spyOn(defaultBrowserWindowRuntime, 'reload').mockImplementation(() => {});
    renderIndicator(
      <SyncStatusIndicator isFirebaseConnected={false} />,
      { syncStatus: 'saved', lastSyncTime: new Date() },
      true
    );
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
    renderIndicator(<SyncStatusIndicator />, { syncStatus: 'saving', lastSyncTime: null });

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
