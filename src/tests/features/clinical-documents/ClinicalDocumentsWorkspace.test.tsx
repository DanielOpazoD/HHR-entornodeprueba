// @vitest-environment jsdom
vi.mock(
  '@/features/clinical-documents/controllers/clinicalDocumentTemplateController',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('@/features/clinical-documents/controllers/clinicalDocumentTemplateController')
    >()),
    listActiveClinicalDocumentTemplates: vi.fn(),
  })
);
import { listActiveClinicalDocumentTemplates } from '@/features/clinical-documents/controllers/clinicalDocumentTemplateController';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';

import { httpsCallable } from 'firebase/functions';
import { generateClinicalDocumentPdfBlob } from '@/features/clinical-documents/services/clinicalDocumentPdfService';
import { ClinicalDocumentsWorkspace } from '@/features/clinical-documents/components/ClinicalDocumentsWorkspace';
import type {
  ClinicalDocumentRecord,
  ClinicalDocumentTemplate,
} from '@/domain/clinical-documents/entities';
import { buildDocument } from './useClinicalDocumentWorkspaceBootstrap.fixtures';
import * as clinicalDocumentUseCases from '@/features/clinical-documents/services/clinicalDocumentUseCases';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';
import { ClinicalDocumentRepository } from '@/services/repositories/ClinicalDocumentRepository';
import type { PatientData } from '@/types/domain/patient';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import { createAuthRender, createTestAuthValue } from '@/tests/support/authTestContext';
import type { UserRole } from '@/types/authRoleTypes';
import { createTestUIValue, createUIWrapper } from '@/tests/support/uiTestContext';

vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }));
vi.mock('@/features/clinical-documents/services/clinicalDocumentPdfService', () => ({
  generateClinicalDocumentPdfBlob: vi.fn(),
}));

const { openClinicalDocumentBrowserPrintPreview } = vi.hoisted(() => ({
  openClinicalDocumentBrowserPrintPreview: vi.fn(async () => true),
}));

const authState = {
  currentUser: { uid: 'u1', email: 'doctor@test.com', displayName: 'Doctor Test' },
  role: 'doctor_urgency' as UserRole,
};

vi.unmock('@/context/AuthContext');

const notificationApi = {
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  confirm: vi.fn().mockResolvedValue(true),
};

const render = createAuthRender(
  () => createTestAuthValue(authState),
  createUIWrapper(createTestUIValue(notificationApi))
);

vi.mock('@/constants/firestorePaths', async importOriginal => {
  const actual = await importOriginal<typeof import('@/constants/firestorePaths')>();
  return {
    ...actual,
    getActiveHospitalId: () => 'hhr',
  };
});

vi.mock('@/features/clinical-documents/services/clinicalDocumentBrowserPrintService', () => ({
  openClinicalDocumentBrowserPrintPreview,
}));

const clinicalDocument = buildDocument();

clinicalDocument.sections = clinicalDocument.sections.map(section => ({
  ...section,
  content: `${section.title} completo`,
}));

const workspacePatient: PatientData = {
  bedId: 'R1',
  isBlocked: false,
  bedMode: 'Cama',
  hasCompanionCrib: false,
  patientName: 'Paciente Test',
  rut: '11.111.111-1',
  age: '40a',
  birthDate: '1986-01-01',
  pathology: 'Diagnostico de prueba',
  specialty: Specialty.MEDICINA,
  status: PatientStatus.ESTABLE,
  admissionDate: '2026-03-06',
  hasWristband: false,
  devices: [],
  surgicalComplication: false,
  isUPC: false,
};

const activeTemplate: ClinicalDocumentTemplate = {
  id: 'epicrisis',
  name: 'Epicrisis',
  title: 'Epicrisis médica',
  version: 1,
  patientFields: [],
  sections: [],
  allowCustomTitle: false,
  allowAddSection: false,
  allowClinicalUpdateSections: false,
  status: 'active',
  documentType: 'epicrisis',
  defaultPatientInfoTitle: 'Información del Paciente',
  defaultFooterMedicoLabel: 'Médico',
  defaultFooterEspecialidadLabel: 'Especialidad',
};

const secondaryTemplate: ClinicalDocumentTemplate = {
  id: 'evolucion',
  name: 'Evolución',
  title: 'Evolución médica',
  version: 1,
  patientFields: [],
  sections: [],
  allowCustomTitle: false,
  allowAddSection: false,
  allowClinicalUpdateSections: false,
  status: 'active',
  documentType: 'evolucion',
  defaultPatientInfoTitle: 'Información del Paciente',
  defaultFooterMedicoLabel: 'Médico',
  defaultFooterEspecialidadLabel: 'Especialidad',
};

