// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { ClinicalDocumentsModal } from '@/features/clinical-documents/components/ClinicalDocumentsModal';
import { ClinicalDocumentsMinimizedContext } from '@/features/clinical-documents/components/ClinicalDocumentsMinimizedContext';
import { ClinicalDocumentRichTextEditor } from '@/features/clinical-documents/components/ClinicalDocumentRichTextEditor';
import { getMinimizedFormCount, hasMinimizedForms } from '@/components/shared/MinimizedFormDock';
import type { ClinicalDocumentsWorkspacePatientContract } from '@/features/clinical-documents/contracts/clinicalDocumentsPatientContract';
import { createTestUIValue, createUIRender } from '@/tests/support/uiTestContext';

const confirmMock = vi.fn();
const workspaceRenderSpy = vi.fn();

const render = createUIRender(createTestUIValue({ confirm: confirmMock }));

vi.mock('@/features/clinical-documents/components/ClinicalDocumentsWorkspace', () => ({
  ClinicalDocumentsWorkspace: (props: {
    patient: ClinicalDocumentsWorkspacePatientContract;
    isActive?: boolean;
    isMinimized?: boolean;
    onUnsavedStateChange?: (dirty: boolean) => void;
  }) => {
    workspaceRenderSpy({
      rut: props.patient.rut,
      isActive: props.isActive,
      isMinimized: props.isMinimized,
    });
    return (
      <div data-testid="mock-clinical-documents-workspace">
        <span>{props.patient.patientName}</span>
        <button type="button" onClick={() => props.onUnsavedStateChange?.(true)}>
          Marcar pendiente
        </button>
        <button type="button" onClick={() => props.onUnsavedStateChange?.(false)}>
          Marcar guardado
        </button>
      </div>
    );
  },
}));

const makePatient = (
  overrides: Partial<ClinicalDocumentsWorkspacePatientContract> = {}
): ClinicalDocumentsWorkspacePatientContract => ({
  patientName: 'Paciente Documentos',
  rut: '11.111.111-1',
  age: '40a',
  admissionDate: '2026-04-01',
  ...overrides,
});

