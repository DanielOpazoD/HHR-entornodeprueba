// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DateStrip } from '@/components/layout/DateStrip';
import { ModuleType } from '@/constants/navigationConfig';

// Fallback controls share titles with the lazy menus, but cannot handle clicks.
const clickReadyControl = async (title: string) => {
  await waitFor(() => expect(screen.getByTitle(title)).toBeEnabled());
  fireEvent.click(screen.getByTitle(title));
};

describe('DateStrip', () => {
  beforeAll(async () => {
    // Test real controls without including Vite's cold module transform in UI readiness waits.
    await Promise.all([
      import('@/components/layout/date-strip/actions/HandoffSaveDropdown'),
      import('@/components/layout/date-strip/actions/EmailDropdown'),
      import('@/components/layout/date-strip/actions/PdfButtons'),
      import('@/components/layout/date-strip/DateStripQuickActions'),
      import('@/components/layout/date-strip/DateStripYearNavigator'),
      import('@/components/layout/date-strip/DateStripMonthNavigator'),
    ]);
  });

  const defaultProps = {
    selectedYear: 2024,
    setSelectedYear: vi.fn(),
    selectedMonth: 1,
    setSelectedMonth: vi.fn(),
    selectedDay: 1,
    setSelectedDay: vi.fn(),
    currentDateString: '2024-01-01',
    daysInMonth: 31,
    existingDaysInMonth: [1, 2, 3],
    onExportPDF: vi.fn(),
    onOpenBedManager: vi.fn(),
    onExportExcel: vi.fn(),
    onConfigureEmail: vi.fn(),
    onSendEmail: vi.fn(),
    onCopyShareLink: vi.fn(),
    onBackupExcel: vi.fn(),
    isArchived: false,
    isBackingUp: false,
    currentModule: 'CENSUS' as ModuleType,
    emailStatus: 'idle' as const,
    emailErrorMessage: null,
    syncStatus: 'idle' as const,
    lastSyncTime: null,
    onToggleBookmarks: vi.fn(),
    showBookmarks: true,
    role: 'admin',
    onBackupPDF: vi.fn(),
    navigateDays: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the same real controls synchronously while bootstrap makes the bar inert', () => {
    const { container, rerender } = render(
      <DateStrip {...defaultProps} hideQuickActions isLoading onExportPDF={undefined} />
    );
    const bar = container.querySelector('[data-app-top-bar]');
    expect(bar).toHaveAttribute('inert');
    expect(bar).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTitle('Enviar censo')).toBeVisible();
    expect(screen.getByTitle('Descargar Excel')).toBeVisible();
    expect(screen.getByText('Febrero')).toBeVisible();
    expect(screen.queryByTitle('Descargar PDF (rápido)')).not.toBeInTheDocument();
    const labels = screen.getAllByRole('button', { hidden: true }).map(button => button.outerHTML);
    rerender(<DateStrip {...defaultProps} hideQuickActions onExportPDF={undefined} />);
    expect(bar).not.toHaveAttribute('inert');
    expect(bar).not.toHaveAttribute('aria-busy');
    expect(screen.getAllByRole('button').map(button => button.outerHTML)).toEqual(labels);
  });

  it('renders date selection components', async () => {
    render(<DateStrip {...defaultProps} />);
    expect(await screen.findByText('Febrero')).toBeInTheDocument();
    expect(await screen.findByText('2024')).toBeInTheDocument();
    // Check days strip
    expect(screen.getByText('1')).toBeInTheDocument();
    expect(screen.getByText('9')).toBeInTheDocument(); // 9 is the compact desktop visible end day
    expect(
      screen.getByRole('button', { name: /jueves.*1 de febrero de 2024/i })
    ).toBeInTheDocument();
    expect(screen.getAllByText('jue').length).toBeGreaterThan(0);
  });

  it('places census options after the dates without duplicate quick actions', async () => {
    render(
      <DateStrip
        {...defaultProps}
        hideQuickActions
        trailingActions={<button>Más opciones</button>}
      />
    );
    await screen.findByText('Febrero');
    const options = screen.getByRole('button', { name: 'Más opciones' });
    expect(options.closest('[data-app-top-bar]')).not.toBeNull();
    expect(
      screen.getByText('9').compareDocumentPosition(options) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.queryByTitle('Bloqueo de camas')).not.toBeInTheDocument();
  });

  it('renders clinical action buttons for admin in CENSUS module', async () => {
    render(<DateStrip {...defaultProps} />);

    await waitFor(() => expect(screen.getByTitle('Descargar PDF (rápido)')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTitle('Descargar Excel')).toBeInTheDocument());
    expect(screen.queryByText('Guardar')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTitle('Bloqueo de camas')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTitle('Enviar censo')).toBeInTheDocument());
  });

  it('keeps daily census save immediately before send census in the action order', async () => {
    render(<DateStrip {...defaultProps} />);

    await screen.findByTitle('Enviar censo');
    await screen.findByTitle('Descargar Excel');
    const buttons = screen.getAllByRole('button');
    const sendIndex = buttons.indexOf(screen.getByTitle('Enviar censo'));
    const saveIndex = buttons.indexOf(screen.getByTitle('Descargar Excel'));

    expect(sendIndex).toBeGreaterThan(-1);
    expect(saveIndex).toBe(sendIndex - 1);
  });

  it('hides specific buttons when currentModule is not CENSUS', () => {
    render(
      <DateStrip {...defaultProps} currentModule="NURSING_HANDOFF" onOpenBedManager={undefined} />
    );
    expect(screen.queryByTitle('Bloqueo de camas')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Exportar Excel')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Buscar paciente (Ctrl+K)')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Radiología / Imagenología')).not.toBeInTheDocument();
    expect(screen.queryByTitle(/Lab/)).not.toBeInTheDocument();
  });

  it('shows email status indicators', async () => {
    // Correct text for status indicators in EmailDropdown
    const { rerender } = render(<DateStrip {...defaultProps} emailStatus="loading" />);
    expect(await screen.findByText('Enviando…')).toBeInTheDocument();
    expect(await screen.findByTitle('Enviar censo')).toHaveAttribute(
      'data-email-status',
      'loading'
    );

    rerender(<DateStrip {...defaultProps} emailStatus="success" />);
    expect(await screen.findByText('Enviado')).toBeInTheDocument();
    expect(await screen.findByTitle('Enviar censo')).toHaveAttribute(
      'data-email-status',
      'success'
    );
  });

  it('blocks Excel email with an explanation, leaves configuration open, and unlocks after review', async () => {
    const reason = 'Envío bloqueado: completa la evaluación UPC del día en R1.';
    const { rerender } = render(<DateStrip {...defaultProps} emailBlockedReason={reason} />);
    await clickReadyControl('Enviar censo');
    const send = screen.getByRole('button', { name: /Enviar Archivo Excel/ });
    expect(send).toBeDisabled();
    fireEvent.click(send);
    expect(defaultProps.onSendEmail).not.toHaveBeenCalled();
    expect(screen.getByText(reason)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Configuración/ })).toBeEnabled();
    rerender(<DateStrip {...defaultProps} emailBlockedReason={null} />);
    expect(screen.queryByText(reason)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Enviar Archivo Excel/ }));
    expect(defaultProps.onSendEmail).toHaveBeenCalledTimes(1);
  });

  it('shows sync status indicators on the direct census Excel export button', async () => {
    const { rerender } = render(<DateStrip {...defaultProps} isBackingUp={true} />);
    const savingButton = await screen.findByTitle('Descargar Excel');
    expect(savingButton).toHaveAttribute('aria-label', 'Guardando…');
    expect(savingButton).toHaveAttribute('data-save-status', 'loading');

    rerender(<DateStrip {...defaultProps} isArchived={true} />);
    const archivedButton = await screen.findByTitle('Descargar Excel');
    expect(archivedButton).toHaveAttribute('aria-label', 'Sincronizado');
    expect(archivedButton).toHaveAttribute('data-save-status', 'archived');
  });

  it('exports census Excel directly on one click without opening a single-item dropdown', async () => {
    render(<DateStrip {...defaultProps} currentModule="CENSUS" />);

    await clickReadyControl('Descargar Excel');

    expect(defaultProps.onExportExcel).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Respaldo en Firebase')).not.toBeInTheDocument();
  });

  it('offers direct PDF printing for the nursing handoff', () => {
    render(<DateStrip {...defaultProps} currentModule="NURSING_HANDOFF" />);
    fireEvent.click(screen.getByTitle('Descargar PDF (rápido)'));
    expect(defaultProps.onExportPDF).toHaveBeenCalledTimes(1);
  });

  it('hides firebase backup option in nursing handoff save menu', async () => {
    render(<DateStrip {...defaultProps} currentModule="NURSING_HANDOFF" />);

    await clickReadyControl('Opciones de guardado (PDF/Nube)');

    expect(screen.getByText('Descargar PDF')).toBeInTheDocument();
    expect(screen.queryByText('Respaldo en Firebase')).not.toBeInTheDocument();
  });

  it('triggers actions when buttons are clicked', async () => {
    render(<DateStrip {...defaultProps} />);

    await clickReadyControl('Descargar PDF (rápido)');
    expect(defaultProps.onExportPDF).toHaveBeenCalled();

    await clickReadyControl('Bloqueo de camas');
    expect(defaultProps.onOpenBedManager).toHaveBeenCalled();

    // Initial showBookmarks is true, so title is "Ocultar Marcadores"
    await clickReadyControl('Ocultar Marcadores');
    expect(defaultProps.onToggleBookmarks).toHaveBeenCalled();
  });

  it('hides bookmark button for non-privileged roles', () => {
    render(<DateStrip {...defaultProps} role="viewer" />); // 'viewer' is Guest
    expect(screen.queryByTitle(/Marcadores/)).not.toBeInTheDocument();
  });

  it('disables send email button when loading', async () => {
    render(<DateStrip {...defaultProps} emailStatus="loading" />);
    const sendBtn = await screen.findByTitle('Enviar censo');
    expect(sendBtn).toBeDisabled();
  });

  it('navigates days when clicking day buttons', () => {
    render(<DateStrip {...defaultProps} />);
    // Day 5 should be visible even if selectedDay is 1 (endDay is 13)
    fireEvent.click(screen.getByText('5'));
    expect(defaultProps.setSelectedDay).toHaveBeenCalledWith(5);
  });

  it('identifies month and year arrows and preserves their navigation actions', async () => {
    render(<DateStrip {...defaultProps} />);

    await screen.findByText('Febrero');
    const previousMonth = screen.getByRole('button', { name: 'Mes anterior' });
    await waitFor(() => expect(previousMonth).toBeEnabled());
    fireEvent.click(previousMonth);
    expect(defaultProps.setSelectedMonth).toHaveBeenLastCalledWith(0);
    expect(defaultProps.setSelectedDay).toHaveBeenCalledWith(1);

    fireEvent.click(screen.getByRole('button', { name: 'Mes siguiente' }));
    expect(defaultProps.setSelectedMonth).toHaveBeenLastCalledWith(2);

    const previousYear = screen.getByRole('button', { name: 'Año anterior' });
    await waitFor(() => expect(previousYear).toBeEnabled());
    fireEvent.click(previousYear);
    const previousYearUpdate = defaultProps.setSelectedYear.mock.lastCall?.[0];
    expect(previousYearUpdate(2024)).toBe(2023);

    fireEvent.click(screen.getByRole('button', { name: 'Año siguiente' }));
    const nextYearUpdate = defaultProps.setSelectedYear.mock.lastCall?.[0];
    expect(nextYearUpdate(2024)).toBe(2025);
  });

  it('omits dead clinical quick actions and orphan leading divider in CUDYR while keeping patient search', async () => {
    render(
      <DateStrip
        {...defaultProps}
        currentModule="CUDYR"
        onToggleBookmarks={undefined}
        onSendEmail={undefined}
        onOpenBedManager={undefined}
        onOpenPatientSearch={vi.fn()}
        renderFeatureQuickActions={() => <button data-testid="lab-quick-action">Lab</button>}
      />
    );

    await screen.findByText('Febrero');
    expect(screen.getByTitle('Buscar paciente (Ctrl+K)')).toBeInTheDocument();
    expect(screen.queryByTitle('MMRAD (cargando...)')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Lab (cargando...)')).not.toBeInTheDocument();
    expect(screen.queryByTestId('lab-quick-action')).not.toBeInTheDocument();
    expect(screen.queryByTestId('date-strip-leading-divider')).not.toBeInTheDocument();
    expect(screen.getByTestId('date-strip-quick-actions-divider')).toBeInTheDocument();
  });

  it('omits orphan dividers and quick-action container in nursing handoff and for viewer role', async () => {
    const { rerender } = render(
      <DateStrip
        {...defaultProps}
        currentModule="NURSING_HANDOFF"
        onToggleBookmarks={undefined}
        onSendEmail={undefined}
        onOpenBedManager={undefined}
        onOpenPatientSearch={vi.fn()}
        role="nurse_hospital"
      />
    );

    await screen.findByText('Febrero');
    expect(screen.getByTestId('date-strip-leading-divider')).toBeInTheDocument();
    expect(screen.queryByTestId('date-strip-quick-actions-divider')).not.toBeInTheDocument();
    expect(screen.queryByTitle('MMRAD (cargando...)')).not.toBeInTheDocument();

    rerender(
      <DateStrip
        {...defaultProps}
        currentModule="NURSING_HANDOFF"
        onToggleBookmarks={undefined}
        onSendEmail={undefined}
        onOpenBedManager={undefined}
        onOpenPatientSearch={vi.fn()}
        role="viewer"
      />
    );
    expect(screen.queryByTestId('date-strip-leading-divider')).not.toBeInTheDocument();
    expect(screen.queryByTestId('date-strip-quick-actions-divider')).not.toBeInTheDocument();
  });
});
