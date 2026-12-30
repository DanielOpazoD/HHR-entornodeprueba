// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ClinicalLibraryDrawer } from '@/features/clinical-library/components/ClinicalLibraryDrawer';

const renderDrawer = (
  overrides: Partial<React.ComponentProps<typeof ClinicalLibraryDrawer>> = {}
) => {
  const onClose = vi.fn();
  const documentActions = { print: vi.fn() };
  render(
    <ClinicalLibraryDrawer onClose={onClose} documentActions={documentActions} {...overrides} />
  );
  return { onClose, documentActions };
};

describe('ClinicalLibraryDrawer', () => {
  it('opens with the search focused, organizes by clinical type and hides empty Protocolos/Infografías chips', () => {
    renderDrawer();
    const dialog = screen.getByRole('dialog', { name: 'Documentos y herramientas' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(
      screen.getByRole('searchbox', { name: 'Buscar en documentos y herramientas' })
    ).toHaveFocus();

    expect(screen.getByRole('button', { name: /^Todo/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^Favoritos/ })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Exámenes, procedimientos y UMT' })
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Derivaciones y traslados' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Protocolos' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Infografías' })).not.toBeInTheDocument();
    expect(screen.queryByText('Aún no hay protocolos publicados')).not.toBeInTheDocument();
    expect(screen.queryByText('Aún no hay infografías publicadas')).not.toBeInTheDocument();
    expect(screen.getByTestId('library-tool-transfer-cover')).toBeInTheDocument();
    expect(screen.getByTestId('library-document-consentimiento-informado')).toBeInTheDocument();
    expect(screen.queryByTestId('library-tool-infusion')).not.toBeInTheDocument();
    expect(screen.queryByTestId('library-tool-scores')).not.toBeInTheDocument();
  });

  it('filters accent-insensitively and hides empty groups while searching', () => {
    renderDrawer();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'imagenologia' } });
    expect(screen.getByTestId('library-document-solicitud-imagenologia')).toBeInTheDocument();
    expect(
      screen.queryByTestId('library-document-consentimiento-informado')
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Aún no hay protocolos publicados')).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'transfusion' } });
    expect(
      screen.getByTestId('library-document-solicitud-transfusion-hemocomponentes')
    ).toBeInTheDocument();

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'braden' } });
    const bradenCard = within(screen.getByTestId('library-document-pauta-braden-lpp'));
    expect(bradenCard.getByRole('button', { name: /^Completar/ })).toBeInTheDocument();
    expect(bradenCard.queryByRole('link', { name: /^Descargar/ })).not.toBeInTheDocument();
    expect(bradenCard.getByRole('button', { name: /^Imprimir/ })).toBeInTheDocument();

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(screen.getByText('Sin resultados para «zzz»')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Limpiar búsqueda' }));
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(screen.getByRole('searchbox')).toHaveFocus();
  });

  it('narrows the list with the clinical type chips and personal favorites', () => {
    localStorage.clear();
    renderDrawer();
    fireEvent.click(screen.getByRole('button', { name: /^Traslados/ }));
    expect(screen.getByRole('button', { name: /^Traslados/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByTestId('library-tool-transfer-cover')).toBeInTheDocument();
    expect(screen.getByTestId('library-document-medif-latam')).toBeInTheDocument();
    expect(screen.queryByTestId('library-tool-clinical-checklists')).not.toBeInTheDocument();
    expect(
      screen.queryByTestId('library-document-consentimiento-informado')
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Favoritos/ }));
    expect(screen.getByText(/Marca con ★ los documentos/i)).toBeInTheDocument();
  });

  it('opens documents directly from the row and exposes only the single printer action for PDFs and Word templates', () => {
    const { documentActions } = renderDrawer();
    const consent = within(screen.getByTestId('library-document-consentimiento-informado'));
    expect(consent.queryByText('PDF · 1 pág.')).not.toBeInTheDocument();
    expect(consent.getByRole('button', { name: /^Completar/ })).toHaveTextContent(
      'Consentimiento informado general'
    );
    fireEvent.click(consent.getByRole('button', { name: /^Imprimir/ }));
    expect(documentActions.print).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'consentimiento-informado' })
    );
    expect(consent.queryByRole('link')).not.toBeInTheDocument();
    expect(consent.getAllByRole('button')).toHaveLength(3);
    expect(consent.getByTestId('library-favorite-consentimiento-informado')).toBeInTheDocument();

    const vmi = within(screen.getByTestId('library-document-planilla-monitorizacion-ventilatoria'));
    expect(vmi.getByText('Word')).toBeInTheDocument();
    expect(vmi.getByRole('link', { name: /^Descargar/ })).toHaveAttribute('download');
    expect(vmi.getByRole('button', { name: /^Completar/ })).toBeInTheDocument();
    expect(vmi.getByRole('link', { name: /^Descargar/ })).toHaveAttribute(
      'href',
      '/docs/biblioteca/planilla-monitorizacion-ventilatoria-vmi.docx'
    );
  });

  it('opens the internal DIAT by search and protects edits without a patient selector', async () => {
    renderDrawer();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'DIAT' } });
    const card = within(screen.getByTestId('library-document-denuncia-accidente-trabajo-diat'));
    expect(card.queryByRole('link', { name: /^Descargar/ })).not.toBeInTheDocument();
    fireEvent.click(card.getByRole('button', { name: /^Completar/ }));
    expect(await screen.findByRole('heading', { name: /DIAT/ })).toBeInTheDocument();
    expect(screen.getByText(/Uso interno del personal/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Origen de los datos')).not.toBeInTheDocument();
    const worker = screen.getByLabelText('Nombres y apellidos del trabajador/a');
    expect(worker).toHaveValue('');
    fireEvent.change(worker, { target: { value: 'TRABAJADOR DE PRUEBA' } });
    fireEvent.click(screen.getByRole('button', { name: 'Volver a la biblioteca' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Seguir editando' }));
    expect(worker).toHaveValue('TRABAJADOR DE PRUEBA');
    expect(worker).toBeVisible();
  });

  it('opens a tool in place, hides the search while inside and returns to the list', async () => {
    renderDrawer();
    fireEvent.click(screen.getByTestId('library-tool-transfer-cover'));
    expect(await screen.findByTestId('library-tool-transfer-cover')).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Volver a la biblioteca' }));
    expect(screen.getByRole('searchbox')).toBeInTheDocument();
    expect(screen.getByTestId('library-document-consentimiento-informado')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Abrir Carátula de sobre de traslado' }));
    expect(await screen.findByTestId('library-tool-transfer-cover')).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  });

  it('can start directly inside a tool', async () => {
    renderDrawer({ mode: 'icu', initialToolId: 'scores' });
    expect(await screen.findByTestId('library-tool-scores')).toBeInTheDocument();
  });

  it('closes with Escape, the overlay and the close button', () => {
    const { onClose } = renderDrawer();
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
    fireEvent.click(screen.getByTestId('clinical-library-overlay'));
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar documentos' }));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('steps back to the list instead of closing while an ICU tool is open', async () => {
    const { onClose } = renderDrawer({ mode: 'icu', initialToolId: 'infusion' });
    const doseInput = await screen.findByLabelText('Dosis indicada');
    fireEvent.change(doseInput, { target: { value: '0,1' } });
    fireEvent.keyDown(doseInput, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('library-tool-scores')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('library-tool-scores'));
    expect(await screen.findByTestId('library-tool-scores')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('clinical-icu-overlay'));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('library-tool-infusion')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar calculadoras y apoyo UCI' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders Calculadoras y apoyo UCI with only the 4 ICU tools and no search/category chrome', async () => {
    renderDrawer({ mode: 'icu' });
    const dialog = screen.getByRole('dialog', { name: 'Calculadoras y apoyo UCI' });
    expect(dialog).toHaveFocus();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Categorías' })).not.toBeInTheDocument();
    expect(screen.getByTestId('library-tool-critical-medications')).toBeInTheDocument();
    expect(screen.getByTestId('library-tool-infusion')).toBeInTheDocument();
    expect(screen.getByTestId('library-tool-dosing')).toBeInTheDocument();
    expect(screen.getByTestId('library-tool-scores')).toBeInTheDocument();
    expect(
      screen.queryByTestId('library-document-consentimiento-informado')
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('library-tool-scores'));
    expect(await screen.findByTestId('library-tool-scores')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Volver a calculadoras' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Cerrar calculadoras y apoyo UCI' })
    ).toBeInTheDocument();
  });

  it('keeps Tab navigation inside the dialog', () => {
    renderDrawer();
    const dialog = screen.getByRole('dialog');
    const focusable = dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled])'
    );
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
  });
});
