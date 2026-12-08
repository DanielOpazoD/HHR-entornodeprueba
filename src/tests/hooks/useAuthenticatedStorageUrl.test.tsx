// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useAuthenticatedStorageUrl } from '@/hooks/useAuthenticatedStorageUrl';
import { ClinicalAttachmentRow } from '@/features/clinical-documents/components/ClinicalAttachmentRow';
import { ClinicalAttachmentRepository } from '@/features/clinical-documents/services/ClinicalAttachmentRepository';
import type { ClinicalAttachmentRecord } from '@/features/clinical-documents/contracts/clinicalAttachmentContracts';

describe('useAuthenticatedStorageUrl & ClinicalAttachmentRow authenticated reads', () => {
  let createObjectUrlSpy: ReturnType<typeof vi.spyOn>;
  let revokeObjectUrlSpy: ReturnType<typeof vi.spyOn>;
  let counter = 0;

  beforeEach(() => {
    counter = 0;
    createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockImplementation(() => `blob:https://hhr.test/obj-${++counter}`);
    revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });

  afterEach(() => {
    createObjectUrlSpy.mockRestore();
    revokeObjectUrlSpy.mockRestore();
    vi.restoreAllMocks();
  });

  it('loads a blob via storagePath, revokes the ObjectURL on change/unmount, and never falls back on error', async () => {
    const loadBlob = vi
      .fn<(path: string) => Promise<Blob>>()
      .mockResolvedValueOnce(new Blob(['one'], { type: 'image/webp' }))
      .mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'storage/unauthorized' }));

    const { result, rerender, unmount } = renderHook(
      ({ path, fallback }: { path?: string; fallback?: string }) =>
        useAuthenticatedStorageUrl({ storagePath: path, fallbackUrl: fallback, loadBlob }),
      {
        initialProps: {
          path: 'wound-care/hhr/p1.webp',
          fallback: 'https://stale-bearer-token.invalid/p1.webp',
        },
      }
    );

    await waitFor(() => expect(result.current.url).toBe('blob:https://hhr.test/obj-1'));
    expect(loadBlob).toHaveBeenCalledWith('wound-care/hhr/p1.webp');

    rerender({
      path: 'wound-care/hhr/revoked.webp',
      fallback: 'https://stale-bearer-token.invalid/revoked.webp',
    });

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.url).toBeNull();
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:https://hhr.test/obj-1');

    unmount();
  });

  it('uses fallbackUrl only when storagePath is absent', () => {
    const loadBlob = vi.fn();
    const { result } = renderHook(() =>
      useAuthenticatedStorageUrl({
        storagePath: '',
        fallbackUrl: 'https://legacy.invalid/file.webp',
        loadBlob,
      })
    );

    expect(result.current.url).toBe('https://legacy.invalid/file.webp');
    expect(loadBlob).not.toHaveBeenCalled();
  });

  it('opens a clinical attachment without persisted downloadUrl through authenticated getBlob', async () => {
    const loadBlobSpy = vi
      .spyOn(ClinicalAttachmentRepository, 'loadBlob')
      .mockResolvedValueOnce(new Blob(['%PDF'], { type: 'application/pdf' }));
    const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);

    const attachment: ClinicalAttachmentRecord = {
      id: 'att_private',
      hospitalId: 'hhr',
      patientRut: '10.000.117-9',
      patientRutKey: '10000117-9',
      episodeKey: 'ep-1',
      storagePath: 'clinical-attachments/hhr/10000117-9/ep-1/att_private/informe.pdf',
      downloadUrl: undefined,
      originalFileName: 'informe.pdf',
      displayName: 'Informe privado.pdf',
      contentType: 'application/pdf',
      fileKind: 'pdf',
      sizeBytes: 1024,
      status: 'active',
      createdAt: '2026-06-01T10:00:00.000Z',
      updatedAt: '2026-06-01T10:00:00.000Z',
      createdBy: { uid: 'u1', email: 'doc@hhr.cl', displayName: 'Doc', role: 'doctor_urgency' },
      updatedBy: { uid: 'u1', email: 'doc@hhr.cl', displayName: 'Doc', role: 'doctor_urgency' },
    };

    render(
      <ul>
        <ClinicalAttachmentRow
          attachment={attachment}
          canEdit={true}
          onDeleteAttachment={vi.fn()}
          onRenameAttachment={vi.fn()}
          onRegenerateAttachmentAccess={vi.fn()}
          onSuggestAttachmentName={vi.fn(async () => null)}
        />
      </ul>
    );

    expect(screen.queryByText('Archivo no disponible')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Informe privado\.pdf/i }));

    await waitFor(() =>
      expect(loadBlobSpy).toHaveBeenCalledWith(
        'clinical-attachments/hhr/10000117-9/ep-1/att_private/informe.pdf'
      )
    );
    expect(openSpy).toHaveBeenCalledWith(
      'blob:https://hhr.test/obj-1',
      '_blank',
      'noopener,noreferrer'
    );
  });
});
