// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mocks,
  resetRayenButton,
  renderRayenButton as render,
} from './rayenImportButtonTestFixtures';
import { RayenImportButton } from '@/features/rayen-import/components/RayenImportButton';

const recovery = vi.hoisted(() => ({ load: vi.fn(), render: vi.fn(() => null) }));
vi.mock('@/features/rayen-import/components/RayenRecoveryModal', () => {
  recovery.load();
  return { RayenRecoveryModal: recovery.render };
});

describe('RayenImportButton history and progress', () => {
  beforeEach(() => resetRayenButton());

  it('prepara solo el código de Resolver al aparecer pendientes y espera el clic para abrirlo', async () => {
    const date = '2026-12-14';
    const view = render(<RayenImportButton selectedDate={date} />);
    await vi.dynamicImportSettled();
    expect(recovery.load).not.toHaveBeenCalled();
    const clinicalEpisodeId = 'demo';
    const issue = {
      source: 'devices',
      reason: 'source_timeout',
      bedId: 'R1',
      diagnostic: { clinicalEpisodeId },
    };
    mocks.useDailyRecordRecord.mockReturnValue({
      date,
      beds: { R1: { patientName: 'Demo', clinicalEpisodeId } },
      rayenSync: {
        runId: 'demo',
        at: date + 'T12:00:00Z',
        status: 'partial',
        coverage: { issues: [issue] },
      },
    });
    view.rerender(<RayenImportButton selectedDate={date} />);
    await vi.dynamicImportSettled();
    expect(recovery.load).toHaveBeenCalledTimes(1);
    expect(recovery.render).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('rayen-resolve'));
    await waitFor(() => expect(recovery.render).toHaveBeenCalled());
    recovery.render.mockClear();
    view.rerender(<RayenImportButton selectedDate="2026-12-15" />);
    view.rerender(<RayenImportButton selectedDate={date} />);
    expect(recovery.render).not.toHaveBeenCalled();
    expect(mocks.triggerImport).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it.each([
    { running: false, done: 0, total: 0, outcome: 'idle' },
    { running: true, done: 3, total: 19, outcome: 'idle' },
    { running: true, done: 19, total: 19, outcome: 'idle' },
    { running: false, done: 19, total: 19, outcome: 'complete' },
    { running: false, done: 19, total: 19, outcome: 'partial' },
  ])('keeps one fixed-height compact slot for progress: %j', progress => {
    mocks.useDailyRecordRecord.mockReturnValue({ date: '2026-09-05' });
    mocks.useRayenFillProgress.mockReturnValue({ ...mocks.useRayenFillProgress(), ...progress });
    if (progress.running || progress.outcome !== 'idle') {
      mocks.useRayenImport.mockReturnValue({
        ...mocks.useRayenImport(),
        execution: {
          context: { runId: 'layout-run', requestId: 'layout-request', selectedDate: '2026-09-05' },
          stage: { type: progress.running ? 'syncing_clinical' : progress.outcome },
        },
      });
    }
    render(<RayenImportButton selectedDate="2026-09-05" />);

    expect(screen.getByTestId('rayen-operations-bar')).toHaveClass('min-h-[76px]');
    const pulse = screen.getByTestId('rayen-sync-pulse');
    expect(pulse).toHaveClass('h-4');
    expect(pulse).toHaveAttribute(
      'data-phase',
      progress.running ? 'clinical' : progress.outcome === 'partial' ? 'idle' : progress.outcome
    );
    expect(screen.getByTestId('rayen-connection-monitor-trigger').parentElement).toContainElement(
      pulse
    );
    if (progress.running) {
      expect(screen.getByRole('progressbar')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Sincronizando…' })).toBeDisabled();
    }
  });

  it('keeps complete clinical coverage separate from a partial Camas source', async () => {
    mocks.useRayenImport.mockReturnValue({ ...mocks.useRayenImport(), isAdmin: true });
    mocks.useDailyRecordRecord.mockReturnValue({
      rayenSyncHistory: [
        {
          id: 'run-camas',
          startedAt: '2026-07-14T10:00:00.000Z',
          completedAt: '2026-07-14T10:03:00.000Z',
          by: 'Daniel Opazo',
          status: 'partial',
          coverage: {
            total: 11,
            completed: 11,
            errors: 0,
            sourceErrors: 0,
            completedAt: '2026-07-14T10:03:00.000Z',
          },
          source: { fichaMedico: 'ready', gestionCamas: 'missing' },
        },
      ],
    });
    render(<RayenImportButton />);
    await act(async () => {
      fireEvent.click(screen.getByTestId('rayen-sync-history-button'));
      await import('@/features/rayen-import/components/RayenSyncHistoryModal');
    });
    await screen.findByTestId('rayen-sync-history-modal');
    expect(screen.getByText('Gestión de Camas no disponible')).toBeInTheDocument();
    expect(screen.getByText('Cobertura 11/11')).toHaveClass('text-teal-700');
  });

  it('shows what was structurally omitted instead of a generic partial message', async () => {
    mocks.useRayenImport.mockReturnValue({ ...mocks.useRayenImport(), isAdmin: true });
    mocks.useDailyRecordRecord.mockReturnValue({
      rayenSyncHistory: [
        {
          id: 'run-structural',
          startedAt: '2026-08-23T22:00:00.000Z',
          completedAt: '2026-08-23T22:01:00.000Z',
          by: 'Operador',
          status: 'partial',
          changes: { admissions: 1, updates: 0, moves: 0, discharges: 0, unchanged: 10 },
          coverage: {
            total: 10,
            completed: 10,
            errors: 0,
            sourceErrors: 0,
            completedAt: '2026-08-23T22:01:00.000Z',
          },
          structuralReview: {
            structureConfirmed: true,
            historicalCorrectionsPending: false,
            historicalCorrectionsRequireFreshCapture: false,
            isolatedConflicts: 1,
            issues: [{ bedId: 'H5C2', reason: 'occupied-local-bed' }],
          },
          source: { fichaMedico: 'ready', gestionCamas: 'ready' },
        },
      ],
    });

    render(<RayenImportButton />);
    fireEvent.click(screen.getByTestId('rayen-sync-history-button'));
    await screen.findByTestId('rayen-sync-history-modal');

    expect(screen.getByText('Cobertura 10/10')).toHaveClass('text-teal-700');
    expect(screen.getByTestId('rayen-structural-review-detail')).toHaveTextContent(
      'Las fuentes no coinciden sobre quién ocupa esta cama.'
    );
    expect(screen.queryByText('Enriquecimiento clínico parcial')).not.toBeInTheDocument();
  });

  it('keeps an unverified prior-shift backfill out of the current-day warning state', async () => {
    mocks.useRayenImport.mockReturnValue({ ...mocks.useRayenImport(), isAdmin: true });
    const coverage = {
      total: 10,
      completed: 10,
      errors: 0,
      sourceErrors: 0,
      completedAt: '2026-08-23T22:01:00.000Z',
    };
    const structuralReview = {
      structureConfirmed: true,
      historicalCorrectionsPending: false,
      historicalCorrectionsRequireFreshCapture: false,
      isolatedConflicts: 0,
      deferredHistoricalAdmissionBedIds: ['H5C2'],
    };
    mocks.useDailyRecordRecord.mockReturnValue({
      rayenSync: {
        at: '2026-08-23T22:00:00.000Z',
        by: 'Operador',
        runId: 'run-deferred-history',
        status: 'complete',
        coverage,
      },
      rayenSyncHistory: [
        {
          id: 'run-deferred-history',
          startedAt: '2026-08-23T22:00:00.000Z',
          completedAt: '2026-08-23T22:01:00.000Z',
          by: 'Operador',
          status: 'complete',
          changes: { admissions: 1, updates: 0, moves: 0, discharges: 0, unchanged: 10 },
          coverage,
          structuralReview,
          source: { fichaMedico: 'ready', gestionCamas: 'ready' },
        },
      ],
    });

    render(<RayenImportButton />);

    expect(screen.getByRole('status')).toHaveTextContent('Actualizado');
    expect(screen.queryByTestId('rayen-sync-history-indicator')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('rayen-sync-history-button'));
    await screen.findByTestId('rayen-sync-history-modal');
    expect(screen.getByText('Completa')).toBeInTheDocument();
    expect(screen.getByTestId('rayen-historical-admission-note')).toHaveTextContent(
      'El ingreso del día actual quedó sincronizado'
    );
    expect(screen.queryByTestId('rayen-structural-review-detail')).not.toBeInTheDocument();
  });

  it('shows the empty history state, closes with Escape and restores focus', async () => {
    render(<RayenImportButton />);
    const historyButton = screen.getByRole('button', {
      name: 'Abrir historial de sincronización del día, 0 eventos',
    });
    historyButton.focus();
    fireEvent.click(historyButton);
    const dialog = await screen.findByRole('dialog', { name: 'Historial de sincronización · hoy' });
    expect(dialog).toHaveTextContent('Sin sincronizaciones registradas');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(dialog).not.toBeInTheDocument();
    await waitFor(() => expect(historyButton).toHaveFocus());
  });

  it('keeps the primary action width stable while the connection is checked', () => {
    mocks.useRayenExtensionHealth.mockReturnValue({
      connection: 'checking',
      report: null,
      message: 'Comprobando conexión con la extensión.',
      canSync: false,
      refresh: mocks.refreshHealth,
    });
    render(<RayenImportButton />);
    expect(screen.getByRole('button', { name: 'Comprobando…' })).toHaveClass('w-28');
    expect(screen.getByText('Comprobando', { exact: true })).toHaveClass('text-teal-700');
    expect(screen.getByTestId('rayen-operations-bar')).not.toHaveTextContent('Sincronizado:');
  });

  it('shows real clinical-fill progress without an invented global percentage', () => {
    mocks.useRayenImport.mockReturnValue({
      ...mocks.useRayenImport(),
      execution: {
        context: null,
        pending: null,
        stage: { type: 'syncing_clinical' },
        outcome: { structuralConflicts: 0, skippedItems: 0 },
      },
    });
    mocks.useRayenFillProgress.mockReturnValue({
      running: true,
      done: 4,
      total: 8,
      errors: 0,
      lastCompletedAt: null,
    });
    render(<RayenImportButton />);
    const progress = screen.getByRole('progressbar', {
      name: 'Progreso de sincronización con Eloísa',
    });
    expect(progress).toHaveAttribute('aria-valuenow', '4');
    expect(progress).toHaveAttribute('aria-valuemax', '8');
    expect(screen.getByRole('status')).toHaveTextContent('Lectura clínica');
    expect(progress).toHaveAttribute('aria-valuetext', 'Datos clínicos · 4 de 8 pacientes');
    expect(screen.getByTestId('rayen-sync-pulse')).not.toHaveTextContent('%');
  });

  it('blocks a second import while a shared clinical fill survives a remount', () => {
    mocks.useRayenFillProgress.mockReturnValue({
      running: true,
      done: 2,
      total: 5,
      errors: 0,
      lastCompletedAt: null,
      outcome: 'running',
      attemptId: 2,
      staffingOutcome: 'idle',
    });

    render(<RayenImportButton />);

    expect(screen.getByTestId('rayen-import-button')).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Lectura clínica');
    const progress = screen.getByRole('progressbar', {
      name: 'Progreso de sincronización con Eloísa',
    });
    expect(progress).toHaveAttribute('aria-valuenow', '2');
    expect(progress).toHaveAttribute('aria-valuemax', '5');
  });
  it.each(['complete', 'partial', 'cancelled'] as const)(
    'keeps canonical %s visuals while a surviving worker only blocks a duplicate capture',
    type => {
      mocks.useRayenImport.mockReturnValue({
        ...mocks.useRayenImport(),
        execution: {
          context: null,
          pending: null,
          stage: type === 'partial' ? { type, retry: 'clinical_only' } : { type },
          outcome: { structuralConflicts: 0, skippedItems: 0 },
        },
      });
      mocks.useRayenFillProgress.mockReturnValue({
        running: true,
        done: 2,
        total: 5,
        errors: 0,
        lastCompletedAt: null,
      });
      render(<RayenImportButton />);
      const button = screen.getByTestId('rayen-import-button');
      expect(button).toHaveTextContent('Sincronizar');
      expect(button).toHaveAttribute('aria-busy', 'false');
      expect(button).toBeDisabled();
      expect(screen.getByTestId('rayen-sync-pulse')).toHaveAttribute('aria-busy', 'false');
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    }
  );
});
