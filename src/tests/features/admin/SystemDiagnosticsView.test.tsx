// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { SystemDiagnosticsView } from '@/features/admin/components/SystemDiagnosticsView';

vi.mock('@/features/admin/components/FunctionsTelemetryView', () => ({
  FunctionsTelemetryView: () => <div>Functions Telemetry View</div>,
}));

vi.mock('@/features/admin/components/SystemHealthDashboard', () => ({
  SystemHealthDashboard: () => <div>System Health</div>,
}));

vi.mock('@/features/admin/components/LocalErrorLogsView', () => ({
  LocalErrorLogsView: () => <div>Local Error Logs View</div>,
}));

vi.mock('@/features/admin/components/SyncIncidentsView', () => ({
  SyncIncidentsView: () => <div>Sync Incidents View</div>,
}));

describe('SystemDiagnosticsView (Observabilidad)', () => {
  it('opens on sync incidents by default without duplicating clinical audit', () => {
    render(<SystemDiagnosticsView />);
    expect(screen.getByText('Sync Incidents View')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /auditoría clínica/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /errores locales/i })).toBeInTheDocument();
  });

  it('switches to services telemetry, equipment health and local errors tabs', async () => {
    const user = userEvent.setup();
    render(<SystemDiagnosticsView />);

    await user.click(screen.getByRole('button', { name: /servicios externos/i }));
    expect(screen.getByText('Functions Telemetry View')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /estado de equipos/i }));
    expect(screen.getByText('System Health')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /errores locales/i }));
    expect(screen.getByText('Local Error Logs View')).toBeInTheDocument();
  });

  it('supports opening directly on a requested initialTabId', () => {
    render(<SystemDiagnosticsView initialTabId="SERVICES" />);
    expect(screen.getByText('Functions Telemetry View')).toBeInTheDocument();
  });
});
