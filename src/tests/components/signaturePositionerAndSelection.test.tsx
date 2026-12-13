// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PdfSignaturePositionerModal from '@/components/shared/PdfSignaturePositionerModal';
import { useDocumentSignatureSelection } from '@/hooks/useDocumentSignatureSelection';
import { useImagingLogic } from '@/features/census/components/imaging-request/useImagingLogic';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { normalizeSignatureImageToPngBytes } from '@/utils/signatureImageUtils';
import type { PatientData } from '@/types/domain/patient';

const loadUserSignature = vi.hoisted(() => vi.fn());
const loadPdfJsTextRuntime = vi.hoisted(() => vi.fn());

vi.mock('@/services/user-profile/userSignatureService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/user-profile/userSignatureService')>()),
  userSignatureService: { load: loadUserSignature, save: vi.fn(), remove: vi.fn() },
}));
vi.mock('@/services/pdf/pdfJsTextRuntime', () => ({
  loadPdfJsTextRuntime,
}));
vi.mock('@/hooks/useScrollLock', () => ({ useScrollLock: () => {}, default: () => {} }));

describe('PR 2 signature selection, PDF positioner, imaging marks & image utils', () => {
  const createObjectURL = vi.fn();
  const revokeObjectURL = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    let seq = 0;
    createObjectURL.mockImplementation(() => `blob:test-${++seq}`);
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('respects defaultInclude, retries failed Storage reads, guards resolvePdfAssets, and revokes local URLs on session change', async () => {
    loadUserSignature
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(null)
      .mockResolvedValue(new Blob(['sig'], { type: 'image/png' }));

    const { result } = renderHook(
      ({ defaultInclude, scopeKey }) =>
        useDocumentSignatureSelection('u1', { defaultInclude, scopeKey }),
      { initialProps: { defaultInclude: true, scopeKey: 'doc-1' } }
    );

    await waitFor(() => expect(result.current.signature.failed).toBe(true));
    await expect(result.current.resolvePdfAssets()).rejects.toThrow('Revisa la firma');

    act(() => {
      result.current.signature.retry();
    });
    await waitFor(() => expect(result.current.signature.url).toBe('blob:test-1'));

    const localFile = new File(['local-png'], 'firma.png', { type: 'image/png' });
    act(() => {
      result.current.signature.attach(localFile);
    });
    expect(result.current.signature.localUrl).toBe('blob:test-2');

    act(() => setSessionGeneration(`gen-sig-${Date.now()}`));
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:test-2');
    expect(result.current.signature.localUrl).toBeNull();
  });

  it('drops an opt-in when leaving a draft and never restores a revoked preview', async () => {
    loadUserSignature
      .mockResolvedValueOnce(new Blob(['sig']))
      .mockReturnValue(new Promise(() => {}));
    const { result, rerender } = renderHook(
      (scopeKey: string) =>
        useDocumentSignatureSelection('u1', { defaultInclude: false, scopeKey }),
      { initialProps: 'first' }
    );
    act(() => result.current.signature.setInclude(true));
    await waitFor(() => expect(result.current.signature.url).toBe('blob:test-1'));
    rerender('other');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:test-1');
    rerender('first');
    expect(result.current.signature.include).toBe(false);
    expect(loadUserSignature).toHaveBeenCalledTimes(1);
    act(() => result.current.signature.setInclude(true));
    expect(result.current.signature.busy).toBe(true);
    expect(result.current.signature.url).toBeNull();
  });

  it('renders PdfSignaturePositionerModal fallback cleanly on fetch failure and applies placement', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 404 }));
    loadPdfJsTextRuntime.mockResolvedValue({});
    const onApply = vi.fn();
    const onClose = vi.fn();

    render(
      <PdfSignaturePositionerModal
        target={{
          templateUrl: '/docs/sample.pdf',
          pageIndex: 0,
          pageWidth: 612,
          pageHeight: 792,
          defaultRect: { x: 90, y: 85, width: 176, height: 45 },
          documentTitle: 'SIC',
        }}
        signatureUrl="blob:sig"
        stampUrl="blob:stamp"
        initialPlacement={null}
        onApply={onApply}
        onClose={onClose}
      />
    );

    expect(await screen.findByText(/No se pudo previsualizar la plantilla/i)).toBeInTheDocument();
    expect(screen.getByTestId('pdf-positioner-signature-box')).toBeInTheDocument();
    expect(screen.getByTestId('pdf-positioner-stamp-box')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Aplicar posición' }));
    expect(onApply).toHaveBeenCalledWith({
      signature: expect.objectContaining({ x: expect.any(Number) }),
      stamp: expect.objectContaining({ x: expect.any(Number) }),
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('isolates imaging marks per document template when switching documents', () => {
    loadUserSignature.mockResolvedValue(null);
    const patient = {
      bedId: 'R1',
      patientName: 'Paciente Uno',
      rut: '11.111.111-1',
    } as PatientData;
    const { result } = renderHook(() => useImagingLogic({ isOpen: true, patient }));

    act(() => {
      result.current.setMarks([{ x: 10, y: 20, text: 'X' }]);
    });
    expect(result.current.marks).toHaveLength(1);

    act(() => {
      result.current.setSelectedDoc('encuesta');
    });
    expect(result.current.marks).toHaveLength(0);

    act(() => {
      result.current.setSelectedDoc('solicitud');
    });
    expect(result.current.marks).toHaveLength(1);
  });

  it('rejects oversized blobs (>500 KB) in normalizeSignatureImageToPngBytes before decoding', async () => {
    const bigBlob = new Blob([new Uint8Array(501 * 1024)], { type: 'image/png' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      blob: async () => bigBlob,
    } as Response);

    await expect(normalizeSignatureImageToPngBytes('blob:huge', 'la firma')).rejects.toThrow(
      'supera 500 KB'
    );
  });
});
