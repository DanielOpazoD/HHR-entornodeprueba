// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { RayenSyncHistoryModal } from '@/features/rayen-import/components/RayenSyncHistoryModal';

it('shows actionable missing information before expandable technical metrics', async () => {
  render(
    <RayenSyncHistoryModal
      isOpen
      onClose={vi.fn()}
      recovery={null}
      recoveryBusy={false}
      onRecoveryAction={vi.fn()}
      history={[
        {
          id: 'synthetic-partial',
          startedAt: '2026-09-05T20:00:00Z',
          by: 'Operador de prueba',
          status: 'partial',
          source: {
            extensionVersion: '0.48.55',
            protocolVersion: 1,
            fichaMedico: 'ready',
            gestionCamas: 'ready',
          },
          coverage: {
            total: 2,
            completed: 1,
            errors: 1,
            sourceErrors: 1,
            completedAt: '2026-09-05T20:00:30Z',
            issues: [{ bedId: 'R1', source: 'devices', reason: 'source_unavailable' }],
          },
          performance: {
            stagesMs: { clinicalReads: 100 },
            counters: { requests: 3, cacheHits: 0, patches: 0, retries: 1, timeouts: 0 },
          },
        },
      ]}
    />
  );
  const issue = screen.getByText(/Cama R1 · Dispositivos: falta leer/);
  const technical = screen.getByTestId('rayen-sync-technical-report');
  expect(issue).not.toBeVisible();
  fireEvent.click(screen.getByText('Qué quedó pendiente en la información clínica'));
  expect(issue).toBeVisible();
  expect(technical).not.toHaveAttribute('open');
  expect(issue.compareDocumentPosition(technical) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Datos clínicos' })).toContainElement(issue);
  expect(screen.queryByRole('region', { name: 'Enfermería y TENS' })).not.toBeInTheDocument();
  expect(screen.queryByTestId('rayen-sync-technical-metrics')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Reporte técnico'));
  expect(technical).toHaveAttribute('open');
  expect(screen.getByText(/Conexiones al iniciar: Ficha ✓ · Camas ✓/)).toBeVisible();
  expect(await screen.findByText(/3 solicitudes Eloísa/)).toBeVisible();
  expect(screen.getByText('Lecturas clínicas')).toBeVisible();
});