vi.mock('@/services/repositories/ClinicalDocumentRepository', () => ({
  ClinicalDocumentRepository: {
    subscribeByEpisode: vi.fn(),
    subscribeByEpisodeKeys: vi.fn(),
  },
}));

vi.mock('@/features/clinical-documents/services/clinicalDocumentUseCases', async () => {
  const actual = await vi.importActual<
    typeof import('@/features/clinical-documents/services/clinicalDocumentUseCases')
  >('@/features/clinical-documents/services/clinicalDocumentUseCases');
  return {
    ...actual,
    executeCreateClinicalDocumentDraft: vi.fn(),
    executePersistClinicalDocumentDraft: vi.fn(),
    executeDeleteClinicalDocument: vi.fn(),
  };
});

describe('ClinicalDocumentsWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    openClinicalDocumentBrowserPrintPreview.mockReset();
    openClinicalDocumentBrowserPrintPreview.mockResolvedValue(true);
    Object.defineProperty(globalThis.document, 'execCommand', {
      value: vi.fn(() => true),
      configurable: true,
    });
    authState.currentUser = { uid: 'u1', email: 'doctor@test.com', displayName: 'Doctor Test' };
    authState.role = 'doctor_urgency';

    vi.mocked(listActiveClinicalDocumentTemplates).mockReturnValue([
      activeTemplate,
      secondaryTemplate,
    ]);

    vi.mocked(ClinicalDocumentRepository.subscribeByEpisode).mockImplementation(
      (_episodeKey, callback) => {
        callback([clinicalDocument]);
        return vi.fn();
      }
    );
    vi.mocked(ClinicalDocumentRepository.subscribeByEpisodeKeys).mockImplementation(
      (_episodeKeys, callback) => {
        callback([clinicalDocument]);
        return vi.fn();
      }
    );

    const createDraftResult: ApplicationOutcome<ClinicalDocumentRecord | null> = {
      status: 'success',
      data: { ...clinicalDocument, id: 'new-doc' },
      issues: [],
    };
    vi.mocked(clinicalDocumentUseCases.executeCreateClinicalDocumentDraft).mockResolvedValue(
      createDraftResult
    );
    const persistDraftResult: ApplicationOutcome<ClinicalDocumentRecord | null> = {
      status: 'success',
      data: clinicalDocument,
      issues: [],
    };
    vi.mocked(clinicalDocumentUseCases.executePersistClinicalDocumentDraft).mockResolvedValue(
      persistDraftResult
    );
    const deleteResult: ApplicationOutcome<null> = {
      status: 'success',
      data: null,
      issues: [],
    };
    vi.mocked(clinicalDocumentUseCases.executeDeleteClinicalDocument).mockResolvedValue(
      deleteResult
    );
  });

  it('removes only the selected annex and lets the clinician add a fresh one', async () => {
    vi.mocked(clinicalDocumentUseCases.executePersistClinicalDocumentDraft).mockImplementation(
      async record => ({ status: 'success', data: record, issues: [] })
    );
    render(
      <ClinicalDocumentsWorkspace
        patient={workspacePatient}
        currentDateString="2026-03-06"
        bedId="R1"
      />
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Agregar anexo' }));
    expect(screen.getByRole('button', { name: 'Ver anexo' })).toBeVisible();
    const annex = screen.getByRole('textbox', { name: /contenido anexo del documento/i });
    annex.innerHTML = 'Texto del anexo';
    fireEvent.input(annex);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Incluir al imprimir' }));
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar anexo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sí, eliminar' }));

    expect(screen.queryByText('Anexo del documento')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /contenido antecedentes/i })).toHaveTextContent(
      'Antecedentes completo'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Agregar anexo' }));
    expect(screen.getByRole('checkbox', { name: 'Incluir al imprimir' })).toBeChecked();
    expect(
      screen.getByRole('textbox', { name: /contenido anexo del documento/i })
    ).not.toHaveTextContent('Texto del anexo');
  });

  it('renders the real shell and wires create/print through use-case boundaries', async () => {
    render(
      <ClinicalDocumentsWorkspace
        patient={workspacePatient}
        currentDateString="2026-03-06"
        bedId="R1"
      />
    );

    await waitFor(() => {
      expect(screen.getByDisplayValue('Doctor Test')).toBeInTheDocument();
    });

    expect(
      screen.queryByText(/actas de farmacia|acta de devolución|acta de entrega/i)
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/egreso estadístico|diagnóstico principal .CIE-10/i)
    ).not.toBeInTheDocument();

    const antecedentesEditor = screen.getByRole('textbox', { name: /contenido antecedentes/i });
    antecedentesEditor.innerHTML = 'Antecedentes actualizados';
    fireEvent.input(antecedentesEditor);
    fireEvent.click(screen.getByRole('button', { name: /^crear documento$/i }));

    await waitFor(() => {
      expect(clinicalDocumentUseCases.executeCreateClinicalDocumentDraft).toHaveBeenCalled();
    });

    fireEvent.click(screen.getAllByRole('button', { name: /epicrisis/i })[0]);
    fireEvent.click(screen.getByRole('button', { name: /pdf/i }));

    await waitFor(() => {
      expect(openClinicalDocumentBrowserPrintPreview).toHaveBeenCalled();
      expect(httpsCallable).not.toHaveBeenCalled();
      expect(generateClinicalDocumentPdfBlob).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: /drive/i })).not.toBeInTheDocument();
      expect(notificationApi.info).not.toHaveBeenCalled();
    });
  });

  it('wires specialist author delete from the workspace model into the sidebar action', async () => {
    authState.role = 'doctor_specialist';
    const authoredDocument: ClinicalDocumentRecord = {
      ...clinicalDocument,
      title: 'Evolución médica 25/05/2026',
      isActiveEpisodeDocument: true,
      isLocked: false,
      audit: {
        ...clinicalDocument.audit,
        createdBy: {
          uid: 'u1',
          email: 'doctor@test.com',
          displayName: 'Doctor Test',
          role: 'doctor_specialist',
        },
      },
    };
    vi.mocked(ClinicalDocumentRepository.subscribeByEpisode).mockImplementation(
      (_episodeKey, callback) => {
        callback([authoredDocument]);
        return vi.fn();
      }
    );
    vi.mocked(ClinicalDocumentRepository.subscribeByEpisodeKeys).mockImplementation(
      (_episodeKeys, callback) => {
        callback([authoredDocument]);
        return vi.fn();
      }
    );

    render(
      <ClinicalDocumentsWorkspace
        patient={workspacePatient}
        currentDateString="2026-03-06"
        bedId="R1"
      />
    );

    await waitFor(() => {
      expect(screen.getAllByText('Evolución médica 25/05/2026')).toHaveLength(2);
    });

    fireEvent.click(screen.getByTitle(/eliminar documento/i));

    await waitFor(() => {
      expect(clinicalDocumentUseCases.executeDeleteClinicalDocument).toHaveBeenCalledWith(
        authoredDocument.id,
        'hhr',
        expect.objectContaining({ templateId: authoredDocument.templateId })
      );
    });
  });

  it('hides the sidebar and increases the sheet zoom for editing', async () => {
    render(
      <ClinicalDocumentsWorkspace
        patient={workspacePatient}
        currentDateString="2026-03-06"
        bedId="R1"
      />
    );

    await waitFor(() => {
      expect(screen.getByText(/tipo de documento/i)).toBeInTheDocument();
    });
    expect(Number(screen.getByTestId('clinical-document-sheet-zoom-layer').style.zoom)).toBe(1.1);

    fireEvent.click(screen.getByRole('button', { name: /ocultar panel lateral/i }));

    expect(screen.queryByText(/tipo de documento/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /mostrar panel lateral/i })).toBeInTheDocument();
    expect(Number(screen.getByTestId('clinical-document-sheet-zoom-layer').style.zoom)).toBe(1.3);

    fireEvent.click(screen.getByRole('button', { name: /mostrar panel lateral/i }));

    expect(screen.getByText(/tipo de documento/i)).toBeInTheDocument();
    expect(Number(screen.getByTestId('clinical-document-sheet-zoom-layer').style.zoom)).toBe(1.1);
  });

  it('allows hiding and restoring sections on the real shell boundary', async () => {
    render(
      <ClinicalDocumentsWorkspace
        patient={workspacePatient}
        currentDateString="2026-03-06"
        bedId="R1"
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Antecedentes' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Antecedentes' }));
    fireEvent.click(screen.getByRole('button', { name: /eliminar sección antecedentes/i }));
    expect(
      screen.getByRole('button', { name: /restaurar sección: antecedentes/i })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /restaurar sección: antecedentes/i }));
    expect(
      screen.getByRole('button', { name: /eliminar sección antecedentes/i })
    ).toBeInTheDocument();
  });

  it('closes advanced formatting on double click outside editable fields', async () => {
    render(
      <ClinicalDocumentsWorkspace
        patient={workspacePatient}
        currentDateString="2026-03-06"
        bedId="R1"
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Formato' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Formato' }));
    expect(screen.getByText('Formato de texto')).toBeInTheDocument();

    fireEvent.doubleClick(screen.getByTestId('clinical-documents-workspace'));

    await waitFor(() => {
      expect(screen.queryByText('Formato de texto')).not.toBeInTheDocument();
    });
  });
});
