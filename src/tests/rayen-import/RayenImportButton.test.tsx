// @vitest-environment jsdom
import { isCensusSyncProtected, trackCensusWrite } from '@/hooks/useCensusSyncProtection';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RayenImportButton } from '@/features/rayen-import/components/RayenImportButton';
import {
  RAYEN_EXTENSION_PROTOCOL_VERSION,
  RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS,
} from '@/features/rayen-import/bridge/extensionHealthBridge';
import {
  createIdleRayenFillProgress,
  createRayenImportState,
  createReadyRayenExtensionHealth,
} from './rayenImportButtonTestFixtures';

const mocks = vi.hoisted(() => ({
  triggerImport: vi.fn(),
  useDailyRecordData: vi.fn(),
  useRayenImport: vi.fn(),
  useRayenFillProgress: vi.fn(),
  useRayenExtensionHealth: vi.fn(),
  refreshHealth: vi.fn(),
  confirm: vi.fn(),
  warmClinicalBatch: vi.fn(),
}));

vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordRecord: () => mocks.useDailyRecordData()?.record ?? null,
}));

vi.mock('@/features/rayen-import/hooks/useRayenImport', () => ({
  useRayenImport: () => mocks.useRayenImport(),
}));

vi.mock('@/features/rayen-import/hooks/useRayenFillStatus', () => ({
  useRayenFillProgress: () => mocks.useRayenFillProgress(),
}));

vi.mock('@/features/rayen-import/hooks/useRayenExtensionHealth', () => ({
  useRayenExtensionHealth: () => mocks.useRayenExtensionHealth(),
}));

vi.mock('@/features/rayen-import/bridge/rayenClinicalEnrichmentBatchClient', () => ({
  warmRayenClinicalEnrichmentBatch: mocks.warmClinicalBatch,
}));
vi.mock('@/features/rayen-import/components/RayenImportPreviewModal', () => ({
  RayenImportPreviewModal: () => null,
}));

