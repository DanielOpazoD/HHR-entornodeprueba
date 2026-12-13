// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ImagingRequestDialog } from '@/features/census/components/imaging-request/ImagingRequestDialog';
import type { PatientData } from '@/types/domain/patient';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';

import { printImagingDocument } from '@/features/census/components/imaging-request/imagingRequestPdfService';

vi.mock('@/features/census/components/imaging-request/imagingRequestPdfService', () => ({
  printImagingDocument: vi.fn(),
}));

const mockPatient: PatientData = {
  bedId: 'R1',
  isBlocked: false,
  bedMode: 'Cama',
  hasCompanionCrib: false,
  patientName: 'MUNILEP VECASU ACESE',
  rut: '12.345.678-9',
  age: '30',
  birthDate: '1996-01-01',
  pathology: 'TEST PATHOLOGY',
  specialty: Specialty.MEDICINA,
  status: PatientStatus.ESTABLE,
  admissionDate: '2026-03-14',
  hasWristband: false,
  devices: [],
  surgicalComplication: false,
  isUPC: false,
};

describe('ImagingRequestDialog', () => {
  it('should render the dialog when open', () => {
    render(<ImagingRequestDialog isOpen={true} onClose={vi.fn()} patient={mockPatient} />);

    expect(screen.getByText(/Solicitud de Imágenes/i)).toBeInTheDocument();
    expect(screen.getByText(mockPatient.patientName)).toBeInTheDocument();
    expect(screen.getByText(mockPatient.rut)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Diagnóstico' })).toHaveValue(mockPatient.pathology);
  });

  it('starts each template with both tools off and lets the user switch them off again', () => {
    render(<ImagingRequestDialog isOpen onClose={vi.fn()} patient={mockPatient} />);
    const cross = screen.getByRole('button', { name: 'Cruz' });
    const text = screen.getByRole('button', { name: 'Texto' });
    for (const name of ['Solicitud', 'Encuesta de contraste', 'Consentimiento informado']) {
      fireEvent.click(screen.getByRole('button', { name }));
      const sheet = screen.getByTestId('imaging-sheet');
      expect(cross).toHaveAttribute('aria-pressed', 'false');
      expect(text).toHaveAttribute('aria-pressed', 'false');
      fireEvent.click(sheet);
      expect(screen.queryByText('1 marca')).toBeNull();
      expect(screen.queryByRole('textbox', { name: 'Texto libre' })).toBeNull();
      fireEvent.click(cross);
      expect(cross).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(cross);
      expect(cross).toHaveAttribute('aria-pressed', 'false');
      fireEvent.click(sheet);
      expect(screen.queryByText('1 marca')).toBeNull();
      fireEvent.click(text);
      expect(text).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(sheet);
      const freeText = screen.getByRole('textbox', { name: 'Texto libre' });
      fireEvent.blur(freeText);
      fireEvent.click(text);
      fireEvent.click(sheet);
      expect(screen.queryByRole('textbox', { name: 'Texto libre' })).toBeNull();
      fireEvent.click(cross);
    }
  });

  it('edits the two fields on the sheet, keeping the values across documents without adding marks', async () => {
    render(<ImagingRequestDialog isOpen onClose={vi.fn()} patient={mockPatient} />);
    const sheet = screen.getByTestId('imaging-sheet');
    const diagnosis = screen.getByRole('textbox', { name: 'Diagnóstico' });
    expect(sheet).toContainElement(diagnosis);
    fireEvent.click(diagnosis);
    fireEvent.change(diagnosis, { target: { value: 'Control de evolución' } });
    for (const name of ['Encuesta de contraste', 'Consentimiento informado', 'Solicitud']) {
      fireEvent.click(screen.getByRole('button', { name }));
      expect(screen.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByRole('textbox', { name: 'Diagnóstico' })).toHaveValue(
        'Control de evolución'
      );
    }
    fireEvent.click(screen.getByRole('button', { name: 'Médico solicitante' }));
    const physician = screen.getByRole('textbox', { name: 'Médico solicitante' });
    expect(physician).toHaveFocus();
    fireEvent.change(physician, { target: { value: 'Dra. Prueba' } });
    fireEvent.click(screen.getByRole('button', { name: 'Imprimir' }));
    await waitFor(() =>
      expect(printImagingDocument).toHaveBeenCalledWith(
        'solicitud',
        expect.objectContaining({ pathology: 'Control de evolución' }),
        'Dra. Prueba',
        [],
        undefined,
        expect.any(Function)
      )
    );
    expect(mockPatient.pathology).toBe('TEST PATHOLOGY');
  });

  it.each([
    ['Solicitud', 'solicitud'],
    ['Encuesta de contraste', 'encuesta'],
    ['Consentimiento informado', 'consentimiento'],
  ])('prints the selected %s without restoring a cleared CIE-10 diagnosis', async (name, id) => {
    const patient = { ...mockPatient, pathology: '', cie10Description: 'Texto del censo' };
    render(<ImagingRequestDialog isOpen patient={patient} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name }));
    const diagnosis = screen.getByRole('textbox', { name: 'Diagnóstico' });
    expect(diagnosis).toHaveValue('Texto del censo');
    fireEvent.change(diagnosis, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Imprimir' }));
    await waitFor(() =>
      expect(printImagingDocument).toHaveBeenCalledWith(
        id,
        expect.objectContaining({ pathology: '', cie10Description: '' }),
        '',
        [],
        undefined,
        expect.any(Function)
      )
    );
    expect(patient.cie10Description).toBe('Texto del censo');
  });

  it('resets the fields and marks for another admission even when the bed stays the same', () => {
    const dialog = (id: string) => (
      <ImagingRequestDialog
        isOpen
        onClose={vi.fn()}
        patient={{ ...mockPatient, clinicalEpisodeId: id }}
      />
    );
    const { rerender } = render(dialog('one'));
    const field = () => screen.getByRole('textbox', { name: 'Diagnóstico' });
    fireEvent.change(field(), { target: { value: 'Solo primera solicitud' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cruz' }));
    fireEvent.click(screen.getByTestId('imaging-sheet'));
    rerender(dialog('one'));
    expect(field()).toHaveValue('Solo primera solicitud');
    expect(screen.getByText('1 marca')).toBeVisible();
    rerender(dialog('two'));
    expect(field()).toHaveValue(mockPatient.pathology);
    expect(screen.queryByText('1 marca')).not.toBeInTheDocument();
  });

  it('should call onClose when close button is clicked', () => {
    const onClose = vi.fn();
    render(<ImagingRequestDialog isOpen={true} onClose={onClose} patient={mockPatient} />);

    const closeButton = screen.getByLabelText(/Cerrar/i);
    fireEvent.click(closeButton);
    expect(onClose).toHaveBeenCalled();
  });

  it('previews local signature and stamp overlays on the viewer and lets users toggle each', () => {
    URL.createObjectURL = vi.fn(() => 'blob:imaging-asset');
    URL.revokeObjectURL = vi.fn();
    render(<ImagingRequestDialog isOpen={true} onClose={vi.fn()} patient={mockPatient} />);

    fireEvent.change(screen.getByLabelText('Adjuntar firma temporal para imágenes'), {
      target: { files: [new File(['png'], 'firma.png', { type: 'image/png' })] },
    });
    fireEvent.change(screen.getByLabelText('Adjuntar timbre temporal para imágenes'), {
      target: { files: [new File(['png'], 'timbre.png', { type: 'image/png' })] },
    });

    expect(screen.getByTestId('imaging-signature-preview')).toBeInTheDocument();
    expect(screen.getByAltText('Vista previa de firma')).toBeInTheDocument();
    expect(screen.getByAltText('Vista previa de timbre')).toBeInTheDocument();

    const stamp = screen.getByTestId('imaging-stamp-box');
    const signature = screen.getByTestId('imaging-signature-box');
    const left = (element: HTMLElement) => parseFloat(element.style.left);
    const right = (element: HTMLElement) => left(element) + parseFloat(element.style.width);
    expect(left(signature)).toBeGreaterThan(
      right(screen.getByRole('textbox', { name: 'Médico solicitante' }))
    );
    expect(left(stamp)).toBeGreaterThan(right(signature));
    const original = left(stamp);
    fireEvent.click(screen.getByLabelText('Incluir firma'));
    expect(left(stamp)).toBe(original);
    fireEvent.click(screen.getByLabelText('Incluir firma'));
    fireEvent.click(screen.getByLabelText(/Incluir timbre/i));
    expect(screen.queryByAltText('Vista previa de timbre')).not.toBeInTheDocument();
    expect(screen.getByAltText('Vista previa de firma')).toBeInTheDocument();
  });
});
