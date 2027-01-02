// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RayenExtensionHealthReport } from '@/features/rayen-import/bridge/extensionHealthBridge';
import { RayenDayBootstrapButton } from '@/features/rayen-import/components/RayenDayBootstrapButton';

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  health: {
    connection: 'ready',
    canSync: true,
    message: 'Extensión operativa.',
    report: null as RayenExtensionHealthReport | null,
  },
}));

vi.mock('@/features/rayen-import/hooks/useRayenExtensionHealth', async importOriginal => ({
  ...(await importOriginal<
    typeof import('@/features/rayen-import/hooks/useRayenExtensionHealth')
  >()),
  useRayenExtensionHealth: () => ({ ...mocks.health, refresh: mocks.refresh }),
}));

describe('RayenDayBootstrapButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.refresh.mockResolvedValue({ connection: 'ready', canSync: true, message: 'Operativa.' });
    mocks.health.connection = 'ready';
    mocks.health.canSync = true;
    mocks.health.message = 'Extensión operativa.';
    mocks.health.report = null;
  });

  it('copies the prior census and then requests the reviewed import', async () => {
    const onReady = vi.fn();
    const onCopyPrevious = vi.fn().mockResolvedValue(true);
    render(
      <RayenDayBootstrapButton
        copySourceDate="2026-09-23"
        onCopyPrevious={onCopyPrevious}
        onReady={onReady}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Copiar censo y sincronizar/i }));

    await waitFor(() => expect(onReady).toHaveBeenCalledOnce());
    expect(onCopyPrevious.mock.invocationCallOrder[0]).toBeLessThan(
      onReady.mock.invocationCallOrder[0]
    );
  });

  it('requests the import without warning even if Eloísa is not answering yet', async () => {
    mocks.refresh.mockRejectedValue(new Error('Eloísa dormida'));
    mocks.health.connection = 'offline';
    mocks.health.canSync = false;
    const onReady = vi.fn();
    render(
      <RayenDayBootstrapButton
        copySourceDate="2026-09-23"
        onCopyPrevious={vi.fn().mockResolvedValue(true)}
        onReady={onReady}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Copiar censo y sincronizar/i }));

    await waitFor(() => expect(onReady).toHaveBeenCalledOnce());
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it('does not start Eloísa when the previous-day copy fails', async () => {
    const onReady = vi.fn();
    render(
      <RayenDayBootstrapButton
        copySourceDate="2026-09-23"
        onCopyPrevious={vi.fn().mockResolvedValue(false)}
        onReady={onReady}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Copiar censo y sincronizar/i }));
    expect(
      await screen.findByText(/El censo anterior todavía no se copió\. Vuelve a intentarlo\./)
    ).toBeVisible();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(onReady).not.toHaveBeenCalled();
  });
});

