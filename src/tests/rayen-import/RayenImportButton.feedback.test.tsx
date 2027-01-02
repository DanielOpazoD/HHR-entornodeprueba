// @vitest-environment jsdom
import { act, fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { rayenSourceStateLabel } from '@/features/rayen-import/components/RayenConnectionMonitor';
import {
  mocks,
  resetRayenButton,
  renderRayenButton as render,
} from './rayenImportButtonTestFixtures';
import { RayenImportButton } from '@/features/rayen-import/components/RayenImportButton';

const clickLazyControl = async (control: HTMLElement) => {
  await act(async () => {
    fireEvent.click(control);
    // The panel is a real lazy import; wait for its module graph before checking its contents.
    await vi.dynamicImportSettled();
  });
};

describe('RayenImportButton feedback', () => {
  beforeEach(() => {
    resetRayenButton();
  });

  it('keeps a completed-change summary in the history instead of expanding the toolbar', () => {
    mocks.useRayenImport.mockReturnValue({
      ...mocks.useRayenImport(),
      result: {
        applied: { admissions: 1, updates: 0, moves: 0, discharges: 0 },
        skipped: [],
      },
    });

    render(<RayenImportButton />);

    expect(screen.queryByTestId('rayen-import-result')).not.toBeInTheDocument();
    expect(screen.getByTestId('rayen-operations-bar')).not.toHaveTextContent(
      'Sincronizado: 1 ingresos'
    );
  });

  it('keeps a failed import visible with expandable detail', () => {
    const error = 'Eloísa no pudo leer la información solicitada. Revisa las pestañas de Rayen.';
    mocks.useRayenImport.mockReturnValue({
      ...mocks.useRayenImport(),
      execution: {
        context: null,
        pending: null,
        stage: { type: 'failed' },
        outcome: { structuralConflicts: 0, skippedItems: 0 },
      },
      error,
    });

    render(<RayenImportButton />);

    expect(screen.queryByTestId('rayen-sync-history-indicator')).toBeNull();
    const notice = screen.getByTestId('rayen-import-error');
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('Sincronización interrumpida');
    expect(screen.getByTestId('rayen-import-button')).toHaveTextContent('Volver a sincronizar');
    expect(screen.getByText(error)).not.toBeVisible();
    fireEvent.click(screen.getByText('Ver detalle'));
    expect(notice).toHaveAttribute('open');
    expect(screen.getByText(error)).toBeVisible();
  });

  it('labels a post-apply conflict review without reopening the nursing modal', () => {
    mocks.useRayenImport.mockReturnValue({
      ...mocks.useRayenImport(),
      diff: {
        admissions: [],
        updates: [
          {
            bedId: 'H2C1',
            rut: '10.000.134-9',
            patientName: 'Paciente prueba',
            changes: [],
            patient: {},
          },
        ],
        moves: [],
        discharges: [],
        pendingAdministrativeDischarges: [],
        conflicts: [{ bedId: 'H2C1', reason: 'Requiere revisión manual.' }],
        unchangedCount: 0,
        summary: {
          admissions: 0,
          updates: 1,
          moves: 0,
          discharges: 0,
          pendingAdministrativeDischarges: 0,
          conflicts: 1,
          unchanged: 0,
        },
      },
      isPreviewOpen: true,
      execution: {
        context: null,
        pending: null,
        stage: { type: 'needs_review', scope: 'post_commit' },
        outcome: { structuralConflicts: 1, skippedItems: 0 },
      },
      result: {
        record: {},
        applied: { admissions: 0, updates: 1, moves: 0, discharges: 0 },
        skipped: [],
      },
      staffingProposal: {
        censusDate: '2026-07-21',
        day: {
          names: ['Camila Litus'],
          candidates: [],
          ignoredBoundaryRecords: 0,
          ambiguous: false,
        },
        night: { names: [], candidates: [], ignoredBoundaryRecords: 0, ambiguous: false },
      },
    });

    render(<RayenImportButton />);

    expect(screen.getByRole('button', { name: 'Revisar conflictos' })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Revisar 1 cambio del censo');
    expect(screen.queryByText('Aplicar enfermería')).not.toBeInTheDocument();
  });

  it('groups adjacent successful checks without changes in the daily history', async () => {
    mocks.useRayenImport.mockReturnValue({ ...mocks.useRayenImport(), isAdmin: true });
    const quietEvent = (id: string, startedAt: string) => ({
      id,
      startedAt,
      completedAt: startedAt,
      by: 'Degaro Opisu',
      status: 'complete' as const,
      coverage: { total: 8, completed: 8, errors: 0, sourceErrors: 0, completedAt: startedAt },
      changes: { admissions: 0, updates: 0, moves: 0, discharges: 0, unchanged: 8 },
      source: {
        extensionVersion: '0.6.0',
        fichaMedico: 'ready' as const,
        gestionCamas: 'ready' as const,
      },
    });
    mocks.useDailyRecordRecord.mockReturnValue({
      rayenSyncHistory: [
        quietEvent('quiet-3', '2026-07-14T13:00:00.000Z'),
        quietEvent('quiet-2', '2026-07-14T12:00:00.000Z'),
        quietEvent('quiet-1', '2026-07-14T11:00:00.000Z'),
      ],
    });

    render(<RayenImportButton />);
    await clickLazyControl(screen.getByTestId('rayen-sync-history-button'));
    await screen.findByTestId('rayen-sync-history-modal');

    expect(screen.getByText('3 comprobaciones sin cambios')).toBeInTheDocument();
    expect(
      screen.getAllByText('Ext. v0.6.0 · Conexiones al iniciar: Ficha ✓ · Camas ✓')
    ).toHaveLength(1);
    expect(screen.queryByText('Sincronizado: 0 ingresos, 0 act., 0 mov., 0 egresos')).toBeNull();
  });

  it('keeps an applied event visible until clinical enrichment is complete', async () => {
    const appliedEvent = (id: string, startedAt: string) => ({
      id,
      startedAt,
      by: 'Degaro Opisu',
      status: 'applied' as const,
      changes: { admissions: 0, updates: 0, moves: 0, discharges: 0, unchanged: 8 },
      source: {
        extensionVersion: '0.6.0',
        fichaMedico: 'ready' as const,
        gestionCamas: 'ready' as const,
      },
    });
    mocks.useDailyRecordRecord.mockReturnValue({
      rayenSync: { at: '2026-07-14T13:00:00.000Z', by: 'Degaro Opisu', status: 'applied' },
      rayenSyncHistory: [
        appliedEvent('applied-2', '2026-07-14T13:00:00.000Z'),
        appliedEvent('applied-1', '2026-07-14T12:00:00.000Z'),
      ],
    });

    render(<RayenImportButton />);

    expect(screen.getByRole('status')).toHaveTextContent('Censo recibido · Sin confirmar');
    await clickLazyControl(screen.getByTestId('rayen-sync-history-button'));
    await screen.findByTestId('rayen-sync-history-modal');
    expect(screen.getAllByText('Censo aplicado')).toHaveLength(2);
    expect(screen.queryByText('2 comprobaciones sin cambios')).not.toBeInTheDocument();
  });

  it('does not expose a second last-sync information control in the toolbar', () => {
    mocks.useDailyRecordRecord.mockReturnValue({
      rayenSync: { at: '2026-07-13T18:32:00.000Z', by: 'Degaro Opisu' },
    });

    render(<RayenImportButton />);
    expect(
      screen.queryByRole('button', { name: 'Ver información de la última sincronización' })
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('rayen-sync-history-button')).toBeInTheDocument();
  });

  it('omits local sync queue fallback and details in the Eloísa popover when queue is empty', async () => {
    render(<RayenImportButton />);
    await clickLazyControl(screen.getByTestId('rayen-connection-monitor-trigger'));

    expect(screen.getByTestId('rayen-connection-monitor')).toBeInTheDocument();
    expect(screen.queryByText(/Leyendo guardados locales/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('rayen-local-sync-details')).not.toBeInTheDocument();
  });

  it('keeps the verified connection visible during sync and distinguishes preflight', () => {
    expect(rayenSourceStateLabel('ready', true, true)).toBe('Conectada');
    expect(rayenSourceStateLabel('checking', true, true)).toBe('Sincronizando');
    expect(rayenSourceStateLabel('checking', false, false)).toBe('Comprobando');
  });
});
