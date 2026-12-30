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
    await import('@/components/layout/date-strip/actions/EmailDropdown');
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
    onExportExcel: vi.fn(),
    onConfigureEmail: vi.fn(),
    onSendEmail: vi.fn(),
    isArchived: false,
    isBackingUp: false,
    currentModule: 'CENSUS' as ModuleType,
    emailStatus: 'idle' as const,
    emailErrorMessage: null,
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
      <DateStrip
        {...defaultProps}
        isLoading
        onExportPDF={undefined}
        onOpenPatientSearch={vi.fn()}
      />
    );
    const bar = container.querySelector('[data-app-top-bar]');
    expect(bar).toHaveAttribute('inert');
    expect(bar).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTitle('Enviar censo')).toBeVisible();
    expect(screen.getByTitle('Descargar Excel')).toBeVisible();
    expect(screen.getByTitle('Buscar paciente (Ctrl+K)')).toBeVisible();
    expect(screen.getByText('Febrero')).toBeVisible();
    expect(screen.queryByTitle('Descargar PDF (rápido)')).not.toBeInTheDocument();
    const labels = screen.getAllByRole('button', { hidden: true }).map(button => button.outerHTML);
    rerender(<DateStrip {...defaultProps} onExportPDF={undefined} onOpenPatientSearch={vi.fn()} />);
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

  it('shows one patient search in the census bar, after the dates and before census options', async () => {
    const onOpenPatientSearch = vi.fn();
    render(
      <DateStrip
        {...defaultProps}
        onOpenPatientSearch={onOpenPatientSearch}
        trailingActions={<button>Más opciones</button>}
      />
    );
    await screen.findByText('Febrero');
    const options = screen.getByRole('button', { name: 'Más opciones' });
    const searches = screen.getAllByRole('button', { name: 'Buscar' });
    expect(searches).toHaveLength(1);
    const [search] = searches;
    expect(options.closest('[data-app-top-bar]')).not.toBeNull();
    const divider = screen.getByTestId('date-strip-quick-actions-divider');
    for (const [before, after] of [
      [screen.getByText('9'), divider],
      [divider, search],
      [search, options],
    ]) {
      expect(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(screen.queryByTitle('Bloqueo de camas')).not.toBeInTheDocument();
    fireEvent.click(search);
    expect(onOpenPatientSearch).toHaveBeenCalledTimes(1);
  });

  it('labels the search shortcut for this keyboard without adding it to the button name', () => {
    const { rerender } = render(<DateStrip {...defaultProps} onOpenPatientSearch={vi.fn()} />);
    const search = screen.getByRole('button', { name: 'Buscar' });
    const hint = screen.getByTestId('patient-search-shortcut-hint');
    expect(search).toHaveAttribute('title', 'Buscar paciente (Ctrl+K)');
    expect(search).toHaveAttribute('aria-keyshortcuts', 'Control+K Meta+K');
    expect(hint).toHaveTextContent('Ctrl K');
    expect(hint).toHaveAttribute('aria-hidden', 'true');
    // Narrow bars keep their width for the days: the hint only shows from xl up.
    expect(hint).toHaveClass('hidden', 'xl:inline-flex');

    const platform = vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel');
    try {
      rerender(<DateStrip {...defaultProps} onOpenPatientSearch={vi.fn()} />);
      expect(screen.getByRole('button', { name: 'Buscar' })).toHaveAttribute(
        'title',
        'Buscar paciente (⌘K)'
      );
      expect(screen.getByTestId('patient-search-shortcut-hint')).toHaveTextContent('⌘K');
    } finally {
      platform.mockRestore();
    }
  });

  it('renders clinical action buttons for admin in CENSUS module', async () => {
    render(<DateStrip {...defaultProps} />);

    await waitFor(() => expect(screen.getByTitle('Descargar PDF (rápido)')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTitle('Descargar Excel')).toBeInTheDocument());
    expect(screen.queryByText('Guardar')).not.toBeInTheDocument();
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
    render(<DateStrip {...defaultProps} currentModule="NURSING_HANDOFF" />);
    expect(screen.queryByTitle('Bloqueo de camas')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Exportar Excel')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Buscar paciente (Ctrl+K)')).not.toBeInTheDocument();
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
    const send = screen.getByRole('button', { name: 'Enviar Archivo Excel' });
    expect(send).toBeDisabled();
    fireEvent.click(send);
    expect(defaultProps.onSendEmail).not.toHaveBeenCalled();
    expect(screen.getByText(reason)).toBeInTheDocument();
    const settings = screen.getByRole('button', {
      name: 'Configuración de destinatarios y mensaje',
    });
    expect(settings).toBeEnabled();
    expect(settings.textContent).toBe('');
    fireEvent.click(settings);
    expect(defaultProps.onConfigureEmail).toHaveBeenCalledTimes(1);
    expect(defaultProps.onSendEmail).not.toHaveBeenCalled();
    expect(screen.queryByRole('group', { name: 'Opciones de envío' })).not.toBeInTheDocument();
    await clickReadyControl('Enviar censo');
    rerender(<DateStrip {...defaultProps} emailBlockedReason={null} />);
    expect(screen.queryByText(reason)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Enviar Archivo Excel/ }));
    expect(defaultProps.onSendEmail).toHaveBeenCalledTimes(1);
  });

  it('renders clickable blocking target chips and focuses the target bed or transfer row', async () => {
    const bedRow = document.createElement('tr');
    bedRow.setAttribute('data-bed-id', 'H1C1');
    const scrollIntoView = vi.fn();
    bedRow.scrollIntoView = scrollIntoView;
    const table = document.createElement('table');
    table.appendChild(bedRow);
    document.body.appendChild(table);
    try {
      render(
        <DateStrip
          {...defaultProps}
          emailBlockedReason="Envío bloqueado: asigna especialidad médica en H1C1."
          emailBlockingIssues={[
            {
              kind: 'specialty',
              message: 'Envío bloqueado: asigna especialidad médica en H1C1.',
              items: ['H1C1'],
              targets: [{ kind: 'bed', id: 'H1C1', label: 'H1C1' }],
            },
          ]}
        />
      );
      await clickReadyControl('Enviar censo');
      expect(screen.getByTestId('email-blocking-checklist')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'H1C1' }));
      expect(scrollIntoView).toHaveBeenCalledOnce();
      expect(document.activeElement).toBe(bedRow);
    } finally {
      table.remove();
    }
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

  it('prints and backs up the nursing handoff in one click without a menu', async () => {
    render(<DateStrip {...defaultProps} currentModule="NURSING_HANDOFF" />);
    const pdf = screen.getByRole('button', { name: 'Imprimir y respaldar PDF' });
    expect(pdf).toHaveTextContent('PDF');
    expect(pdf).not.toHaveAttribute('aria-expanded');
    expect(screen.queryByTitle('Descargar PDF (rápido)')).not.toBeInTheDocument();
    fireEvent.click(pdf);
    expect(screen.queryByRole('group', { name: 'PDF y respaldo' })).toBeNull();
    expect(screen.queryByText('Imprimir con opciones…')).toBeNull();
    expect(defaultProps.onExportPDF).not.toHaveBeenCalled();
    await waitFor(() => expect(defaultProps.onBackupPDF).toHaveBeenCalledWith('print-and-backup'));
    expect(defaultProps.onBackupPDF).toHaveBeenCalledTimes(1);
  });

  it('triggers actions when buttons are clicked', async () => {
    render(<DateStrip {...defaultProps} />);

    await clickReadyControl('Descargar PDF (rápido)');
    expect(defaultProps.onExportPDF).toHaveBeenCalled();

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

  it('identifies month and year arrows and preserves their navigation actions on first render', () => {
    render(<DateStrip {...defaultProps} />);

    expect(screen.getByText('Febrero')).toBeInTheDocument();
    const previousMonth = screen.getByRole('button', { name: 'Mes anterior' });
    expect(previousMonth).toBeEnabled();
    fireEvent.click(previousMonth);
    expect(defaultProps.setSelectedMonth).toHaveBeenLastCalledWith(0);
    expect(defaultProps.setSelectedDay).toHaveBeenCalledWith(1);

    fireEvent.click(screen.getByRole('button', { name: 'Mes siguiente' }));
    expect(defaultProps.setSelectedMonth).toHaveBeenLastCalledWith(2);

    const previousYear = screen.getByRole('button', { name: 'Año anterior' });
    expect(previousYear).toBeEnabled();
    fireEvent.click(previousYear);
    const previousYearUpdate = defaultProps.setSelectedYear.mock.lastCall?.[0];
    expect(previousYearUpdate(2024)).toBe(2023);

    fireEvent.click(screen.getByRole('button', { name: 'Año siguiente' }));
    const nextYearUpdate = defaultProps.setSelectedYear.mock.lastCall?.[0];
    expect(nextYearUpdate(2024)).toBe(2025);
  });

  it('omits orphan leading divider in CUDYR while keeping patient search', async () => {
    render(
      <DateStrip
        {...defaultProps}
        currentModule="CUDYR"
        onToggleBookmarks={undefined}
        onSendEmail={undefined}
        onOpenPatientSearch={vi.fn()}
      />
    );

    await screen.findByText('Febrero');
    expect(screen.getByTitle('Buscar paciente (Ctrl+K)')).toBeInTheDocument();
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
        onOpenPatientSearch={vi.fn()}
        role="nurse_hospital"
      />
    );

    await screen.findByText('Febrero');
    expect(screen.getByTestId('date-strip-leading-divider')).toBeInTheDocument();
    expect(screen.queryByTestId('date-strip-quick-actions-divider')).not.toBeInTheDocument();

    rerender(
      <DateStrip
        {...defaultProps}
        currentModule="NURSING_HANDOFF"
        onToggleBookmarks={undefined}
        onSendEmail={undefined}
        onOpenPatientSearch={vi.fn()}
        role="viewer"
      />
    );
    expect(screen.queryByTestId('date-strip-leading-divider')).not.toBeInTheDocument();
    expect(screen.queryByTestId('date-strip-quick-actions-divider')).not.toBeInTheDocument();
  });

  it('navigates days with Alt+ArrowLeft/Right while respecting future bounds, inputs, and dialogs', () => {
    const navigateDays = vi.fn();
    const { rerender } = render(
      <DateStrip
        {...defaultProps}
        currentDateString="2024-02-10"
        clinicalToday="2024-02-10"
        navigateDays={navigateDays}
      />
    );

    fireEvent.keyDown(document.body, { key: 'ArrowLeft', altKey: true });
    expect(navigateDays).toHaveBeenLastCalledWith(-1);

    fireEvent.keyDown(document.body, { key: 'ArrowRight', altKey: true });
    expect(navigateDays).toHaveBeenLastCalledWith(1);

    // Tomorrow (clinicalToday + 1) cannot advance further into the future.
    rerender(
      <DateStrip
        {...defaultProps}
        currentDateString="2024-02-11"
        clinicalToday="2024-02-10"
        navigateDays={navigateDays}
      />
    );
    navigateDays.mockClear();
    fireEvent.keyDown(document.body, { key: 'ArrowRight', altKey: true });
    expect(navigateDays).not.toHaveBeenCalled();

    // Shortcuts do not fire from editable controls or while a dialog is open.
    const input = document.createElement('input');
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: 'ArrowLeft', altKey: true });
    expect(navigateDays).not.toHaveBeenCalled();
    input.remove();

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);
    fireEvent.keyDown(document.body, { key: 'ArrowLeft', altKey: true });
    expect(navigateDays).not.toHaveBeenCalled();
    dialog.remove();
  });

  it('uses a neutral slate tone instead of amber when viewing a previous clinical day', () => {
    render(
      <DateStrip
        {...defaultProps}
        selectedYear={2024}
        selectedMonth={1}
        selectedDay={9}
        currentDateString="2024-02-09"
        clinicalToday="2024-02-10"
      />
    );

    const previousDay = screen.getByRole('button', { name: /9 de febrero de 2024/i });
    expect(previousDay).toHaveAttribute('aria-pressed', 'true');
    expect(previousDay).toHaveClass('bg-slate-200', 'text-slate-800', 'border-slate-400');
    expect(previousDay).not.toHaveClass('bg-amber-50');
    expect(previousDay).not.toHaveClass('border-amber-400');
  });
});
