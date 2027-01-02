// @vitest-environment jsdom
import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createClinicalDocumentDraft } from '@/features/clinical-documents/domain/factories';
import type { ClinicalDocumentRecord } from '@/domain/clinical-documents/entities';
import { useClinicalDocumentWorkspaceExportActions } from '@/features/clinical-documents/hooks/useClinicalDocumentWorkspaceExportActions';
import { httpsCallable } from 'firebase/functions';
import { generateClinicalDocumentPdfBlob } from '@/features/clinical-documents/services/clinicalDocumentPdfService';
import * as browserPrintService from '@/features/clinical-documents/services/clinicalDocumentBrowserPrintService';
import * as criticalClinicalActionRecorder from '@/services/observability/criticalClinicalActionRecorder';
import { createAuditRenderHook, createTestAuditValue } from '@/tests/support/auditTestContext';

vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }));
vi.mock('@/features/clinical-documents/services/clinicalDocumentPdfService', () => ({
  generateClinicalDocumentPdfBlob: vi.fn(),
}));

const recordCriticalClinicalAction = vi.hoisted(() => vi.fn());
const logEvent = vi.hoisted(() => vi.fn());

vi.mock('@/features/clinical-documents/services/clinicalDocumentBrowserPrintService', async () => {
  const actual = await vi.importActual<
    typeof import('@/features/clinical-documents/services/clinicalDocumentBrowserPrintService')
  >('@/features/clinical-documents/services/clinicalDocumentBrowserPrintService');
  return {
    ...actual,
    openClinicalDocumentBrowserPrintPreview: vi.fn(),
  };
});

vi.unmock('@/context/AuditContext');
const renderHook = createAuditRenderHook(createTestAuditValue({ logEvent }));

const buildRecord = (): ClinicalDocumentRecord =>
  createClinicalDocumentDraft({
    templateId: 'epicrisis',
    hospitalId: 'hhr',
    actor: {
      uid: 'u1',
      email: 'doctor@test.com',
      displayName: 'Doctor Test',
      role: 'doctor_urgency',
    },
    episode: {
      patientRut: '11.111.111-1',
      patientName: 'Paciente Test',
      episodeKey: '11.111.111-1__2026-03-06',
      admissionDate: '2026-03-06',
      sourceDailyRecordDate: '2026-03-06',
      sourceBedId: 'R1',
      specialty: 'Medicina',
    },
    patientFieldValues: {
      nombre: 'Paciente Test',
      rut: '11.111.111-1',
      edad: '40a',
      fecnac: '1986-01-01',
      fing: '2026-03-06',
      finf: '2026-03-06',
      hinf: '10:30',
    },
    medico: 'Doctor Test',
    especialidad: 'Medicina',
  });

describe('useClinicalDocumentWorkspaceExportActions', () => {
  const notify = {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(criticalClinicalActionRecorder, 'recordCriticalClinicalAction').mockImplementation(
      recordCriticalClinicalAction
    );
    vi.mocked(browserPrintService.openClinicalDocumentBrowserPrintPreview).mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('warns when print preview cannot be prepared', async () => {
    vi.mocked(browserPrintService.openClinicalDocumentBrowserPrintPreview).mockResolvedValue(false);
    const document = buildRecord();

    const { result } = renderHook(() =>
      useClinicalDocumentWorkspaceExportActions({
        selectedDocument: document,
        notify,
      })
    );

    await act(async () => {
      await result.current.handlePrint();
    });

    expect(notify.warning).toHaveBeenCalledWith(
      'No se pudo imprimir el documento',
      'Recarga la página e inténtalo nuevamente.'
    );
    expect(recordCriticalClinicalAction).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'clinical_document_print_preview_opened',
        outcome: 'failed',
        exportType: 'print',
        issues: ['No se pudo preparar la impresión del documento clínico.'],
      })
    );
    expect(httpsCallable).not.toHaveBeenCalled();
    expect(generateClinicalDocumentPdfBlob).not.toHaveBeenCalled();
  });

  it('opens print preview and audits it without generating or uploading a PDF', async () => {
    const document = buildRecord();

    const { result } = renderHook(() =>
      useClinicalDocumentWorkspaceExportActions({
        selectedDocument: document,
        notify,
      })
    );

    await act(async () => {
      await result.current.handlePrint();
    });

    expect(browserPrintService.openClinicalDocumentBrowserPrintPreview).toHaveBeenCalledWith(
      document.title,
      document.documentType,
      {
        annexMode: 'include',
        includePatientSignature: true,
      }
    );
    expect(recordCriticalClinicalAction).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'clinical_document_print_preview_opened',
        outcome: 'success',
        exportType: 'print',
      })
    );
    expect(logEvent).toHaveBeenCalledWith(
      'CLINICAL_DOCUMENT_PRINTED',
      'clinicalDocument',
      document.id,
      expect.objectContaining({
        templateId: 'epicrisis',
        patientName: 'Paciente Test',
        exportType: 'print',
        annexMode: 'include',
      }),
      '11.111.111-1',
      '2026-03-06'
    );
    expect(httpsCallable).not.toHaveBeenCalled();
    expect(generateClinicalDocumentPdfBlob).not.toHaveBeenCalled();
    expect(notify.success).not.toHaveBeenCalled();
  });

  it('excludes the annex from global print when the selector is off', async () => {
    const document = buildRecord();
    document.annexContent = '<p>Anexo</p>';
    document.annexIncludedInPrint = false;

    const { result } = renderHook(() =>
      useClinicalDocumentWorkspaceExportActions({
        selectedDocument: document,
        notify,
      })
    );

    await act(async () => {
      await result.current.handlePrint();
    });

    expect(browserPrintService.openClinicalDocumentBrowserPrintPreview).toHaveBeenCalledWith(
      document.title,
      document.documentType,
      {
        annexMode: 'exclude',
        includePatientSignature: true,
      }
    );
    expect(httpsCallable).not.toHaveBeenCalled();
    expect(generateClinicalDocumentPdfBlob).not.toHaveBeenCalled();
  });

  it('prints only the annex on demand', async () => {
    const document = buildRecord();
    document.annexContent = '<p>Anexo</p>';

    const { result } = renderHook(() =>
      useClinicalDocumentWorkspaceExportActions({
        selectedDocument: document,
        notify,
      })
    );

    await act(async () => {
      await result.current.handlePrintAnnex();
    });

    expect(browserPrintService.openClinicalDocumentBrowserPrintPreview).toHaveBeenCalledWith(
      expect.stringContaining('Anexo del documento'),
      document.documentType,
      {
        annexMode: 'annex_only',
        includePatientSignature: true,
      }
    );
    expect(httpsCallable).not.toHaveBeenCalled();
    expect(generateClinicalDocumentPdfBlob).not.toHaveBeenCalled();
  });
});
