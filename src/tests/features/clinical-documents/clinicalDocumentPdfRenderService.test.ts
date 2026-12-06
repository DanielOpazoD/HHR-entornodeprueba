// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const callableMock = vi.fn();
const buildHtmlMock = vi.fn();
const getFunctionsMock = vi.fn();

vi.mock('@/services/firebase-runtime/functionsRuntime', () => ({
  defaultFunctionsRuntime: {
    getFunctions: (...args: unknown[]) => getFunctionsMock(...args),
  },
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: vi.fn(() => callableMock),
}));

vi.mock('@/features/clinical-documents/services/clinicalDocumentPrintHtmlBuilder', () => ({
  buildClinicalDocumentPrintHtml: buildHtmlMock,
}));

vi.mock('@/features/clinical-documents/services/clinicalDocumentLoggers', () => ({
  clinicalDocumentPdfRenderLogger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

describe('clinicalDocumentPdfRenderService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getFunctionsMock.mockResolvedValue({});
    buildHtmlMock.mockResolvedValue('<div id="clinical-document-sheet">Hoja</div>');
    callableMock.mockResolvedValue({
      data: {
        contentBase64: 'UERG',
        mimeType: 'application/pdf',
      },
    });
  });

  it('returns null when printable html is unavailable', async () => {
    buildHtmlMock.mockResolvedValue(null);
    const { generateClinicalDocumentPrintStyledPdfBlob } =
      await import('@/features/clinical-documents/services/clinicalDocumentPdfRenderService');

    await expect(generateClinicalDocumentPrintStyledPdfBlob()).resolves.toBeNull();
  });

  it('uses backend rendering when the cloud renderer succeeds', async () => {
    const { generateClinicalDocumentPrintStyledPdfBlob } =
      await import('@/features/clinical-documents/services/clinicalDocumentPdfRenderService');

    const result = await generateClinicalDocumentPrintStyledPdfBlob();

    expect(callableMock).toHaveBeenCalledWith({
      html: '<div id="clinical-document-sheet">Hoja</div>',
    });
    expect(result).toBeInstanceOf(Blob);
    expect(result?.type).toBe('application/pdf');
  });

  it('forwards patient signature visibility to printable html generation', async () => {
    const { generateClinicalDocumentPrintStyledPdfBlob } =
      await import('@/features/clinical-documents/services/clinicalDocumentPdfRenderService');

    await generateClinicalDocumentPrintStyledPdfBlob({
      documentType: 'epicrisis',
      title: 'Epicrisis médica',
      includePatientSignature: false,
    } as never);

    expect(buildHtmlMock).toHaveBeenCalledWith(
      expect.objectContaining({
        includePatientSignature: false,
      })
    );
  });

  it('returns null so callers fall back to structured PDF when backend rendering fails', async () => {
    callableMock.mockRejectedValueOnce(new Error('backend unavailable'));
    const { generateClinicalDocumentPrintStyledPdfBlob } =
      await import('@/features/clinical-documents/services/clinicalDocumentPdfRenderService');

    const result = await generateClinicalDocumentPrintStyledPdfBlob();

    expect(result).toBeNull();
  });

  it('returns null when backend returns a malformed payload', async () => {
    callableMock.mockResolvedValueOnce({
      data: {
        mimeType: 'application/pdf',
      },
    });
    const { generateClinicalDocumentPrintStyledPdfBlob } =
      await import('@/features/clinical-documents/services/clinicalDocumentPdfRenderService');

    const result = await generateClinicalDocumentPrintStyledPdfBlob();

    expect(result).toBeNull();
  });

  it('supports injected functions runtimes for backend rendering', async () => {
    const { createClinicalDocumentPdfRenderService } =
      await import('@/features/clinical-documents/services/clinicalDocumentPdfRenderService');

    const service = createClinicalDocumentPdfRenderService({
      getFunctions: vi.fn().mockResolvedValue({ custom: true } as never),
    });

    await service.generateClinicalDocumentPrintStyledPdfBlob();

    expect(getFunctionsMock).not.toHaveBeenCalled();
    expect(callableMock).toHaveBeenCalledWith({
      html: '<div id="clinical-document-sheet">Hoja</div>',
    });
  });

  it('prefers the Santiago Gen 2 renderer in hhr-pruebas when regional runtime is available', async () => {
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'hhr-pruebas');
    const { httpsCallable } = await import('firebase/functions');
    const { createClinicalDocumentPdfRenderService } =
      await import('@/features/clinical-documents/services/clinicalDocumentPdfRenderService');
    const getRegionalFunctions = vi
      .fn()
      .mockResolvedValue({ region: 'southamerica-west1' } as never);
    const service = createClinicalDocumentPdfRenderService({
      getFunctions: vi.fn().mockResolvedValue({ region: 'us-central1' } as never),
      getRegionalFunctions,
    });

    await service.generateClinicalDocumentPrintStyledPdfBlob();

    expect(getRegionalFunctions).toHaveBeenCalledWith('southamerica-west1');
    expect(httpsCallable).toHaveBeenCalledWith(
      { region: 'southamerica-west1' },
      'renderClinicalDocumentPdfFromHtmlSantiago'
    );
    vi.unstubAllEnvs();
  });
});
