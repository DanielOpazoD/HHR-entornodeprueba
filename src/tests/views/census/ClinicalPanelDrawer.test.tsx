// @vitest-environment jsdom
import {
  act,
  fireEvent,
  render as renderBare,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  clinicalAction: vi.fn(),
  downloadHospitalizationDocument: vi.fn(),
  navigate: vi.fn(),
  openDocument: vi.fn(),
  printHtml: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock('@/features/census/services/printIframeDocument', () => ({
  printHtmlDocument: (...args: unknown[]) => mocks.printHtml(...args),
}));

vi.mock('@/features/rayen-import/clinical-panel', async importOriginal => {
  const actual = await importOriginal<typeof import('@/features/rayen-import/clinical-panel')>();
  return {
    ...actual,
    requestClinicalPanel: (...args: unknown[]) => mocks.request(...args),
    requestClinicalAction: (...args: unknown[]) => mocks.clinicalAction(...args),
    requestRayenHospitalizationDocument: (...args: unknown[]) =>
      mocks.downloadHospitalizationDocument(...args),
    requestRayenEncounterNavigation: (...args: unknown[]) => mocks.navigate(...args),
    requestPatientDocumentOpen: (...args: unknown[]) => mocks.openDocument(...args),
  };
});

import { panelResult } from './clinicalPanelDrawer.fixture';

import { ClinicalPanelDrawer } from '@/features/census/components/patient-row/ClinicalPanelDrawer';
import { CLINICAL_PANEL_WIDE_STORAGE_KEY } from '@/features/census/components/patient-row/clinicalPanelWidthPreference';
import { CensusTestHarness, createCensusTestUIValue } from '@/tests/support/censusTestHarness';

const ui = createCensusTestUIValue({ success: mocks.success, error: mocks.error });
const wrapper = ({ children }: { children: ReactNode }) => (
  <CensusTestHarness ui={ui}>{children}</CensusTestHarness>
);
const render = (node: ReactElement) => renderBare(node, { wrapper });

const renderDrawer = (bedId: string) =>
  render(
    <ClinicalPanelDrawer
      bedId={bedId}
      patientName="Paciente de prueba"
      clinicalEpisodeId="141121"
      onOpenHospitalizationReports={vi.fn()}
      onClose={vi.fn()}
    />
  );

describe('ClinicalPanelDrawer', () => {
  beforeEach(() => {
    window.localStorage.removeItem(CLINICAL_PANEL_WIDE_STORAGE_KEY);
    mocks.request.mockReset();
    mocks.request.mockResolvedValue(panelResult);
    mocks.clinicalAction.mockReset();
    mocks.clinicalAction.mockResolvedValue({ ok: true, entries: [] });
    mocks.downloadHospitalizationDocument.mockReset();
    mocks.downloadHospitalizationDocument.mockResolvedValue({ ok: true, opened: true });
    mocks.navigate.mockReset();
    mocks.navigate.mockResolvedValue({ ok: true, reused: true });
    mocks.openDocument.mockReset();
    mocks.openDocument.mockResolvedValue({ ok: true, opened: true });
    mocks.printHtml.mockReset();
    mocks.printHtml.mockResolvedValue(undefined);
    mocks.success.mockReset();
    mocks.error.mockReset();
  });

  it('loads antecedents only when requested, keeps them across tabs and cancels on close', async () => {
    const view = renderDrawer('R1');
    await screen.findByText('Evolución médica estable.');
    expect(mocks.clinicalAction).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Antecedentes' }));
      await vi.dynamicImportSettled();
    });
    await screen.findByText('Antecedentes de Eloísa');
    await waitFor(() => expect(mocks.clinicalAction).toHaveBeenCalledTimes(1));
    expect(mocks.clinicalAction).toHaveBeenCalledWith(
      '141121',
      'list',
      undefined,
      expect.any(AbortSignal)
    );
    const signal = mocks.clinicalAction.mock.calls[0][3] as AbortSignal;
    fireEvent.click(screen.getByRole('button', { name: /Evoluciones/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Antecedentes' }));
    expect(mocks.clinicalAction).toHaveBeenCalledTimes(1);
    expect(signal.aborted).toBe(false);
    view.unmount();
    expect(signal.aborted).toBe(true);
  });

  it('renders outside the census row without cancelling native text selection', async () => {
    const { container } = render(
      <table>
        <tbody>
          <tr>
            <td>
              <ClinicalPanelDrawer
                bedId="R1"
                patientName="Paciente de prueba"
                clinicalEpisodeId="141121"
                onOpenHospitalizationReports={vi.fn()}
                onClose={vi.fn()}
              />
            </td>
          </tr>
        </tbody>
      </table>
    );
    const text = await screen.findByText('Evolución médica estable.');
    const drawer = screen.getByRole('dialog');
    expect(container.contains(drawer)).toBe(false);
    expect(screen.getByTestId('clinical-panel-content')).toHaveClass('select-text', 'cursor-text');
    expect(fireEvent.mouseDown(text, { button: 0 })).toBe(true);
  });

  it('keeps refresh disabled while loading in the redesigned patient toolbar', async () => {
    let complete!: (value: typeof panelResult) => void;
    mocks.request.mockImplementation(
      () =>
        new Promise(resolve => {
          complete = resolve;
        })
    );
    renderDrawer('R1');
    const refresh = screen.getByRole('button', { name: 'Actualizar panel clínico' });
    expect(refresh).toBeDisabled();
    fireEvent.click(refresh);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    complete(panelResult);
    await waitFor(() => expect(refresh).toBeEnabled());
    fireEvent.click(refresh);
    expect(refresh).toBeDisabled();
    fireEvent.click(refresh);
    expect(mocks.request).toHaveBeenCalledTimes(2);
    complete(panelResult);
    await waitFor(() => expect(refresh).toBeEnabled());
  });

  it('keeps existing notes visible during a failed manual refresh and offers inline retry', async () => {
    mocks.request
      .mockResolvedValueOnce(panelResult)
      .mockResolvedValueOnce({ ...panelResult, error: 'Microcorte al actualizar.' })
      .mockResolvedValueOnce(panelResult);
    renderDrawer('R1');
    await screen.findByText('Evolución médica estable.');

    fireEvent.click(screen.getByRole('button', { name: 'Actualizar panel clínico' }));
    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent(/Microcorte al actualizar\..*últimos datos cargados/i);
    expect(screen.getByText('Evolución médica estable.')).toBeInTheDocument();

    fireEvent.click(within(banner).getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
    expect(screen.getByText('Evolución médica estable.')).toBeInTheDocument();
  });

  it('widens reading without refetching or changing the selected clinical section', async () => {
    renderDrawer('R1');
    await screen.findByText('Evolución médica estable.');
    const indications = screen.getByRole('button', { name: /Indicaciones/i });
    fireEvent.click(indications);
    expect(indications).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Ampliar panel de lectura' }));
    expect(screen.getByRole('dialog')).toHaveClass('w-[624px]');
    expect(indications).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Reducir panel de lectura' }));
    expect(screen.getByRole('dialog')).toHaveClass('w-[440px]');
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it('persists wide reading preference across drawer reopens', async () => {
    const firstRender = renderDrawer('R1');
    await screen.findByText('Evolución médica estable.');
    expect(screen.getByRole('dialog')).toHaveClass('w-[440px]');

    fireEvent.click(screen.getByRole('button', { name: 'Ampliar panel de lectura' }));
    expect(screen.getByRole('dialog')).toHaveClass('w-[624px]');
    expect(window.localStorage.getItem(CLINICAL_PANEL_WIDE_STORAGE_KEY)).toBe('true');

    firstRender.unmount();

    renderDrawer('R2');
    await screen.findByText('Evolución médica estable.');
    expect(screen.getByRole('dialog')).toHaveClass('w-[624px]');
    expect(screen.getByRole('button', { name: 'Reducir panel de lectura' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('navigates between patients with Alt + ArrowLeft / ArrowRight unless typing or in nested dialogs', async () => {
    const onPrevious = vi.fn();
    const onNext = vi.fn();
    render(
      <>
        <input aria-label="Filtro externo" />
        <ClinicalPanelDrawer
          bedId="H1C2"
          patientName="Paciente de prueba"
          clinicalEpisodeId="141121"
          onNavigatePrevious={onPrevious}
          onNavigateNext={onNext}
          onOpenHospitalizationReports={vi.fn()}
          onClose={vi.fn()}
        />
      </>
    );

    await screen.findByText('Evolución médica estable.');
    fireEvent.keyDown(document, { key: 'ArrowLeft', altKey: true });
    fireEvent.keyDown(document, { key: 'ArrowRight', altKey: true });
    expect(onPrevious).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);

    // Ignored when typing inside an editable input
    const input = screen.getByLabelText('Filtro externo');
    input.focus();
    fireEvent.keyDown(input, { key: 'ArrowRight', altKey: true });
    expect(onNext).toHaveBeenCalledTimes(1);

    // Ignored while nested document manager dialog is open
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Abrir Gestor documental de Paciente de prueba; 3 archivos',
      })
    );
    await screen.findByRole('dialog', { name: 'Documentos de Paciente de prueba' });
    fireEvent.keyDown(document, { key: 'ArrowLeft', altKey: true });
    expect(onPrevious).toHaveBeenCalledTimes(1);
  });

  it('separates handoffs without a redundant Notas tab, omits Cuidados, and labels inactive medications', async () => {
    renderDrawer('H1C2');

    await waitFor(() => expect(screen.getByText('Evolución médica estable.')).toBeInTheDocument());
    expect(mocks.request).toHaveBeenCalledWith('141121', undefined, expect.any(AbortSignal), {
      section: 'clinical',
    });
    expect(screen.queryByRole('button', { name: /^Notas/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Cuidados/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Entrega médica: controlar laboratorio.')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Entregas (2)' }));
    expect(screen.getByText('Entrega médica: controlar laboratorio.')).toBeInTheDocument();
    expect(screen.getByText('Entrega enfermería: sin novedades.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Enfermería (0)' }));
    expect(
      screen.getByText('Sin evoluciones de enfermería en los últimos 14 días.')
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Indicaciones/i }));
    expect(screen.queryByText('Nueva')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /2 inactivas/i }));
    expect(screen.getByText('Suspendida')).toBeInTheDocument();
    expect(screen.getByText('Finalizada')).toBeInTheDocument();
  });

  it('uses one clinical section row and a single evolution filter row', async () => {
    renderDrawer('H1C2');
    await screen.findByText('Evolución médica estable.');
    const sections = screen.getByRole('navigation', { name: 'Secciones clínicas' });
    expect(within(sections).getByRole('button', { name: 'Antecedentes' })).toBeInTheDocument();
    expect(within(sections).getByRole('button', { name: /Evoluciones/ })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Filtrar evoluciones' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Entrega de turno (1)' })).not.toBeInTheDocument();
  });

  it('fails closed instead of rendering partial clinical data alongside an error', async () => {
    mocks.request.mockResolvedValue({
      ...panelResult,
      error: 'No se pudieron obtener los medicamentos activos.',
    });

    renderDrawer('H1C2');

    expect(
      await screen.findByText('No se pudieron obtener los medicamentos activos.')
    ).toBeInTheDocument();
    expect(screen.queryByText('Evolución médica estable.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
  });

  it('exposes enabled lateral patient navigation in the drawer header', async () => {
    const onPrevious = vi.fn();
    const onNext = vi.fn();
    render(
      <ClinicalPanelDrawer
        bedId="H1C2"
        patientName="Paciente de prueba"
        clinicalEpisodeId="141121"
        onNavigatePrevious={onPrevious}
        onNavigateNext={onNext}
        onOpenHospitalizationReports={vi.fn()}
        onClose={vi.fn()}
      />
    );

    await screen.findByText('Evolución médica estable.');
    fireEvent.click(screen.getByRole('button', { name: 'Ir al paciente anterior' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ir al paciente siguiente' }));

    expect(onPrevious).toHaveBeenCalledOnce();
    expect(onNext).toHaveBeenCalledOnce();
  });

  it('opens hospitalization reports from the drawer header', async () => {
    const onOpenHospitalizationReports = vi.fn();
    render(
      <ClinicalPanelDrawer
        bedId="H1C2"
        patientName="Paciente de prueba"
        clinicalEpisodeId="141121"
        onOpenHospitalizationReports={onOpenHospitalizationReports}
        onClose={vi.fn()}
      />
    );

    await screen.findByText('Evolución médica estable.');
    const reportsButton = screen.getByRole('button', {
      name: 'Abrir informes de hospitalización de Paciente de prueba',
    });
    expect(reportsButton).toHaveTextContent('Informes');
    fireEvent.click(reportsButton);

    expect(onOpenHospitalizationReports).toHaveBeenCalledOnce();
  });

  it('opens the complete active hospitalization history from the profession row', async () => {
    render(
      <ClinicalPanelDrawer
        bedId="H1C2"
        patientName="Paciente de prueba"
        patientRun="17.752.753-1"
        clinicalEpisodeId="141121"
        admissionDate="2026-07-13"
        censusDate="2026-07-18"
        onOpenHospitalizationReports={vi.fn()}
        onClose={vi.fn()}
      />
    );

    await screen.findByText('Evolución médica estable.');
    const printButton = screen.getByRole('button', {
      name: 'Imprimir en PDF el historial completo de la hospitalización de Paciente de prueba',
    });
    expect(printButton).toHaveClass('ml-auto');
    fireEvent.click(printButton);

    await waitFor(() =>
      expect(mocks.downloadHospitalizationDocument).toHaveBeenCalledWith({
        patientRun: '17.752.753-1',
        admissionDate: '2026-07-13',
        censusDate: '2026-07-18',
        clinicalEpisodeId: '141121',
        documentType: 'history',
      })
    );
    expect(mocks.success).toHaveBeenCalledWith(
      'Historial completo abierto',
      'Eloísa abrió el reporte oficial de Historial de Paciente de prueba para imprimirlo o guardarlo en PDF.'
    );
  });

  it('does not report success when the history tab could not be opened', async () => {
    mocks.downloadHospitalizationDocument.mockResolvedValue({ ok: true, opened: false });
    render(
      <ClinicalPanelDrawer
        bedId="H1C2"
        patientName="Paciente de prueba"
        patientRun="17.752.753-1"
        clinicalEpisodeId="141121"
        admissionDate="2026-07-13"
        censusDate="2026-07-18"
        onOpenHospitalizationReports={vi.fn()}
        onClose={vi.fn()}
      />
    );

    await screen.findByText('Evolución médica estable.');
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Imprimir en PDF el historial completo de la hospitalización de Paciente de prueba',
      })
    );

    await waitFor(() =>
      expect(mocks.error).toHaveBeenCalledWith(
        'No se pudo abrir el historial',
        'Eloísa respondió, pero el navegador no abrió el reporte de Historial.'
      )
    );
    expect(mocks.success).not.toHaveBeenCalled();
  });

  it('shows the active attachment count and opens the local patient document manager', async () => {
    render(
      <ClinicalPanelDrawer
        bedId="H1C2"
        patientName="Paciente de prueba"
        clinicalEpisodeId="141121"
        encounterRouteHint="nurse"
        onOpenHospitalizationReports={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const documentsButton = await screen.findByRole('button', {
      name: 'Abrir Gestor documental de Paciente de prueba; 3 archivos',
    });
    expect(documentsButton).toHaveTextContent('3');
    fireEvent.click(documentsButton);
    expect(
      await screen.findByRole('dialog', { name: 'Documentos de Paciente de prueba' })
    ).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Clasificación' })).toBeInTheDocument();
    const fileButton = screen.getByRole('button', { name: 'informe-prueba.pdf' });
    fireEvent.click(fileButton);
    await waitFor(() => expect(mocks.openDocument).toHaveBeenCalledWith('141121', 'id:doc-1'));
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('keeps an empty document manager available but visually faded without a badge', async () => {
    mocks.request.mockResolvedValue({ ...panelResult, documents: [] });
    renderDrawer('H1C2');

    const documentsButton = await screen.findByRole('button', {
      name: 'Abrir Gestor documental de Paciente de prueba; sin archivos',
    });
    expect(documentsButton).not.toHaveClass('opacity-30');
    expect(documentsButton.querySelector('[aria-hidden="true"]')).toHaveClass('opacity-40');
    expect(documentsButton).not.toHaveTextContent(/\d/);
    expect(documentsButton).toBeEnabled();
    fireEvent.click(documentsButton);
    expect(
      await screen.findByText('No hay documentos visibles para este paciente.')
    ).toBeInTheDocument();
  });

  it('does not present an unavailable document query as an empty repository', async () => {
    mocks.request.mockResolvedValue({
      ...panelResult,
      documents: undefined,
      documentError: 'No se pudieron leer los documentos.',
    });
    renderDrawer('H1C2');
    const documentsButton = await screen.findByRole('button', {
      name: 'Abrir Gestor documental de Paciente de prueba; cantidad no disponible',
    });
    expect(documentsButton).not.toHaveClass('opacity-30');
    fireEvent.click(documentsButton);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No se pudieron leer los documentos.'
    );
  });

  it('closes only the document dialog when Escape is pressed inside it', async () => {
    const closeDrawer = vi.fn();
    render(
      <ClinicalPanelDrawer
        bedId="H1C2"
        patientName="Paciente de prueba"
        clinicalEpisodeId="141121"
        onOpenHospitalizationReports={vi.fn()}
        onClose={closeDrawer}
      />
    );
    const documentsButton = await screen.findByRole('button', {
      name: 'Abrir Gestor documental de Paciente de prueba; 3 archivos',
    });
    fireEvent.click(documentsButton);
    const dialog = await screen.findByRole('dialog', { name: 'Documentos de Paciente de prueba' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement ?? dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Documentos de Paciente de prueba' })).toBeNull();
    expect(closeDrawer).not.toHaveBeenCalled();
  });

  it('closes the drawer on Escape even when focus moved to document.body after clicking text', async () => {
    const closeDrawer = vi.fn();
    render(
      <ClinicalPanelDrawer
        bedId="H1C2"
        patientName="Paciente de prueba"
        clinicalEpisodeId="141121"
        onOpenHospitalizationReports={vi.fn()}
        onClose={closeDrawer}
      />
    );
    expect(screen.getByText('Paciente de prueba')).toBeInTheDocument();
    (document.activeElement as HTMLElement | null)?.blur?.();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(closeDrawer).toHaveBeenCalledOnce();
  });

  it('opens the exact episode from the Rayen mark beside the patient name', async () => {
    render(
      <ClinicalPanelDrawer
        bedId="H1C2"
        patientName="Paciente de prueba"
        clinicalEpisodeId="141121"
        encounterRouteHint="nurse"
        onOpenHospitalizationReports={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const button = screen.getByRole('button', { name: 'Abrir a Paciente de prueba en Eloísa' });
    expect(button.querySelector('img')).toHaveAttribute('src', '/images/logos/rayen-mark.png');
    fireEvent.click(button);

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('141121', 8000, 'nurse'));
    expect(mocks.success).toHaveBeenCalledWith(
      'Eloísa abierta',
      'Se activó la pestaña de Ficha Médico en el episodio seleccionado.'
    );
  });

  it('traps Tab and Shift+Tab keyboard focus inside the drawer', async () => {
    const outsideButton = document.createElement('button');
    outsideButton.textContent = 'Botón externo';
    document.body.appendChild(outsideButton);
    outsideButton.focus();

    const view = renderDrawer('H1C2');
    await screen.findByText('Evolución médica estable.');

    const drawer = screen.getByRole('dialog');
    expect(drawer.contains(document.activeElement)).toBe(true);

    const first = within(drawer).getByRole('button', { name: 'Ampliar panel de lectura' });
    const last = within(drawer).getByRole('region', { name: 'Contenido de la ficha' });
    expect(last).toHaveAttribute('tabindex', '0');

    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(first).toHaveFocus();

    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();

    view.unmount();
    expect(outsideButton).toHaveFocus();
    outsideButton.remove();
  });

  it('shows the hospital-clock read timestamp next to the reload button after loading', async () => {
    renderDrawer('H1C2');
    await screen.findByText('Evolución médica estable.');

    const stamp = screen.getByTestId('clinical-panel-loaded-at');
    expect(stamp.textContent).toMatch(/^\d{2}:\d{2}$/);
    expect(screen.getByRole('button', { name: 'Actualizar panel clínico' })).toHaveAttribute(
      'title',
      `Última lectura ${stamp.textContent} · Actualizar desde Ficha Médico`
    );
  });

  it('resets scroll on patient or tab change and filters evolutions via discreet search', async () => {
    const closeDrawer = vi.fn();
    const { rerender } = render(
      <ClinicalPanelDrawer
        bedId="H1C2"
        patientName="Paciente de prueba"
        clinicalEpisodeId="141121"
        onOpenHospitalizationReports={vi.fn()}
        onClose={closeDrawer}
      />
    );
    await screen.findByText('Evolución médica estable.');

    const content = screen.getByTestId('clinical-panel-content');
    content.scrollTop = 240;
    fireEvent.click(screen.getByRole('button', { name: /Indicaciones/i }));
    expect(content.scrollTop).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: /Evoluciones/i }));
    content.scrollTop = 180;
    rerender(
      <ClinicalPanelDrawer
        bedId="H1C3"
        patientName="Otro paciente"
        clinicalEpisodeId="141122"
        onOpenHospitalizationReports={vi.fn()}
        onClose={closeDrawer}
      />
    );
    expect(content.scrollTop).toBe(0);
    await screen.findByText('Evolución médica estable.');

    fireEvent.click(screen.getByRole('button', { name: 'Buscar en evoluciones' }));
    const searchInput = screen.getByRole('searchbox', { name: 'Texto a buscar en evoluciones' });
    fireEvent.change(searchInput, { target: { value: 'medica' } });
    expect(screen.getByTestId('clinical-panel-search-count')).toHaveTextContent('1 de 1');
    expect(screen.getByText('Evolución médica estable.')).toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: 'inexistente' } });
    expect(screen.getByText('Sin coincidencias para «inexistente».')).toBeInTheDocument();

    // Escape closes the search bar first without closing the drawer
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(closeDrawer).not.toHaveBeenCalled();
    expect(screen.getByText('Evolución médica estable.')).toBeInTheDocument();
  });

  it('prints individual medical evolutions and omits the button on non-medical or shift-change notes', async () => {
    render(
      <ClinicalPanelDrawer
        bedId="H1C2"
        patientName="Paciente de prueba"
        patientRun="123456785"
        patientAge="52"
        patientDiagnosis="Diagnóstico de prueba"
        admissionDate="2026-09-01"
        clinicalEpisodeId="141121"
        onOpenHospitalizationReports={vi.fn()}
        onClose={vi.fn()}
      />
    );
    await screen.findByText('Evolución médica estable.');

    const printButton = screen.getByRole('button', {
      name: /Imprimir evolución médica de Médico/,
    });
    expect(printButton).toHaveClass('bg-transparent');
    fireEvent.click(printButton);

    await waitFor(() => expect(mocks.printHtml).toHaveBeenCalledTimes(1));
    const [html, signal] = mocks.printHtml.mock.calls[0] as [string, AbortSignal];
    expect(html).toContain('Evolución médica');
    expect(html).toContain('Paciente de prueba');
    expect(html).toContain('12.345.678-5');
    expect(html).toContain('Diagnóstico de prueba');
    expect(html).toContain('Evolución médica estable.');
    expect(signal).toBeInstanceOf(AbortSignal);

    fireEvent.click(screen.getByRole('button', { name: /Enfermería/ }));
    expect(
      screen.queryByRole('button', { name: /Imprimir evolución médica/ })
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Entregas/ }));
    expect(
      screen.queryByRole('button', { name: /Imprimir evolución médica/ })
    ).not.toBeInTheDocument();
  });

  it('notifies when printing a medical evolution fails and avoids duplicate concurrent prints', async () => {
    let rejectPrint!: (reason?: unknown) => void;
    mocks.printHtml.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectPrint = reject;
        })
    );

    renderDrawer('H1C2');
    await screen.findByText('Evolución médica estable.');

    const printButton = screen.getByRole('button', {
      name: /Imprimir evolución médica de Médico/,
    });
    fireEvent.click(printButton);
    expect(printButton).toBeDisabled();
    fireEvent.click(printButton);
    expect(mocks.printHtml).toHaveBeenCalledTimes(1);

    rejectPrint(new Error('print_unavailable'));
    await waitFor(() => expect(printButton).toBeEnabled());
    expect(mocks.error).toHaveBeenCalledWith(
      'No se pudo imprimir la evolución',
      'No se pudo preparar la impresión de la evolución médica.'
    );
  });

  it('cancels a pending evolution print on unmount and ignores late rejection', async () => {
    let rejectPrint!: (reason?: unknown) => void;
    mocks.printHtml.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectPrint = reject;
        })
    );

    const view = renderDrawer('H1C2');
    await screen.findByText('Evolución médica estable.');
    fireEvent.click(screen.getByRole('button', { name: /Imprimir evolución médica de Médico/ }));

    const signal = mocks.printHtml.mock.calls[0][1] as AbortSignal;
    expect(signal.aborted).toBe(false);

    view.unmount();
    expect(signal.aborted).toBe(true);

    await act(async () => {
      rejectPrint(new Error('print_unavailable'));
    });
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it('cancels a pending evolution print when switching episodes without disturbing the next print', async () => {
    let finishFirst!: () => void;
    let finishSecond!: () => void;
    mocks.printHtml
      .mockImplementationOnce(
        () =>
          new Promise<void>(resolve => {
            finishFirst = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<void>(resolve => {
            finishSecond = resolve;
          })
      );

    const { rerender } = render(
      <ClinicalPanelDrawer
        bedId="H1C2"
        patientName="Paciente uno"
        clinicalEpisodeId="141121"
        onOpenHospitalizationReports={vi.fn()}
        onClose={vi.fn()}
      />
    );
    await screen.findByText('Evolución médica estable.');
    fireEvent.click(screen.getByRole('button', { name: /Imprimir evolución médica de Médico/ }));
    const firstSignal = mocks.printHtml.mock.calls[0][1] as AbortSignal;
    expect(firstSignal.aborted).toBe(false);

    rerender(
      <ClinicalPanelDrawer
        bedId="H1C3"
        patientName="Paciente dos"
        clinicalEpisodeId="141122"
        onOpenHospitalizationReports={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(firstSignal.aborted).toBe(true);
    await screen.findByText('Evolución médica estable.');

    const nextButton = screen.getByRole('button', { name: /Imprimir evolución médica de Médico/ });
    expect(nextButton).toBeEnabled();
    fireEvent.click(nextButton);
    expect(nextButton).toBeDisabled();
    expect(mocks.printHtml).toHaveBeenCalledTimes(2);

    // Late completion of the aborted first print must not clear the second print's pending state.
    await act(async () => {
      finishFirst();
    });
    expect(nextButton).toBeDisabled();

    await act(async () => {
      finishSecond();
    });
    await waitFor(() => expect(nextButton).toBeEnabled());
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it('cancels a pending evolution print on session change and isolates late settlement', async () => {
    let rejectFirst!: (reason?: unknown) => void;
    let finishSecond!: () => void;
    mocks.printHtml
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectFirst = reject;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<void>(resolve => {
            finishSecond = resolve;
          })
      );

    renderDrawer('H1C2');
    await screen.findByText('Evolución médica estable.');
    const printButton = screen.getByRole('button', {
      name: /Imprimir evolución médica de Médico/,
    });
    fireEvent.click(printButton);
    const firstSignal = mocks.printHtml.mock.calls[0][1] as AbortSignal;
    expect(firstSignal.aborted).toBe(false);
    expect(printButton).toBeDisabled();

    act(() => setSessionGeneration('synthetic-next-session'));
    expect(firstSignal.aborted).toBe(true);
    await screen.findByText('Evolución médica estable.');

    const nextPrintButton = screen.getByRole('button', {
      name: /Imprimir evolución médica de Médico/,
    });
    expect(nextPrintButton).toBeEnabled();

    fireEvent.click(nextPrintButton);
    expect(nextPrintButton).toBeDisabled();
    expect(mocks.printHtml).toHaveBeenCalledTimes(2);

    await act(async () => {
      rejectFirst(new Error('print_unavailable'));
    });
    expect(nextPrintButton).toBeDisabled();
    expect(mocks.error).not.toHaveBeenCalled();

    await act(async () => {
      finishSecond();
    });
    await waitFor(() => expect(nextPrintButton).toBeEnabled());
    expect(mocks.error).not.toHaveBeenCalled();
  });
});