describe('RayenImportButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useRayenImport.mockReturnValue(
      createRayenImportState({
        triggerImport: mocks.triggerImport,
        confirm: mocks.confirm,
      })
    );
    mocks.useRayenFillProgress.mockReturnValue(createIdleRayenFillProgress());
    const readyHealth = createReadyRayenExtensionHealth();
    mocks.refreshHealth.mockResolvedValue(readyHealth);
    mocks.useRayenExtensionHealth.mockReturnValue({
      ...readyHealth,
      refresh: mocks.refreshHealth,
    });
  });

  it('keeps provenance in history while the operational source stays compact', async () => {
    mocks.useDailyRecordData.mockReturnValue({
      record: {
        rayenSync: {
          at: '2026-07-13T18:32:00.000Z',
          by: 'Daniel Opazo',
        },
        rayenSyncHistory: [
          {
            id: 'run-provenance',
            startedAt: '2026-07-13T18:32:00.000Z',
            completedAt: '2026-07-13T18:33:00.000Z',
            by: 'Daniel Opazo',
            status: 'applied',
            coverage: {
              total: 10,
              completed: 10,
              errors: 0,
              sourceErrors: 0,
              completedAt: '2026-07-13T18:33:00.000Z',
            },
            changes: { admissions: 0, updates: 0, moves: 0, discharges: 0, unchanged: 10 },
            source: {
              extensionVersion: '0.6.0',
              fichaMedico: 'ready',
              gestionCamas: 'ready',
            },
          },
        ],
      },
    });
    mocks.useRayenFillProgress.mockReturnValue({
      running: false,
      done: 10,
      total: 10,
      errors: 0,
      lastCompletedAt: '2026-07-13T18:33:00.000Z',
      outcome: 'complete',
      attemptId: 'run-provenance',
      staffingOutcome: 'complete',
    });

    render(<RayenImportButton />);

    expect(screen.getByTestId('rayen-operations-bar')).toBeInTheDocument();
    expect(screen.queryByText('Fuente clínica externa')).not.toBeInTheDocument();
    expect(screen.getByText('Conectada')).toBeInTheDocument();
    expect(screen.getByText('Última 13-07-2026 · 12:32 h')).toBeInTheDocument();
    expect(screen.queryByText('Ficha ✓')).not.toBeInTheDocument();
    expect(screen.queryByText('Camas ✓')).not.toBeInTheDocument();
    expect(screen.queryByText(/v0\.6\.0/)).not.toBeInTheDocument();
    expect(screen.queryByText('Responsable')).not.toBeInTheDocument();
    expect(screen.queryByText('Daniel Opazo')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Ver información de la última sincronización' })
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('rayen-sync-history-button'));
    await screen.findByTestId('rayen-sync-history-modal');
    expect(screen.getByRole('dialog', { name: 'Historial de sincronización · hoy' })).toBeVisible();
    expect(screen.getByText('Daniel Opazo')).toBeInTheDocument();
    expect(screen.getByText('Cobertura 10/10')).toBeInTheDocument();
    expect(
      screen.getByText('Ext. v0.6.0 · Conexiones al iniciar: Ficha ✓ · Camas ✓')
    ).toBeInTheDocument();
  });

  it('separates extension connectivity from the first successful synchronization', async () => {
    mocks.useDailyRecordData.mockReturnValue({ record: {} });

    render(<RayenImportButton />);

    expect(screen.getByText('Conectada')).toBeInTheDocument();
    expect(screen.getByText('Listo para sincronizar')).toBeInTheDocument();
    expect(screen.queryByText('Responsable')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('rayen-sync-history-button'));
    await screen.findByTestId('rayen-sync-history-modal');
    expect(screen.getByText('Sin sincronizaciones registradas')).toBeInTheDocument();
  });

  it('projects the route-selected date while its replacement record is still loading', async () => {
    mocks.useDailyRecordData.mockReturnValue({
      record: {
        date: '2026-08-07',
        rayenSyncHistory: [
          {
            id: 'run-stale-date',
            startedAt: '2026-08-07T18:32:00.000Z',
            completedAt: '2026-08-07T18:33:00.000Z',
            by: 'Profesional del día anterior',
            status: 'applied',
            coverage: {
              total: 1,
              completed: 1,
              errors: 0,
              sourceErrors: 0,
              completedAt: '2026-08-07T18:33:00.000Z',
            },
            changes: { admissions: 0, updates: 0, moves: 0, discharges: 0, unchanged: 1 },
            source: {
              extensionVersion: '0.6.0',
              fichaMedico: 'ready',
              gestionCamas: 'ready',
            },
          },
        ],
      },
    });

    render(<RayenImportButton selectedDate="2026-08-08" />);
    fireEvent.click(screen.getByTestId('rayen-sync-history-button'));
    await screen.findByTestId('rayen-sync-history-modal');

    expect(
      screen.getByRole('dialog', { name: 'Historial de sincronización · 08-08-2026' })
    ).toBeVisible();
    expect(screen.getByText('Sin sincronizaciones registradas')).toBeInTheDocument();
    expect(screen.queryByText('Profesional del día anterior')).not.toBeInTheDocument();
  });

  it('counts administrative discharges and crib repairs when reviewing a sync', () => {
    mocks.useDailyRecordData.mockReturnValue({ record: {} });
    mocks.useRayenImport.mockReturnValue(
      createRayenImportState({
        isPreviewOpen: true,
        diff: {
          summary: {
            admissions: 0,
            updates: 1,
            moves: 0,
            discharges: 0,
            pendingAdministrativeDischarges: 1,
          },
          pendingAdministrativeDischarges: [{}],
          clinicalCribDischargeRepairs: [{}],
        },
      })
    );
    render(<RayenImportButton />);
    expect(screen.getByTestId('rayen-import-button')).toHaveTextContent('Revisar 3 cambios');
  });

  it('keeps a terminal execution labelled with the date it actually synchronized', () => {
    mocks.useDailyRecordData.mockReturnValue({ record: { date: '2026-08-08' } });
    mocks.useRayenImport.mockReturnValue({
      ...mocks.useRayenImport(),
      execution: {
        context: {
          runId: 'run-old-date',
          requestId: 'request-old-date',
          selectedDate: '2026-08-07',
        },
        pending: { runId: 'run-old-date', selectedDate: '2026-08-07' },
        stage: { type: 'complete' },
        outcome: { structuralConflicts: 0, skippedItems: 0 },
      },
    });

    render(<RayenImportButton selectedDate="2026-08-08" />);

    expect(screen.getByText('Actualizado · 07-08-2026')).toBeInTheDocument();
  });

  it('does not recreate legacy provenance outside the versioned history', async () => {
    mocks.useDailyRecordData.mockReturnValue({
      record: {
        rayenSync: {
          at: '2026-07-13T18:32:00.000Z',
          by: 'Daniel Opazo',
        },
      },
    });

    render(<RayenImportButton />);

    expect(screen.getByText('Conectada')).toBeInTheDocument();
    expect(screen.getByRole('status')).not.toHaveClass('sr-only');
    expect(screen.getByRole('status')).toHaveTextContent('Datos clínicos por confirmar');
    expect(
      screen.queryByRole('progressbar', { name: 'Progreso de sincronización con Eloísa' })
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Daniel Opazo')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('rayen-sync-history-button'));
    await screen.findByTestId('rayen-sync-history-modal');
    expect(screen.getByText('Sin sincronizaciones registradas')).toBeInTheDocument();
  });

  it('checks extension health before the existing reviewed synchronization action', async () => {
    mocks.useDailyRecordData.mockReturnValue({ record: {} });

    render(<RayenImportButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Sincronizar' }));

    await waitFor(() => expect(mocks.triggerImport).toHaveBeenCalledTimes(1));
    // The clinical save's server instance starts booting with the run, not at its end.
    expect(mocks.warmClinicalBatch).toHaveBeenCalledOnce();
    expect(mocks.refreshHealth).toHaveBeenCalledTimes(1);
    expect(mocks.refreshHealth).toHaveBeenCalledWith({
      timeoutMs: RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS,
      showChecking: true,
    });
    expect(mocks.triggerImport).toHaveBeenCalledWith(
      expect.objectContaining({ connection: 'ready', canSync: true }),
      expect.objectContaining({
        stagesMs: { preflight: expect.any(Number) },
        counters: { requests: 1 },
      }),
      undefined
    );
  });

  it('abandons a pending preflight when the selected day changes during a write', async () => {
    mocks.useDailyRecordData.mockReturnValue({ record: { date: '2026-01-03' } });
    let finish!: () => void;
    const write = trackCensusWrite(
      new Promise<void>(resolve => {
        finish = resolve;
      })
    );
    const view = render(<RayenImportButton selectedDate="2026-01-03" />);
    fireEvent.click(screen.getByTestId('rayen-import-button'));
    expect(mocks.refreshHealth).not.toHaveBeenCalled();
    view.rerender(<RayenImportButton selectedDate="2026-01-04" />);
    await act(async () => {
      finish();
      await write;
    });
    expect(mocks.triggerImport).not.toHaveBeenCalled();
    expect(mocks.refreshHealth).not.toHaveBeenCalled();
    expect(isCensusSyncProtected()).toBe(false);
  });

  it('starts only one preflight and one import when the button is clicked twice rapidly', async () => {
    mocks.useDailyRecordData.mockReturnValue({ record: {} });
    let resolveHealth!: (value: ReturnType<typeof mocks.useRayenExtensionHealth>) => void;
    mocks.refreshHealth.mockImplementationOnce(
      () =>
        new Promise<ReturnType<typeof mocks.useRayenExtensionHealth>>(
          resolve => (resolveHealth = resolve)
        )
    );

    render(<RayenImportButton />);
    const syncButton = screen.getByRole('button', { name: 'Sincronizar' });
    fireEvent.click(syncButton);
    fireEvent.click(syncButton);

    expect(mocks.refreshHealth).toHaveBeenCalledTimes(1);

    expect(isCensusSyncProtected()).toBe(true);
    await act(async () => {
      resolveHealth(mocks.useRayenExtensionHealth());
      await Promise.resolve();
    });
    await waitFor(() => expect(mocks.triggerImport).toHaveBeenCalledTimes(1));
    expect(mocks.warmClinicalBatch).toHaveBeenCalledOnce();
    expect(isCensusSyncProtected()).toBe(false);
  });

  it('disables synchronization honestly when Gestión de Camas is unavailable', async () => {
    const blockedHealth = {
      connection: 'blocked',
      report: {
        version: '0.48.61',
        protocolVersion: RAYEN_EXTENSION_PROTOCOL_VERSION,
        checkedAt: '2026-07-14T05:00:00.000Z',
        fichaMedico: { status: 'ready', message: 'Ficha Médico disponible.' },
        gestionCamas: {
          status: 'missing',
          reason: 'tab_missing',
          message: 'Gestión de Camas no está abierta.',
        },
      },
      message:
        'Gestión de Camas no está abierta. Se requieren Ficha Médico y Gestión de Camas para sincronizar.',
      canSync: false,
    };
    mocks.useDailyRecordData.mockReturnValue({ record: {} });
    mocks.useRayenExtensionHealth.mockReturnValue({
      ...blockedHealth,
      refresh: mocks.refreshHealth,
    });
    mocks.refreshHealth.mockResolvedValue(blockedHealth);

    render(<RayenImportButton />);

    // Botón honesto: infactible → deshabilitado con la razón en el title, sin
    // disparar intentos condenados.
    const syncButton = screen.getByTestId('rayen-import-button');
    expect(syncButton).toBeDisabled();
    expect(syncButton).toHaveAttribute(
      'title',
      expect.stringContaining('Se requieren Ficha Médico y Gestión de Camas')
    );
    fireEvent.click(syncButton);
    expect(mocks.triggerImport).not.toHaveBeenCalled();

    // El estado y las acciones viven en el monitor de conexiones.
    expect(screen.getByText('Conectar Gestión de Camas')).toBeInTheDocument();
    expect(screen.queryByText('Listo para sincronizar')).not.toBeInTheDocument();
    expect(screen.getByTestId('rayen-sync-pulse')).toHaveTextContent('Sin sincronizar');
    expect(screen.getByTestId('rayen-operations-bar')).not.toHaveAttribute('data-overlay-open');
    fireEvent.click(screen.getByTestId('rayen-connection-monitor-trigger'));
    expect(screen.getByTestId('rayen-operations-bar')).toHaveClass('relative', 'z-[70]');
    // Contrato con CensusStaffHeader: su animate-fade-in crea un stacking
    // context que aplana el z-[70] de la barra, y el header solo se eleva
    // (has-[[data-overlay-open]]) mientras este atributo esté publicado. Sin
    // él los popovers vuelven a quedar bajo la tabla; con él SIEMPRE puesto,
    // el header tapa los menús del toolbar y de la primera fila (e2e 01-09).
    expect(screen.getByTestId('rayen-operations-bar')).toHaveAttribute('data-overlay-open', 'true');
    expect(screen.getByTestId('rayen-connection-monitor')).toBeVisible();
    expect(screen.getByText('Gestión de Camas no está abierta.')).toBeVisible();
    expect(screen.getByTestId('rayen-monitor-connect-gc')).toBeVisible();
    expect(screen.queryByTestId('rayen-monitor-refresh')).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.refreshHealth).toHaveBeenCalledTimes(1));
    expect(mocks.triggerImport).not.toHaveBeenCalled();
  });

  it('keeps sync disabled and offers clean repair when Ficha Médico is unavailable', async () => {
    const blockedHealth = {
      connection: 'blocked',
      report: {
        version: '0.48.61',
        protocolVersion: RAYEN_EXTENSION_PROTOCOL_VERSION,
        checkedAt: '2026-07-14T05:00:00.000Z',
        fichaMedico: { status: 'missing', message: 'Abre Ficha Médico e inicia sesión.' },
        gestionCamas: { status: 'ready', message: 'Gestión de Camas disponible.' },
      },
      message: 'Abre Ficha Médico e inicia sesión.',
      canSync: false,
    };
    mocks.useDailyRecordData.mockReturnValue({ record: {} });
    mocks.useRayenExtensionHealth.mockReturnValue({
      ...blockedHealth,
      refresh: mocks.refreshHealth,
    });
    mocks.refreshHealth.mockResolvedValue(blockedHealth);

    render(<RayenImportButton />);
    expect(screen.getByTestId('rayen-import-button')).toBeDisabled();
    fireEvent.click(screen.getByTestId('rayen-connection-monitor-trigger'));
    // Con Ficha Médico caída, la extensión vigente ofrece la reparación dirigida.
    expect(screen.queryByTestId('rayen-monitor-connect-gc')).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.refreshHealth).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('rayen-monitor-repair')).toBeEnabled());
    expect(screen.queryByTestId('rayen-monitor-refresh')).not.toBeInTheDocument();
    expect(mocks.triggerImport).not.toHaveBeenCalled();
  });

  it('explains a partial result and retries through the existing reviewed flow', async () => {
    mocks.useDailyRecordData.mockReturnValue({
      record: {
        rayenSync: {
          at: '2026-07-14T10:00:00.000Z',
          by: 'Daniel Opazo',
          runId: 'run-1',
          status: 'partial',
          coverage: {
            total: 11,
            completed: 10,
            errors: 1,
            sourceErrors: 1,
            completedAt: '2026-07-14T10:03:00.000Z',
          },
        },
        rayenSyncHistory: [
          {
            id: 'run-1',
            startedAt: '2026-07-14T10:00:00.000Z',
            completedAt: '2026-07-14T10:03:00.000Z',
            by: 'Daniel Opazo',
            status: 'partial',
            structuralReview: {
              structureConfirmed: true,
              historicalCorrectionsPending: false,
              historicalCorrectionsRequireFreshCapture: false,
              isolatedConflicts: 0,
            },
            coverage: {
              total: 11,
              completed: 10,
              errors: 1,
              sourceErrors: 1,
              completedAt: '2026-07-14T10:03:00.000Z',
            },
            changes: { admissions: 1, updates: 2, moves: 0, discharges: 0, unchanged: 8 },
            source: { fichaMedico: 'ready', gestionCamas: 'ready' },
          },
        ],
      },
    });

    render(<RayenImportButton />);

    expect(screen.getByRole('status')).toHaveTextContent(
      'Revisar datos de la última sincronización'
    );
    expect(screen.queryByText('Todo al día')).not.toBeInTheDocument();
    const historyButton = screen.getByRole('button', {
      name: 'Abrir historial de sincronización del día, 1 eventos',
    });
    expect(historyButton).not.toHaveTextContent('Historial');
    expect(historyButton).toHaveAttribute('title', 'Historial de sincronización · 1 evento');
    fireEvent.click(historyButton);
    expect(screen.getByRole('dialog', { name: 'Historial de sincronización · hoy' })).toBeVisible();
    expect(screen.getByText('1 ingreso · 2 actualizaciones')).toBeInTheDocument();
    expect(screen.getByText('Por completar')).toBeInTheDocument();
    expect(screen.getAllByText(/1 paciente por completar/).length).toBeGreaterThan(0);
    expect(
      screen.getByText(
        /Esta ejecución anterior registró 1 paciente con información clínica incompleta y 1 lectura de fuente pendiente/i
      )
    ).toBeInTheDocument();
    expect(screen.queryByTestId('rayen-sync-recovery-notice')).not.toBeInTheDocument();
  });
});
