// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TransferPaperworkDialog } from '@/features/census/components/movements/transfer/TransferPaperworkDialog';
import {
  applyTransferPaperworkAction,
  type TransferPaperworkAction,
} from '@/features/census/controllers/transferPaperworkController';
import type { TransferPaperworkDocument } from '@/features/census/services/transfer-paperwork/catalog';
import { TransferPaperworkDownloadError } from '@/features/census/services/transfer-paperwork/templateValues';
import type { TransferPaperworkDraft } from '@/types/domain/movements';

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
      { key: 'contactName', label: 'Contacto', required: true, sharedKey: 'preparedBy' },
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
      { key: 'iaasResponsible', label: 'Responsable de IAAS', sharedKey: 'preparedBy' },
      { key: 'officePhone', label: 'Teléfono institucional', configuration: 'institutional' },
    ],
  },
];

const sourceValues = { patientName: 'Persona sintética' };

function showDialog(overrides: Partial<ComponentProps<typeof TransferPaperworkDialog>> = {}) {
  const onSave = vi.fn().mockResolvedValue(true);
  const onClose = vi.fn();
  const view = render(
    <TransferPaperworkDialog
      hospitalLabel="Hospital de prueba"
      patientName="Persona sintética"
      documents={documents}
      sourceValues={sourceValues}
      initialValues={{ patientName: 'Dato antiguo' }}
      assessments={[{ label: 'Braden', value: '17 puntos' }]}
      onSave={onSave}
      onClose={onClose}
      {...overrides}
    />
  );
  return { onSave, onClose, ...view };
}

const selectSection = (value: string) =>
  fireEvent.change(screen.getByRole('combobox', { name: 'Sección' }), { target: { value } });

describe('TransferPaperworkDialog', () => {
  beforeEach(() => {
    downloadDocument.mockReset();
    downloadDocument.mockResolvedValue(undefined);
  });

  it('blocks only the incomplete document and preserves reviewed source values during download', async () => {
    showDialog();
    selectSection('Datos del Censo/0');
    expect(screen.getByLabelText(/Nombre del paciente/)).toHaveAttribute('readonly');
    expect(screen.getByLabelText(/Nombre del paciente/)).toHaveValue('Persona sintética');
    selectSection('episode');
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
        iaasResponsible: '',
        officePhone: '',
      })
    );
    expect(await screen.findByText(/Descarga iniciada/)).toBeInTheDocument();
  });

  it('shows fixed values as reference and omits configured fields from editing and export', async () => {
    const rules = {
      isolation: { mode: 'hidden' },
      officePhone: { mode: 'fixed', value: '111 222' },
    } as const;
    showDialog({
      packId: 'hospital-demo',
      policy: { 'hospital-demo': { 'demo-iaas': rules } },
      initialValues: { isolation: 'Sí', officePhone: '000 000' },
    });
    fireEvent.click(screen.getByRole('radio', { name: /Formulario IAAS/ }));
    expect(screen.queryByLabelText('Aislamiento')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Teléfono institucional')).not.toBeInTheDocument();
    expect(screen.getByText('Valores fijos del formulario (1)')).toBeInTheDocument();
    expect(screen.getByText('111 222')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Descargar XLSX' }));
    await waitFor(() =>
      expect(downloadDocument).toHaveBeenCalledWith(
        documents[1],
        expect.objectContaining({ isolation: '', officePhone: '111 222' }),
        rules
      )
    );
  });

  it('does not offer form entry or downloads before the settings are verified', () => {
    showDialog({ policyStatus: 'loading' });
    expect(screen.getByText(/Cargando configuración/)).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /Formulario IAAS/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Descargar DOCX' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Guardar borrador' })).toBeDisabled();
  });

  it('retains a partial draft on failure and lets nursing retry without filling missing fields', async () => {
    const onSave = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    showDialog({ onSave, initialValues: {} });
    selectSection('episode');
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
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar modal' }));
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

  it('reuses one prepared-by value, records review and send separately, and reopens signed-off data', async () => {
    let savedDraft: TransferPaperworkDraft | undefined;
    let second = 0;
    const onAction = vi.fn(
      async (values: Record<string, string>, action: TransferPaperworkAction) => {
        const timestamp = new Date(Date.UTC(2026, 0, 1, 12, 0, second++)).toISOString();
        savedDraft = applyTransferPaperworkAction(
          { id: 'hospital-demo', label: 'Hospital de prueba', documents },
          action,
          values,
          sourceValues,
          savedDraft,
          timestamp
        );
        return savedDraft;
      }
    );
    const view = showDialog({ onAction, initialValues: {} });

    expect(screen.getByText('Egreso confirmado').nextElementSibling).toHaveTextContent(
      'Por confirmar'
    );
    expect(screen.getByRole('radio', { name: 'Formulario IAAS' })).toHaveAccessibleDescription(
      /1 por aclarar/
    );
    expect(screen.queryByRole('button', { name: 'Registrar envío' })).not.toBeInTheDocument();
    selectSection('Datos comunes/0');
    fireEvent.change(screen.getByLabelText('Responsable de los formularios'), {
      target: { value: 'Referente sintético' },
    });
    selectSection('Datos del formulario/0');
    expect(screen.getByLabelText(/Contacto/)).toHaveAccessibleDescription(
      'Dato común: Referente sintético.'
    );
    fireEvent.click(screen.getByRole('radio', { name: /Formulario IAAS/ }));
    expect(screen.getByLabelText('Aislamiento')).toHaveValue('');
    expect(screen.getByLabelText('Responsable de IAAS')).toHaveAccessibleDescription(
      'Dato común: Referente sintético.'
    );
    fireEvent.click(screen.getByRole('radio', { name: /Solicitud de ambulancia/ }));

    fireEvent.click(screen.getByRole('button', { name: 'Marcar como revisado' }));
    expect(await screen.findByText('Revisión registrada.')).toBeInTheDocument();
    expect(screen.getByText('Documentación revisada').nextElementSibling).toHaveTextContent(
      '1 de 2'
    );
    expect(screen.getByText('Envío registrado').nextElementSibling).toHaveTextContent('0 de 2');
    expect(screen.getByLabelText(/Contacto/)).toHaveAttribute('readonly');
    expect(screen.getByLabelText(/Contacto/)).toHaveValue('Referente sintético');

    fireEvent.click(screen.getByRole('button', { name: 'Registrar envío' }));
    expect(await screen.findByText('Envío registrado.')).toBeInTheDocument();
    expect(screen.getByText('Envío registrado').nextElementSibling).toHaveTextContent('1 de 2');
    expect(downloadDocument).not.toHaveBeenCalled();

    view.unmount();
    showDialog({
      initialDraft: savedDraft,
      initialValues: savedDraft?.values ?? {},
      egressConfirmed: true,
      onAction,
    });
    expect(screen.getByText('Envío registrado').nextElementSibling).toHaveTextContent('1 de 2');
    expect(screen.getByText('Egreso confirmado').nextElementSibling).toHaveTextContent('Sí');
    fireEvent.click(screen.getByRole('button', { name: 'Reabrir documento' }));
    expect(await screen.findByText('Documento reabierto para revisión.')).toBeInTheDocument();
    expect(screen.getByText('Envío registrado').nextElementSibling).toHaveTextContent('0 de 2');
    expect(screen.getByText(/Último envío registrado el/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Contacto/)).not.toHaveAttribute('readonly');
  });
});
