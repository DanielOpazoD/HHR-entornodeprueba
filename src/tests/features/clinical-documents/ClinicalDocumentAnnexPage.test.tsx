// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/features/clinical-documents/components/ClinicalDocumentRichTextEditor', () => ({
  ClinicalDocumentRichTextEditor: ({
    value,
    disabled,
    onChange,
  }: {
    value: string;
    disabled?: boolean;
    onChange: (next: string) => void;
  }) => (
    <textarea
      data-testid="rich-text-editor"
      value={value}
      disabled={disabled}
      onChange={e => onChange(e.target.value)}
    />
  ),
}));

import { ClinicalDocumentAnnexPage } from '@/features/clinical-documents/components/ClinicalDocumentAnnexPage';

const baseProps = {
  content: '<p>initial</p>',
  canEdit: true,
  isLocked: false,
  patientName: 'Paciente Test',
  currentDateLabel: 'lunes 17 de abril de 2026',
  includedInGlobalPrint: true,
  onChange: vi.fn(),
  onToggleIncludedInGlobalPrint: vi.fn(),
  onPrintAnnex: vi.fn(),
  onClear: vi.fn(),
};

describe('ClinicalDocumentAnnexPage', () => {
  it('renders patient, date label, and editor value', () => {
    render(<ClinicalDocumentAnnexPage {...baseProps} />);

    expect(screen.getByText('Paciente Test')).toBeInTheDocument();
    expect(screen.getByText(/lunes 17 de abril de 2026/)).toBeInTheDocument();
    expect(screen.getByTestId('rich-text-editor')).toHaveValue('<p>initial</p>');
  });

  it('falls back to a non-empty today label when currentDateLabel is missing', () => {
    render(<ClinicalDocumentAnnexPage {...baseProps} currentDateLabel="" />);

    const fechaMetaItem = screen
      .getAllByText((_, node) => node?.textContent?.startsWith('Fecha:') ?? false)
      .find(node => node.classList?.contains('clinical-document-annex-meta-item'));

    expect(fechaMetaItem).toBeTruthy();
    expect(fechaMetaItem!.textContent!.replace(/^Fecha:\s*/, '').trim().length).toBeGreaterThan(0);
  });

  it('propagates print-inclusion toggle and print button click', () => {
    const onToggleIncludedInGlobalPrint = vi.fn();
    const onPrintAnnex = vi.fn();

    render(
      <ClinicalDocumentAnnexPage
        {...baseProps}
        onToggleIncludedInGlobalPrint={onToggleIncludedInGlobalPrint}
        onPrintAnnex={onPrintAnnex}
      />
    );

    const checkbox = screen.getByRole('checkbox') as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    fireEvent.click(checkbox);
    expect(onToggleIncludedInGlobalPrint).toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByLabelText('Imprimir solo anexo'));
    expect(onPrintAnnex).toHaveBeenCalledTimes(1);
  });

  it('offers removal without a title gesture and clears only after confirmation', () => {
    const onClear = vi.fn();
    render(<ClinicalDocumentAnnexPage {...baseProps} onClear={onClear} />);
    expect(screen.getByRole('heading', { name: 'Anexo del documento' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar anexo' }));
    expect(screen.getByText('¿Eliminar este anexo y su contenido?')).toBeVisible();
    expect(onClear).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Sí, eliminar' }));
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('¿Eliminar este anexo y su contenido?')).not.toBeInTheDocument();
  });

  it('keeps content and print options when removal is cancelled', () => {
    const onClear = vi.fn();
    render(<ClinicalDocumentAnnexPage {...baseProps} onClear={onClear} />);
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar anexo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(onClear).not.toHaveBeenCalled();
    expect(screen.getByTestId('rich-text-editor')).toHaveValue('<p>initial</p>');
    expect(screen.getByRole('checkbox')).toBeChecked();
    expect(screen.getByRole('button', { name: 'Eliminar anexo' })).toBeVisible();
  });

  it.each([
    { canEdit: false, isLocked: false },
    { canEdit: true, isLocked: true },
  ])('prevents removal when read-only or locked (%o)', props => {
    const { rerender } = render(<ClinicalDocumentAnnexPage {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar anexo' }));
    rerender(<ClinicalDocumentAnnexPage {...baseProps} {...props} />);
    expect(screen.queryByRole('button', { name: /eliminar/i })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Imprimir solo anexo' })).toBeEnabled();
  });

  it('forwards editor changes via onChange', () => {
    const onChange = vi.fn();
    render(<ClinicalDocumentAnnexPage {...baseProps} onChange={onChange} />);

    fireEvent.change(screen.getByTestId('rich-text-editor'), {
      target: { value: '<p>updated</p>' },
    });

    expect(onChange).toHaveBeenCalledWith('<p>updated</p>');
  });
});
