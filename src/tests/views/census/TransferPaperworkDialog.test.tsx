import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TransferPaperworkDialog } from '@/features/census/components/movements/transfer/TransferPaperworkDialog';
import type { TransferPaperworkDocument } from '@/features/census/services/transfer-paperwork/catalog';
import { TransferPaperworkDownloadError } from '@/features/census/services/transfer-paperwork/downloadError';

const { downloadDocument } = vi.hoisted(() => ({
  downloadDocument: vi.fn(),
}));
vi.mock('@/features/census/services/transfer-paperwork/download', () => ({
  downloadTransferPaperworkDocument: downloadDocument,
}));

const documents: readonly TransferPaperworkDocument[] = [
  {
    id: 'demo-ambulance',
    label: 'Solicitud de ambulancia',
    format: 'docx',
    version: '1',
    fields: [
      { key: 'patientName', label: 'Nombre del paciente', required: true },
      { key: 'contactName', label: 'Contacto', required: true },
    ],
  },
  {
    id: 'demo-iaas',
    label: 'Formulario IAAS',
    format: 'xlsx',
    version: '1',
    fields: [
      { key: 'patientName', label: 'Nombre del paciente', required: true },
      { key: 'isolation', label: 'Aislamiento', options: ['Sí', 'No'] },
    ],
  },
];

function showDialog(overrides: Partial<ComponentProps<typeof TransferPaperworkDialog>> = {}) {
  const onSave = vi.fn().mockResolvedValue(true);
  const onClose = vi.fn();
  render(
    <TransferPaperworkDialog
      hospitalLabel="Hospital de prueba"
      patientName="Persona sintética"
      documents={documents}
      sourceValues={{ patientName: 'Persona sintética' }}
      initialValues={{ patientName: 'Dato antiguo' }}
      assessments={[{ label: 'Braden', value: '17 puntos' }]}
      onSave={onSave}
      onClose={onClose}
      {...overrides}
    />
  );
  return { onSave, onClose };
}

describe('TransferPaperworkDialog', () => {
  beforeEach(() => {
    downloadDocument.mockReset();
    downloadDocument.mockResolvedValue(undefined);
  });

  it('blocks only the incomplete document and preserves reviewed source values during download', async () => {
    showDialog();
    expect(screen.getByLabelText(/Nombre del paciente/)).toHaveAttribute('readonly');
    expect(screen.getByLabelText(/Nombre del paciente/)).toHaveValue('Persona sintética');
    expect(screen.getByText('17 puntos')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Descargar DOCX' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Completa los campos requeridos: Contacto.'
    );
    expect(screen.getByLabelText(/Contacto/)).toHaveFocus();
    expect(downloadDocument).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('radio', { name: /Formulario IAAS/ }));
    fireEvent.change(screen.getByLabelText('Aislamiento'), { target: { value: 'No' } });
    fireEvent.click(screen.getByRole('button', { name: 'Descargar XLSX' }));
    await waitFor(() =>
      expect(downloadDocument).toHaveBeenCalledWith(documents[1], {
        patientName: 'Persona sintética',
        isolation: 'No',
      })
    );
    expect(await screen.findByText(/Descarga iniciada/)).toBeInTheDocument();
  });

  it('retains a partial draft on failure and lets nursing retry without filling missing fields', async () => {
    const onSave = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    showDialog({ onSave, initialValues: {} });
    const note = screen.getByLabelText('Observación de enfermería al traslado');
    fireEvent.change(note, { target: { value: 'Observación sintética' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
    expect(await screen.findByText(/No se pudo guardar el borrador/)).toBeInTheDocument();
    expect(note).toHaveValue('Observación sintética');

    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
    expect(await screen.findByText('Borrador guardado en el traslado.')).toBeInTheDocument();
    expect(onSave).toHaveBeenLastCalledWith({ assessmentNote: 'Observación sintética' });
  });

  it('requires confirmation before discarding edits', () => {
    const { onClose } = showDialog({ initialValues: {} });
    fireEvent.change(screen.getByLabelText(/Contacto/), {
      target: { value: 'Contacto sintético' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Cerrar$/ }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Descartar cambios' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('shows actionable document errors without exposing unexpected error details', async () => {
    downloadDocument
      .mockRejectedValueOnce(new TransferPaperworkDownloadError('Corrige el campo «Contacto».'))
      .mockRejectedValueOnce(new Error('internal workbook error'));
    showDialog({ initialValues: { contactName: 'Contacto sintético' } });
    const download = screen.getByRole('button', { name: 'Descargar DOCX' });
    fireEvent.click(download);
    expect(await screen.findByText('Corrige el campo «Contacto».')).toBeInTheDocument();

    fireEvent.click(download);
    expect(
      await screen.findByText(/No se pudo preparar Solicitud de ambulancia/)
    ).toBeInTheDocument();
    expect(screen.queryByText('internal workbook error')).not.toBeInTheDocument();
  });
});
