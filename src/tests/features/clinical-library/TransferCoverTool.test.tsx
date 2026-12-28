// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { TransferCoverTool } from '@/features/clinical-library/components/tools/TransferCoverTool';

const printMock = vi.hoisted(() =>
  vi.fn((_document: { title: string; body: string; styles: string }) => 'printed' as const)
);
vi.mock('@/features/clinical-library/services/printHtmlDocument', async importOriginal => ({
  ...(await importOriginal<
    typeof import('@/features/clinical-library/services/printHtmlDocument')
  >()),
  printHtmlDocument: printMock,
}));

const patients = [
  {
    bedId: 'R1',
    label: 'R1 · Ana Pakarati',
    patientName: 'Ana Pakarati',
    rut: '12.345.678-9',
    age: '71',
    admissionDate: '31-08-2026',
  },
];

describe('TransferCoverTool', () => {
  it('prefills from a census patient and prints a legal landscape cover', () => {
    render(<TransferCoverTool onBack={vi.fn()} onClose={vi.fn()} patients={patients} />);
    const printButton = screen.getByTestId('transfer-cover-print');
    expect(printButton).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Desde el censo'), { target: { value: 'R1' } });
    expect(screen.getByLabelText('Nombre y apellidos')).toHaveValue('Ana Pakarati');
    expect(screen.getByLabelText('RUT')).toHaveValue('12.345.678-9');
    expect(screen.getByLabelText('Fecha de ingreso a Hospital Hanga Roa')).toHaveValue(
      '2026-08-31'
    );
    expect(screen.getByTestId('transfer-cover-preview')).toHaveTextContent('Ana Pakarati');
    expect(screen.getByTestId('transfer-cover-preview')).toHaveTextContent(
      'Ingreso a Hospital Hanga Roa: 31-08-2026'
    );
    expect(printButton).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Carta' }));
    fireEvent.click(printButton);
    expect(printMock).toHaveBeenCalledTimes(1);
    const document = printMock.mock.calls[0][0];
    expect(document.styles).toContain('letter landscape');
    expect(document.body).toContain('Ana Pakarati');
    expect(document.body).toContain('Cama R1');
    expect(document.body).toContain('Fecha de ingreso a Hospital Hanga Roa');
    expect(document.body).toContain('31-08-2026');
  });

  it('accepts manual entry when the patient is not in the census', () => {
    render(<TransferCoverTool onBack={vi.fn()} onClose={vi.fn()} patients={[]} />);
    expect(screen.getByLabelText('Fecha de ingreso a Hospital Hanga Roa')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Nombre y apellidos'), {
      target: { value: 'Juan Tuki' },
    });
    expect(screen.getByTestId('transfer-cover-print')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('RUT'), { target: { value: '9.876.543-2' } });
    expect(screen.getByTestId('transfer-cover-print')).toBeEnabled();
  });

  it('asks for confirmation before switching patients or clearing back to manual entry when dirty', () => {
    const onDirtyChange = vi.fn();
    render(
      <TransferCoverTool
        onBack={vi.fn()}
        onClose={vi.fn()}
        patients={[
          ...patients,
          {
            bedId: 'R2',
            label: 'R2 · Carlos Tuki',
            patientName: 'Carlos Tuki',
            rut: '9.876.543-2',
            age: '54',
            admissionDate: '01-09-2026',
          },
        ]}
        onDirtyChange={onDirtyChange}
      />
    );

    fireEvent.change(screen.getByLabelText('Desde el censo'), { target: { value: 'R1' } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    // Switching back to manual entry asks before clearing and actually clears the prior patient identity.
    fireEvent.change(screen.getByLabelText('Desde el censo'), { target: { value: '' } });
    expect(screen.getByText('Reemplazar los datos de la carátula')).toBeVisible();
    expect(screen.getByTestId('transfer-cover-print')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Reemplazar datos' }));
    expect(screen.getByLabelText('Nombre y apellidos')).toHaveValue('');
    expect(screen.getByLabelText('RUT')).toHaveValue('');
  });
});