describe('ClinicalDocumentsModal minimize workflow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    confirmMock.mockResolvedValue(true);
  });

  it('minimizes without deactivating workspace subscriptions/autosave and restores cleanly', () => {
    const onClose = vi.fn();
    render(
      <ClinicalDocumentsModal
        isOpen
        onClose={onClose}
        patient={makePatient()}
        currentDateString="2026-04-05"
        bedId="R1"
      />
    );

    const dialog = screen.getByTestId('clinical-documents-modal');
    expect(dialog).toBeVisible();
    expect(hasMinimizedForms()).toBe(false);

    fireEvent.click(screen.getByTestId('clinical-documents-minimize'));

    const dock = screen.getByTestId('clinical-documents-minimized-dock');
    expect(dock).toBeVisible();
    expect(dock).toHaveTextContent('Documentos clínicos');
    expect(dock).toHaveTextContent('Paciente Documentos');
    expect(hasMinimizedForms()).toBe(true);
    expect(getMinimizedFormCount()).toBe(1);

    // Workspace remains mounted and active so autosave & Firestore subscriptions stay alive.
    expect(screen.getByTestId('mock-clinical-documents-workspace')).toBeInTheDocument();
    expect(workspaceRenderSpy).toHaveBeenLastCalledWith({
      rut: '11.111.111-1',
      isActive: true,
      isMinimized: true,
    });

    fireEvent.click(within(dock).getByRole('button', { name: /Restaurar Documentos clínicos/i }));
    expect(screen.queryByTestId('clinical-documents-minimized-dock')).not.toBeInTheDocument();
    expect(hasMinimizedForms()).toBe(false);
    expect(workspaceRenderSpy).toHaveBeenLastCalledWith({
      rut: '11.111.111-1',
      isActive: true,
      isMinimized: false,
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('guards dirty close from dock with danger confirm and closes immediately when clean', async () => {
    const onClose = vi.fn();
    render(
      <ClinicalDocumentsModal
        isOpen
        onClose={onClose}
        patient={makePatient()}
        currentDateString="2026-04-05"
        bedId="R1"
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Marcar pendiente' }));
    fireEvent.click(screen.getByTestId('clinical-documents-minimize'));

    confirmMock.mockResolvedValueOnce(false);
    const dock = screen.getByTestId('clinical-documents-minimized-dock');
    fireEvent.click(within(dock).getByRole('button', { name: /Cerrar Documentos clínicos/i }));

    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({ variant: 'danger' }));
    expect(onClose).not.toHaveBeenCalled();
    // Restored so the clinician can see and save the pending document.
    expect(screen.queryByTestId('clinical-documents-minimized-dock')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Marcar guardado' }));
    fireEvent.click(screen.getByTestId('clinical-documents-minimize'));
    const cleanDock = screen.getByTestId('clinical-documents-minimized-dock');
    fireEvent.click(within(cleanDock).getByRole('button', { name: /Cerrar Documentos clínicos/i }));
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('restores automatically when switching patients or reopening after close', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <ClinicalDocumentsModal
        isOpen
        onClose={onClose}
        patient={makePatient({ rut: '11.111.111-1', patientName: 'Paciente A' })}
        currentDateString="2026-04-05"
        bedId="R1"
      />
    );

    fireEvent.click(screen.getByTestId('clinical-documents-minimize'));
    expect(screen.getByTestId('clinical-documents-minimized-dock')).toBeVisible();

    // Switching patient restores visibly instead of remaining minimized.
    rerender(
      <ClinicalDocumentsModal
        isOpen
        onClose={onClose}
        patient={makePatient({ rut: '22.222.222-2', patientName: 'Paciente B' })}
        currentDateString="2026-04-05"
        bedId="R2"
      />
    );
    expect(screen.queryByTestId('clinical-documents-minimized-dock')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('clinical-documents-minimize'));
    expect(screen.getByTestId('clinical-documents-minimized-dock')).toBeVisible();

    rerender(
      <ClinicalDocumentsModal
        isOpen={false}
        onClose={onClose}
        patient={makePatient({ rut: '22.222.222-2', patientName: 'Paciente B' })}
        currentDateString="2026-04-05"
        bedId="R2"
      />
    );
    expect(hasMinimizedForms()).toBe(false);

    rerender(
      <ClinicalDocumentsModal
        isOpen
        onClose={onClose}
        patient={makePatient({ rut: '22.222.222-2', patientName: 'Paciente B' })}
        currentDateString="2026-04-05"
        bedId="R2"
      />
    );
    expect(screen.queryByTestId('clinical-documents-minimized-dock')).not.toBeInTheDocument();
  });

  it('closes floating image editor controls when clinical documents are minimized', () => {
    const htmlWithImage =
      '<p>Hallazgo</p><img src="data:image/png;base64,iVBORw0KGgo=" alt="Adjunto" />';
    const { rerender } = render(
      <ClinicalDocumentsMinimizedContext.Provider value={false}>
        <ClinicalDocumentRichTextEditor
          sectionId="sec-1"
          sectionTitle="Evolución"
          value={htmlWithImage}
          onChange={vi.fn()}
        />
      </ClinicalDocumentsMinimizedContext.Provider>
    );

    const img = screen.getByAltText('Adjunto');
    fireEvent.click(img);
    expect(screen.getByTitle('Eliminar imagen')).toBeInTheDocument();

    rerender(
      <ClinicalDocumentsMinimizedContext.Provider value={true}>
        <ClinicalDocumentRichTextEditor
          sectionId="sec-1"
          sectionTitle="Evolución"
          value={htmlWithImage}
          onChange={vi.fn()}
        />
      </ClinicalDocumentsMinimizedContext.Provider>
    );
    expect(screen.queryByTitle('Eliminar imagen')).not.toBeInTheDocument();
  });
});
