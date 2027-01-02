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
    ['error', true, false, 'Error'],
    ['error', false, true, 'Error'],
    ['saving', true, false, 'Limitado'],
    ['idle', true, true, 'Limitado'],
    ['saving', false, false, 'Sin red'],
    ['saved', false, false, 'Sin red'],
    ['local', false, true, 'Local'],
  ] as const)(
    'prioriza %s con limitado=%s y red=%s → %s',
    (syncStatus, limited, connected, label) => {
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

  it('conserva el detalle y la recuperación local cuando hay error, modo limitado y sin red', async () => {
    fallback.mockReturnValue(true);
    const reload = vi.spyOn(defaultBrowserWindowRuntime, 'reload').mockImplementation(() => {});
    renderIndicator(
      <SyncStatusIndicator isFirebaseConnected={false} />,
      { syncStatus: 'error', lastSyncTime: new Date() },
      true
    );
    const trigger = screen.getByRole('button', { name: /Error/ });
    fireEvent.click(trigger);
    const panel = screen.getByRole('region');
    expect(panel).toHaveTextContent('Guardado sin confirmar.');
    expect(panel).toHaveTextContent('Sin conexión al servidor (modo solo lectura)');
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
