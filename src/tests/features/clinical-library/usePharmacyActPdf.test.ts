// @vitest-environment jsdom
import * as downloadBlobModule from '@/utils/downloadBlob';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import { usePharmacyActPdf } from '@/features/clinical-library/components/tools/pharmacy/usePharmacyActPdf';
import { createPharmacyDraft } from '@/features/clinical-library/domain/pharmacy/pharmacyDraft';
import type { PharmacyActDraft } from '@/features/clinical-library/domain/pharmacy/pharmacyTypes';

const { saveAs, print } = vi.hoisted(() => ({ saveAs: vi.fn(), print: vi.fn() }));
let downloadBlobSpy: ReturnType<typeof vi.spyOn> | undefined;
beforeEach(() => {
  downloadBlobSpy = vi
    .spyOn(downloadBlobModule, 'downloadBlob')
    .mockImplementation(saveAs as typeof downloadBlobModule.downloadBlob);
});
afterEach(() => {
  downloadBlobSpy?.mockRestore();
});

vi.mock('@/features/clinical-library/services/libraryDocumentActions', () => ({
  printLibraryDocument: print,
}));
vi.mock('@/features/clinical-library/services/pharmacyActPdf', () => ({
  generatePharmacyActPdf: vi.fn(),
}));

const validDraft = (): PharmacyActDraft => {
  const draft = createPharmacyDraft('return', {
    name: 'Profesional de prueba',
    rut: '',
    role: 'Enfermero/a',
    unit: 'Hospitalizados',
  });
  draft.lines[0] = {
    ...draft.lines[0],
    medicationId: 'manual',
    name: 'Medicamento de prueba',
    presentation: 'Comprimido',
    quantity: '2',
    reason: 'Tratamiento suspendido',
  };
  return draft;
};

describe('pharmacy PDF session', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:pharmacy-test'),
      revokeObjectURL: vi.fn(),
    });
  });

  it('previews, downloads and prints the same bytes, then invalidates after an edit', async () => {
    const bytes = new Uint8Array([37, 80, 68, 70]);
    const generate = vi.fn().mockResolvedValue(bytes);
    const draft = validDraft();
    const { result, rerender, unmount } = renderHook(
      ({ value }) => usePharmacyActPdf(value, vi.fn(), generate),
      { initialProps: { value: draft } }
    );
    await act(async () => {
      await result.current.prepare();
    });
    expect(result.current.currentPdf?.blob).toMatchObject({
      size: bytes.length,
      type: 'application/pdf',
    });
    await act(async () => {
      await result.current.download();
    });
    await act(async () => {
      await result.current.print();
    });
    expect(generate).toHaveBeenCalledOnce();
    expect(saveAs).toHaveBeenCalledWith(
      expect.any(Blob),
      expect.stringContaining('devolucion-farmacos')
    );
    expect(print).toHaveBeenCalledWith('blob:pharmacy-test');
    expect(saveAs.mock.calls[0]?.[0]).toBe(vi.mocked(URL.createObjectURL).mock.calls[0]?.[0]);
    rerender({ value: { ...draft, paperSize: 'letter' } });
    expect(result.current.currentPdf).toBeNull();
    await act(async () => {
      await result.current.print();
    });
    expect(generate).toHaveBeenCalledTimes(2);
    expect(print).toHaveBeenCalledTimes(2);
    await act(async () => {
      await result.current.download();
    });
    expect(generate).toHaveBeenCalledTimes(2);
    expect(saveAs).toHaveBeenCalledTimes(2);
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:pharmacy-test');
  });

  it('releases an obsolete preview immediately, even when an edit is undone', async () => {
    const draft = validDraft();
    const generate = vi.fn().mockResolvedValue(new Uint8Array([1]));
    const view = renderHook(({ value }) => usePharmacyActPdf(value, vi.fn(), generate), {
      initialProps: { value: draft },
    });
    await act(async () => {
      await view.result.current.prepare();
    });
    view.rerender({ value: { ...draft, number: '99' } });
    expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
    view.rerender({ value: draft });
    expect(view.result.current.currentPdf).toBeNull();
    view.unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
  });

  it('releases a PDF created just before unmount, before the preview commits', async () => {
    const view = renderHook(() =>
      usePharmacyActPdf(validDraft(), vi.fn(), async () => new Uint8Array([1]))
    );
    await act(async () => {
      await view.result.current.prepare();
      view.unmount();
    });
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:pharmacy-test');
  });

  it('starts only one preparation per gesture and releases the lock after a failure', async () => {
    const draft = validDraft();
    const generate = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(new Uint8Array([1]));
    const { result } = renderHook(() => usePharmacyActPdf(draft, vi.fn(), generate));
    await act(async () => {
      await Promise.all([result.current.prepare(), result.current.download()]);
    });
    expect(generate).toHaveBeenCalledOnce();
    expect(saveAs).not.toHaveBeenCalled();
    await act(async () => {
      await result.current.download();
    });
    expect(saveAs).toHaveBeenCalledOnce();
    expect(result.current.busy).toBe(false);
  });

  it('ignores cached callbacks after closing the act', async () => {
    const draft = validDraft();
    const view = renderHook(() =>
      usePharmacyActPdf(draft, vi.fn(), async () => new Uint8Array([1]))
    );
    await act(async () => {
      await view.result.current.prepare();
    });
    const { print: printOld, download } = view.result.current;
    view.unmount();
    await download();
    await printOld();
    expect(saveAs).not.toHaveBeenCalled();
    expect(print).not.toHaveBeenCalled();
  });

  it('does not publish a PDF completed after the draft changed or the editor unmounted', async () => {
    let complete: ((bytes: Uint8Array) => void) | undefined;
    const generate = vi.fn(
      () =>
        new Promise<Uint8Array>(resolve => {
          complete = resolve;
        })
    );
    const notice = vi.fn();
    const draft = validDraft();
    const { result, rerender, unmount } = renderHook(
      ({ value }) => usePharmacyActPdf(value, notice, generate),
      { initialProps: { value: draft } }
    );
    let pending: Promise<unknown> | undefined;
    act(() => {
      pending = result.current.prepare();
    });
    rerender({ value: { ...draft, number: '2' } });
    await act(async () => {
      complete?.(new Uint8Array([1]));
      await pending;
    });
    expect(result.current.currentPdf).toBeNull();
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('datos cambiaron'));
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    act(() => {
      pending = result.current.prepare();
    });
    unmount();
    await act(async () => {
      complete?.(new Uint8Array([2]));
      await pending;
    });
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});
