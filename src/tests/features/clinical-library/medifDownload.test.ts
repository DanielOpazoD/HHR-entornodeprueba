import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import { emptyMedifValues } from '@/features/clinical-library/domain/medifDraft';
import { emptyMedifPreferences } from '@/features/clinical-library/domain/medifPreferences';

const { createPdf, saveAs, printDoc } = vi.hoisted(() => ({
  createPdf: vi.fn(),
  saveAs: vi.fn(),
  printDoc: vi.fn(),
}));
vi.mock('@/features/clinical-library/services/medifPdf', () => ({
  createMedifPdf: createPdf,
  MEDIF_TEMPLATE_URL: '/synthetic-medif.pdf',
}));
vi.mock('@/features/clinical-library/services/libraryDocumentActions', () => ({
  printLibraryDocument: printDoc,
}));

describe('MEDIF download cancellation', () => {
  let downloadBlobSpy: ReturnType<typeof vi.spyOn> | undefined;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    const freshDownloadBlob = await import('@/utils/downloadBlob');
    downloadBlobSpy = vi
      .spyOn(freshDownloadBlob, 'downloadBlob')
      .mockImplementation(saveAs as typeof freshDownloadBlob.downloadBlob);
    createPdf.mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        arrayBuffer: async () => new ArrayBuffer(4),
      })
    );
  });

  afterEach(() => {
    downloadBlobSpy?.mockRestore();
  });

  it('does not load or save an already cancelled export', async () => {
    const { downloadMedifPdf } = await import('@/features/clinical-library/services/medifDownload');
    const controller = new AbortController();
    controller.abort();
    await expect(
      downloadMedifPdf(emptyMedifValues(), emptyMedifPreferences(), 'print', controller.signal)
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).not.toHaveBeenCalled();
    expect(saveAs).not.toHaveBeenCalled();
  });

  it('cancels one export without cancelling the shared blank template for another', async () => {
    const { downloadMedifPdf } = await import('@/features/clinical-library/services/medifDownload');
    const controller = new AbortController();
    const cancelled = downloadMedifPdf(
      emptyMedifValues(),
      emptyMedifPreferences(),
      'print',
      controller.signal
    );
    controller.abort();
    const current = downloadMedifPdf(emptyMedifValues(), emptyMedifPreferences(), 'editable');
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    await current;
    expect(fetch).toHaveBeenCalledOnce();
    expect(createPdf).toHaveBeenCalledOnce();
    expect(saveAs).toHaveBeenCalledExactlyOnceWith(expect.any(Blob), 'MEDIF-editable.pdf');
  });

  it('rejects a cancelled PDF even after its generation succeeds', async () => {
    const { downloadMedifPdf } = await import('@/features/clinical-library/services/medifDownload');
    const controller = new AbortController();
    createPdf.mockImplementationOnce(async () => {
      controller.abort();
      return new Uint8Array([1]);
    });
    await expect(
      downloadMedifPdf(emptyMedifValues(), emptyMedifPreferences(), 'print', controller.signal)
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(saveAs).not.toHaveBeenCalled();
  });

  it('can retry loading the blank template after a network error', async () => {
    const { downloadMedifPdf } = await import('@/features/clinical-library/services/medifDownload');
    vi.mocked(fetch).mockRejectedValueOnce(new Error('synthetic offline'));
    await expect(
      downloadMedifPdf(emptyMedifValues(), emptyMedifPreferences(), 'print')
    ).rejects.toThrow();
    await downloadMedifPdf(emptyMedifValues(), emptyMedifPreferences(), 'print');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(saveAs).toHaveBeenCalledOnce();
  });

  it('rejects a cancelled export immediately while the shared template fetch is still pending', async () => {
    let resolveFetch: (response: {
      ok: boolean;
      arrayBuffer: () => Promise<ArrayBuffer>;
    }) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<{ ok: boolean; arrayBuffer: () => Promise<ArrayBuffer> }>(resolve => {
            resolveFetch = resolve;
          })
      )
    );

    const { downloadMedifPdf } = await import('@/features/clinical-library/services/medifDownload');
    const controller = new AbortController();
    const cancelled = downloadMedifPdf(
      emptyMedifValues(),
      emptyMedifPreferences(),
      'print',
      controller.signal
    );
    const active = downloadMedifPdf(emptyMedifValues(), emptyMedifPreferences(), 'editable');

    // Aborting rejects the cancelled caller right away without resolving fetch first.
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });

    resolveFetch({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) });
    await active;
    expect(fetch).toHaveBeenCalledOnce();
    expect(saveAs).toHaveBeenCalledExactlyOnceWith(expect.any(Blob), 'MEDIF-editable.pdf');
  });

  it('aborts a stalled template fetch on timeout and allows a subsequent retry', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn((_input: unknown, init?: RequestInit) => {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('The operation was aborted.', 'AbortError'));
            });
          });
        })
      );

      const { downloadMedifPdf } =
        await import('@/features/clinical-library/services/medifDownload');
      const stalled = downloadMedifPdf(emptyMedifValues(), emptyMedifPreferences(), 'print');
      const rejection = expect(stalled).rejects.toThrow('tardó demasiado');

      await vi.advanceTimersByTimeAsync(15_000);
      await rejection;

      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          arrayBuffer: async () => new ArrayBuffer(4),
        })
      );
      await downloadMedifPdf(emptyMedifValues(), emptyMedifPreferences(), 'editable');
      expect(saveAs).toHaveBeenCalledExactlyOnceWith(expect.any(Blob), 'MEDIF-editable.pdf');
    } finally {
      vi.useRealTimers();
    }
  });

  it('prints the flattened MEDIF PDF inline and revokes the temporary blob URL', async () => {
    vi.useFakeTimers();
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:medif-print');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    try {
      const { printMedifPdf } = await import('@/features/clinical-library/services/medifDownload');
      await printMedifPdf(emptyMedifValues(), emptyMedifPreferences());
      expect(createPdf).toHaveBeenCalledWith(
        expect.any(ArrayBuffer),
        expect.anything(),
        expect.anything(),
        'print',
        undefined
      );
      expect(printDoc).toHaveBeenCalledExactlyOnceWith('blob:medif-print');
      expect(revokeObjectURL).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:medif-print');
    } finally {
      createObjectURL.mockRestore();
      revokeObjectURL.mockRestore();
      vi.useRealTimers();
    }
  });
});
