// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthContext, type AuthContextType } from '@/context/AuthContext';
import { TransferPaperworkDialog } from '@/features/census/components/movements/transfer/TransferPaperworkDialog';
import {
  applyTransferPaperworkAction,
  type TransferPaperworkAction,
} from '@/features/census/controllers/transferPaperworkController';
import {
  resolveTransferPaperworkPack,
  type TransferPaperworkDocument,
} from '@/features/census/services/transfer-paperwork/catalog';
import { TransferPaperworkDownloadError } from '@/features/census/services/transfer-paperwork/templateValues';
import type { TransferPaperworkDraft } from '@/types/domain/movements';
import { formatClinicalDayMonthYear } from '@/utils/clinicalTimeFormat';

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

const sourceValues = { patientName: 'Persona sintética', rut: '11.111.111-1' };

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

const dotOption = (groupLabel: string, option: string) =>
  within(screen.getByRole('radiogroup', { name: groupLabel })).getByRole('radio', {
    name: option,
  });

describe('TransferPaperworkDialog', () => {
  beforeEach(() => {
    downloadDocument.mockReset();
    downloadDocument.mockResolvedValue(undefined);
  });

  it('omits Datos del Censo and Por aclarar, uses dot radios, and preserves census values during download', async () => {
    const { container } = showDialog();
    expect(container.querySelectorAll('select')).toHaveLength(0);
    expect(screen.queryByText('Datos del Censo')).not.toBeInTheDocument();
    expect(screen.queryByText('Datos comunes')).not.toBeInTheDocument();
    expect(screen.queryByText(/por aclarar/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Nombre del paciente/)).not.toBeInTheDocument();
    expect(screen.getByText('17 puntos')).toBeInTheDocument();
    expect(screen.getByText(/11\.111\.111-1/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Descargar DOCX' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Completa los campos requeridos: Contacto.'
    );
    expect(screen.getByLabelText(/Contacto/)).toHaveFocus();
    expect(downloadDocument).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('radio', { name: /Formulario IAAS/ }));
    expect(dotOption('Aislamiento', 'Sí')).toHaveAttribute('aria-checked', 'false');
    expect(dotOption('Aislamiento', 'No')).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(dotOption('Aislamiento', 'No'));
    expect(dotOption('Aislamiento', 'No')).toHaveAttribute('aria-checked', 'true');
    // Clicking the active dot unmarks it cleanly without needing a third "Por aclarar" option.
    fireEvent.click(dotOption('Aislamiento', 'No'));
    expect(dotOption('Aislamiento', 'No')).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(dotOption('Aislamiento', 'No'));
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

  it('auto-fills signed-in HHR responsible and today emission date without repeating responsible fields', () => {
    const salvador = resolveTransferPaperworkPack('Hospital del Salvador')!;
    const signedInUser = {
      uid: 'u-1',
      email: 'ana@hhr.cl',
      displayName: 'Dra. Ana Rapa',
      role: 'doctor_urgency' as const,
    };
    const authValue = {
      currentUser: signedInUser,
      authorizedUser: signedInUser,
      user: signedInUser,
      role: 'doctor_urgency',
    } as unknown as AuthContextType;

    const { container } = render(
      <AuthContext.Provider value={authValue}>
        <TransferPaperworkDialog
          hospitalLabel={salvador.label}
          patientName="Alma Linda Olszewski"
          documents={salvador.documents}
          sourceValues={{
            patientName: 'Alma Linda Olszewski',
            rut: '28.389.609-9',
            admissionDate: '05-12-2026',
          }}
          initialValues={{}}
          assessments={[]}
          onSave={vi.fn().mockResolvedValue(true)}
          onClose={vi.fn()}
        />
      </AuthContext.Provider>
    );

    expect(container.querySelectorAll('select')).toHaveLength(0);
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(screen.queryByText('Datos comunes')).not.toBeInTheDocument();
    expect(screen.queryByText('Datos del Censo')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Contactos/ }));
    expect(screen.getByLabelText('Nombre de la persona responsable')).toHaveValue('Dra. Ana Rapa');
    expect(screen.getByLabelText('Fecha de emisión del formulario')).toHaveValue(
      formatClinicalDayMonthYear(Date.now())
    );
    expect(screen.queryByLabelText('Responsable de los formularios')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Nombre de la persona responsable'), {
      target: { value: 'Enf. Pedro' },
    });
    fireEvent.click(screen.getByRole('radio', { name: /Encuesta de COVID/ }));
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(screen.getByLabelText('Responsable de la encuesta')).toHaveValue('Enf. Pedro');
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
    expect(screen.queryByRole('radiogroup', { name: 'Aislamiento' })).not.toBeInTheDocument();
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

  it('minimizes onto the floating dock preserving edits and guards dirty close from the dock', () => {
    const { onClose } = showDialog({ initialValues: {} });
    const contactInput = screen.getByLabelText(/Contacto/);
    fireEvent.change(contactInput, { target: { value: 'Contacto conservado' } });

    fireEvent.click(screen.getByTestId('transfer-paperwork-minimize'));
    const dock = screen.getByTestId('transfer-paperwork-minimized-dock');
    expect(dock).toBeVisible();
    expect(dock).toHaveTextContent('Persona sintética');
    expect(screen.getByTestId('transfer-paperwork-dialog').closest('[hidden]')).not.toBeNull();

    fireEvent.click(within(dock).getByRole('button', { name: /Restaurar/i }));
    expect(screen.queryByTestId('transfer-paperwork-minimized-dock')).not.toBeInTheDocument();
    expect(contactInput).toHaveValue('Contacto conservado');

    fireEvent.click(screen.getByTestId('transfer-paperwork-minimize'));
    const dockAgain = screen.getByTestId('transfer-paperwork-minimized-dock');
    fireEvent.click(within(dockAgain).getByRole('button', { name: /Cerrar/i }));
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

  it('reuses one prepared-by value across documents, records review and send separately, and reopens signed-off data', async () => {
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
    expect(screen.queryByText(/por aclarar/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Registrar envío' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Contacto/), {
      target: { value: 'Referente sintético' },
    });
    fireEvent.click(screen.getByRole('radio', { name: /Formulario IAAS/ }));
    expect(dotOption('Aislamiento', 'Sí')).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByLabelText('Responsable de IAAS')).toHaveValue('Referente sintético');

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