describe('compact copy connection summary', () => {
  it.each(['Ficha Médico', 'Gestión de Camas'])(
    'does not show ready when %s is unavailable',
    source => {
      mocks.health.connection = 'blocked';
      mocks.health.canSync = false;
      mocks.health.message = `${source}: sesión vencida`;
      render(
        <RayenDayBootstrapButton
          copySourceDate="2026-09-23"
          onCopyPrevious={vi.fn()}
          onReady={vi.fn()}
        />
      );
      expect(screen.getByTestId('eloisa-bootstrap-status')).toHaveTextContent(
        'Conexión incompleta'
      );
      expect(screen.getByTestId('eloisa-bootstrap-status')).toHaveAttribute(
        'title',
        `${source}: sesión vencida`
      );
      expect(screen.getByText('23 de septiembre de 2026')).toHaveAttribute(
        'datetime',
        '2026-09-23'
      );
      expect(screen.getByRole('button', { name: 'Copiar censo y sincronizar' })).toBeEnabled();
    }
  );

  it('shows each Eloísa page status and offers an open link only for pages without an active session', () => {
    mocks.health.connection = 'blocked';
    mocks.health.canSync = false;
    mocks.health.message = 'Gestión de Camas sin sesión.';
    mocks.health.report = {
      version: '0.48.450',
      protocolVersion: 5,
      checkedAt: '2026-09-23T15:00:00.000Z',
      fichaMedico: { status: 'ready', message: 'Sesión activa.' },
      gestionCamas: { status: 'missing', reason: 'tab_missing', message: 'Pestaña cerrada.' },
    };

    const { rerender } = render(
      <RayenDayBootstrapButton
        copySourceDate="2026-09-23"
        onCopyPrevious={vi.fn()}
        onReady={vi.fn()}
      />
    );

    const fichaRow = screen.getByTestId('eloisa-source-status-fichaMedico');
    const camasRow = screen.getByTestId('eloisa-source-status-gestionCamas');
    expect(fichaRow).toHaveTextContent('Ficha Clínica Eloísa');
    expect(fichaRow).toHaveTextContent('Conectada');
    expect(within(fichaRow).queryByRole('link')).toBeNull();

    expect(camasRow).toHaveTextContent('Gestión de Camas Eloísa');
    expect(camasRow).toHaveTextContent('Cerrada');
    const openCamas = within(camasRow).getByRole('link', {
      name: 'Abrir Gestión de Camas Eloísa',
    });
    expect(openCamas).toHaveAttribute('href', 'https://hospitalizado.rayensalud.cl/');
    expect(openCamas).toHaveAttribute('target', '_blank');

    mocks.health.report = {
      ...mocks.health.report,
      fichaMedico: { status: 'stale', reason: 'session_expired', message: 'Sesión vencida.' },
      gestionCamas: { status: 'ready', message: 'Sesión activa.' },
    };
    rerender(
      <RayenDayBootstrapButton
        copySourceDate="2026-09-23"
        onCopyPrevious={vi.fn()}
        onReady={vi.fn()}
      />
    );

    const openFicha = within(screen.getByTestId('eloisa-source-status-fichaMedico')).getByRole(
      'link',
      { name: 'Abrir Ficha Clínica Eloísa' }
    );
    expect(openFicha).toHaveAttribute(
      'href',
      'https://fichamedico.rayensalud.cl/dashboard/encounter-list-nurse'
    );
    expect(
      within(screen.getByTestId('eloisa-source-status-gestionCamas')).queryByRole('link')
    ).toBeNull();
  });
});

describe('creation schedule lock', () => {
  it('keeps the action visible and prevents copy and sync when disabled', () => {
    const onCopyPrevious = vi.fn();
    const onReady = vi.fn();
    render(
      <RayenDayBootstrapButton
        disabled
        disabledReason="Disponible desde las 08:00"
        copySourceDate="2026-09-23"
        onCopyPrevious={onCopyPrevious}
        onReady={onReady}
      />
    );
    const button = screen.getByRole('button', { name: 'Copiar censo y sincronizar' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onCopyPrevious).not.toHaveBeenCalled();
    expect(onReady).not.toHaveBeenCalled();
  });

  it('shows a copy-only action without Eloísa connection status when syncAfterCopy is false', async () => {
    const onCopyPrevious = vi.fn().mockResolvedValue(true);
    const onReady = vi.fn();
    render(
      <RayenDayBootstrapButton
        copySourceDate="2026-09-20"
        syncAfterCopy={false}
        onCopyPrevious={onCopyPrevious}
        onReady={onReady}
      />
    );
    const button = screen.getByRole('button', { name: 'Copiar censo anterior' });
    expect(button).toBeEnabled();
    expect(
      screen.getByText(/sincronización con Eloísa está disponible únicamente para el censo de hoy/i)
    ).toBeVisible();
    expect(screen.queryByTestId('eloisa-bootstrap-status')).not.toBeInTheDocument();
    fireEvent.click(button);
    await waitFor(() => expect(onCopyPrevious).toHaveBeenCalledOnce());
  });
});
