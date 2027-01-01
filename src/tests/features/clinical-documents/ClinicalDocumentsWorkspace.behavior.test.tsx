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
import { act, fireEvent, screen, waitFor } from '@testing-library/react';

import { buildClinicalDocumentPrintHtml } from '@/features/clinical-documents/services/clinicalDocumentPrintHtmlBuilder';
import * as compatibility from '@/domain/clinical-documents/compatibility';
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
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';

// Remote sync off for this file through the real runtime switch, not a module double.
setFirestoreEnabled(false);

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

describe('ClinicalDocumentsWorkspace behavior', () => {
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

  it('distinguishes a pending read, denied access, retry and a confirmed empty episode', async () => {
    const subscribe = vi.mocked(ClinicalDocumentRepository.subscribeByEpisodeKeys);
    subscribe.mockImplementation(() => () => {});
    render(
      <ClinicalDocumentsWorkspace
        patient={workspacePatient}
        currentDateString="2026-03-06"
        bedId="R1"
      />
    );
    const emptyText = /No hay documentos clínicos para este episodio/i;
    expect(screen.getByText(/Cargando documentos del episodio/)).toBeInTheDocument();
    const first = subscribe.mock.calls.at(-1)!;
    act(() => first[1]([], false));
    expect(screen.queryByText(emptyText)).toBeNull();
    act(() => first[3]?.(Object.assign(new Error('synthetic'), { code: 'permission-denied' })));
    expect(screen.getByText(/No se pudieron actualizar los documentos/)).toBeInTheDocument();
    expect(screen.queryByText(emptyText)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    const retry = subscribe.mock.calls.at(-1)!;
    expect(retry).not.toBe(first);
    act(() => retry[1]([], true));
    expect(screen.getByText(emptyText)).toBeInTheDocument();
    act(() => retry[1]([], false));
    expect(screen.queryByText(emptyText)).toBeNull();
    expect(screen.getByText(/Cargando documentos del episodio/)).toBeInTheDocument();
  });

  it('renders read-only sheet actions for nurse role', async () => {
    authState.currentUser = { uid: 'n1', email: 'nurse@test.com', displayName: 'Nurse Test' };
    authState.role = 'nurse_hospital';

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

    expect(screen.queryByRole('button', { name: /guardar/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /drive/i })).not.toBeInTheDocument();
  });

  it('opens a legacy epicrisis, edits a copy and prints the restored fields and current text', async () => {
    const { ClinicalDocumentRepository: localRepository } = await vi.importActual<
      typeof import('@/services/repositories/ClinicalDocumentRepository')
    >('@/services/repositories/ClinicalDocumentRepository');
    const legacy = { ...clinicalDocument, patientInfoTitle: '', footerMedicoLabel: '' };
    const stored = JSON.stringify({ hhr: { [legacy.id]: legacy } });
    const storageKey = 'hhr_clinical_documents_local_v1';
    localStorage.setItem(storageKey, stored);
    vi.mocked(ClinicalDocumentRepository.subscribeByEpisodeKeys).mockImplementation(
      localRepository.subscribeByEpisodeKeys
    );
    const hydrate = vi.spyOn(compatibility, 'hydrateClinicalDocumentRecord');
    const fetchAsset = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 404 }));
    try {
      render(
        <ClinicalDocumentsWorkspace
          patient={workspacePatient}
          currentDateString="2026-03-06"
          bedId="R1"
        />
      );
      const editor = await screen.findByRole('textbox', { name: /contenido antecedentes/i });
      expect(editor).toHaveTextContent('Antecedentes completo');
      expect(hydrate).toHaveBeenCalledTimes(1);
      editor.innerHTML = 'Antecedente sintético actualizado';
      fireEvent.input(editor);
      const html = await buildClinicalDocumentPrintHtml();
      expect(html).toContain('Antecedente sintético actualizado');
      expect(html).toContain('Información del Paciente');
      expect(html).toContain('Médico');
      expect(localStorage.getItem(storageKey)).toBe(stored);
    } finally {
      hydrate.mockRestore();
      fetchAsset.mockRestore();
      localStorage.removeItem(storageKey);
    }
  });

  it('blocks editing for non-admin users when the episode is closed', async () => {
    authState.currentUser = {
      uid: 's1',
      email: 'specialist@test.com',
      displayName: 'Specialist Test',
    };
    authState.role = 'doctor_specialist';

    render(
      <ClinicalDocumentsWorkspace
        patient={{
          ...workspacePatient,
          dischargeDate: '2026-03-08',
          episodeClosureKind: 'discharge',
        }}
        currentDateString="2026-03-06"
        bedId="R1"
      />
    );

    await waitFor(() => {
      expect(screen.getByText(/episodio cerrado por alta/i)).toBeInTheDocument();
    });

    expect(screen.getByRole('button', { name: /^crear documento$/i })).toBeDisabled();
    expect(screen.queryByTitle(/eliminar documento/i)).not.toBeInTheDocument();
  });

  it('keeps admin editing enabled on closed episodes', async () => {
    authState.currentUser = { uid: 'a1', email: 'admin@test.com', displayName: 'Admin Test' };
    authState.role = 'admin';

    render(
      <ClinicalDocumentsWorkspace
        patient={{
          ...workspacePatient,
          transferDate: '2026-03-08',
          episodeClosureKind: 'transfer',
        }}
        currentDateString="2026-03-06"
        bedId="R1"
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^crear documento$/i })).toBeEnabled();
    });

    expect(screen.queryByText(/episodio cerrado/i)).not.toBeInTheDocument();
    expect(screen.getByTitle(/eliminar documento/i)).toBeInTheDocument();
  });

  it('updates the open document to the newly selected template type', async () => {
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

    fireEvent.change(screen.getByRole('combobox', { name: /tipo de documento/i }), {
      target: { value: 'evolucion' },
    });

    await waitFor(() => {
      expect(screen.getAllByText(/evoluci[oó]n/i).length).toBeGreaterThan(0);
    });
  });

  it('keeps the current draft visible when a stale remote subscription arrives over local changes', async () => {
    let subscriptionCallback: ((docs: ClinicalDocumentRecord[]) => void) | null = null;
    vi.mocked(ClinicalDocumentRepository.subscribeByEpisodeKeys).mockImplementation(
      (_episodeKeys, callback) => {
        subscriptionCallback = callback;
        callback([clinicalDocument]);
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
      expect(screen.getByDisplayValue('Doctor Test')).toBeInTheDocument();
    });

    const antecedentesEditor = screen.getByRole('textbox', { name: /contenido antecedentes/i });
    const workspace = screen.getByTestId('clinical-documents-workspace');
    expect(workspace).not.toHaveAttribute('data-unsaved-changes');
    antecedentesEditor.innerHTML = 'Cambio local sin guardar';
    fireEvent.input(antecedentesEditor);
    expect(workspace).toHaveAttribute('data-unsaved-changes', 'true');

    expect(subscriptionCallback).toBeTruthy();
    await act(async () => {
      subscriptionCallback?.([
        {
          ...clinicalDocument,
          audit: {
            ...clinicalDocument.audit,
            updatedAt: '2026-03-06T12:00:00.000Z',
          },
          sections: clinicalDocument.sections.map(section =>
            section.id === 'antecedentes'
              ? { ...section, content: 'Cambio remoto pendiente' }
              : section
          ),
        },
      ]);
    });

    await waitFor(() => {
      expect(screen.getByText('Cambio local sin guardar')).toBeInTheDocument();
      expect(screen.queryByText(/actualización remota pendiente/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /recargar remoto/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /descartar local/i })).not.toBeInTheDocument();
    });
  });

  it('preserves local text until the user explicitly loads the incoming version', async () => {
    let subscriptionCallback: ((docs: ClinicalDocumentRecord[]) => void) | null = null;
    vi.mocked(ClinicalDocumentRepository.subscribeByEpisodeKeys).mockImplementation(
      (_episodeKeys, callback) => {
        subscriptionCallback = callback;
        callback([clinicalDocument]);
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
      expect(screen.getByDisplayValue('Doctor Test')).toBeInTheDocument();
    });

    const antecedentesEditor = screen.getByRole('textbox', { name: /contenido antecedentes/i });
    antecedentesEditor.innerHTML = 'Cambio local temporal';
    fireEvent.input(antecedentesEditor);

    await act(async () => {
      subscriptionCallback?.([
        {
          ...clinicalDocument,
          audit: {
            ...clinicalDocument.audit,
            updatedAt: new Date(
              Date.parse(clinicalDocument.audit.updatedAt) + 60_000
            ).toISOString(),
          },
          sections: clinicalDocument.sections.map(section =>
            section.id === 'antecedentes'
              ? { ...section, content: 'Cambio remoto definitivo' }
              : section
          ),
        },
      ]);
    });

    await waitFor(() => {
      expect(screen.getByText('Cambio local temporal')).toBeInTheDocument();
      expect(screen.queryByText(/actualización remota pendiente/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /recargar remoto/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /descartar local/i })).not.toBeInTheDocument();
      expect(screen.queryByText('Cambio remoto definitivo')).not.toBeInTheDocument();
    });
    expect(screen.getByText('Autoguardado en pausa')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Mantener mis cambios' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cargar versión remota' }));
    expect(await screen.findByText('Cambio remoto definitivo')).toBeVisible();
    expect(screen.queryByText('Autoguardado en pausa')).toBeNull();
    expect(screen.getByTestId('clinical-documents-workspace')).not.toHaveAttribute(
      'data-unsaved-changes'
    );
  });

  it('transitions stalled unconfirmed initial reads to error with retry instead of loading forever, and keeps loaded docs ready during local write echoes', async () => {
    vi.useFakeTimers();
    try {
      const subscribe = vi.mocked(ClinicalDocumentRepository.subscribeByEpisodeKeys);
      let emitSnapshot: ((docs: ClinicalDocumentRecord[], confirmed?: boolean) => void) | undefined;
      subscribe.mockImplementation((_keys, callback) => {
        emitSnapshot = callback;
        return () => {};
      });

      render(
        <ClinicalDocumentsWorkspace
          patient={workspacePatient}
          currentDateString="2026-03-06"
          bedId="R1"
        />
      );

      expect(screen.getByText(/Cargando documentos del episodio/)).toBeInTheDocument();
      act(() => {
        emitSnapshot?.([], false);
      });
      act(() => {
        vi.advanceTimersByTime(10_100);
      });

      expect(screen.getByText(/No se pudieron actualizar los documentos/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));

      act(() => {
        emitSnapshot?.([clinicalDocument], true);
      });
      expect(screen.queryByText(/Cargando documentos del episodio/)).toBeNull();

      // Local autosave write echo (`hasPendingWrites: true` -> confirmed=false) must not flash loading.
      act(() => {
        emitSnapshot?.([clinicalDocument], false);
      });
      expect(screen.queryByText(/Cargando documentos del episodio/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('hides Lab and MMRAD external insert dialogs for Pasaporte patients while keeping them for valid Chilean RUTs', async () => {
    const passportDocument: ClinicalDocumentRecord = {
      ...clinicalDocument,
      id: 'doc-passport-1',
      patientRut: 'C6XXXVHG5',
      episodeKey: 'C6XXXVHG5__2026-12-06',
    };
    vi.mocked(ClinicalDocumentRepository.subscribeByEpisodeKeys).mockImplementation(
      (_keys, callback) => {
        callback([passportDocument], true);
        return () => {};
      }
    );

    const { rerender } = render(
      <ClinicalDocumentsWorkspace
        patient={{
          ...workspacePatient,
          patientName: 'Van Ackern Ulrich',
          rut: 'C6XXXVHG5',
          documentType: 'Pasaporte',
          admissionDate: '2026-12-06',
        }}
        currentDateString="2026-12-09"
        bedId="R3"
      />
    );

    await waitFor(() => {
      expect(screen.getByDisplayValue('Doctor Test')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /Insertar contenido/i })).toBeNull();

    vi.mocked(ClinicalDocumentRepository.subscribeByEpisodeKeys).mockImplementation(
      (_keys, callback) => {
        callback([clinicalDocument], true);
        return () => {};
      }
    );
    rerender(
      <ClinicalDocumentsWorkspace
        patient={{
          ...workspacePatient,
          rut: '11.111.111-1',
          documentType: 'RUT',
        }}
        currentDateString="2026-03-06"
        bedId="R1"
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Insertar contenido/i })).toBeInTheDocument();
    });
  });
});
