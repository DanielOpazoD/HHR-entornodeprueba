// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('heic2any', () => ({
  default: vi.fn(),
}));

import heic2any from 'heic2any';
import { compressPrescriptionImage } from '@/features/prescriptions/services/prescriptionImageCompressionService';
import { compressImage as compressWoundCareImage } from '@/features/wound-care/utils/imageCompression';

const heic2anyMock = vi.mocked(heic2any);

const installCanvasMocks = () => {
  const drawImage = vi.fn();
  const blobs = [
    new Blob([new Uint8Array(2048)], { type: 'image/jpeg' }),
    new Blob([new Uint8Array(512)], { type: 'image/jpeg' }),
  ];
  const toBlob = vi.fn((callback: BlobCallback) => {
    callback(blobs.shift() ?? new Blob([new Uint8Array(256)], { type: 'image/jpeg' }));
  });
  const canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn(() => ({ drawImage })),
    toBlob,
  } as unknown as HTMLCanvasElement;
  vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
    if (tagName === 'canvas') return canvas;
    return document.createElement(tagName);
  });
  return { canvas, drawImage, toBlob };
};

const installFileReaderMock = () => {
  class MockFileReader {
    result: string | ArrayBuffer | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;

    readAsDataURL() {
      this.result = 'data:image/jpeg;base64,ZmFrZQ==';
      this.onload?.();
    }
  }

  vi.stubGlobal('FileReader', MockFileReader);
};

describe('compressPrescriptionImage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    heic2anyMock.mockReset();
  });

  it('falls back to createImageBitmap when an existing mobile photo cannot be decoded as an img element', async () => {
    const revokeObjectURL = vi.fn();
    const objectUrls = ['blob:original-upload', 'blob:prescription-preview'];
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => objectUrls.shift() ?? 'blob:fallback'),
      revokeObjectURL,
    });
    vi.stubGlobal(
      'Image',
      class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        naturalWidth = 0;
        naturalHeight = 0;

        set src(_value: string) {
          this.onerror?.();
        }
      }
    );
    const close = vi.fn();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 2400, height: 1200, close }) as unknown as ImageBitmap)
    );
    installCanvasMocks();
    installFileReaderMock();

    const result = await compressPrescriptionImage(
      new File([new Uint8Array(4096)], 'receta-samsung.jpg', { type: 'image/jpeg' })
    );

    expect(result.full).toMatchObject({ width: 1200, height: 600, byteSize: 2048 });
    expect(result.thumbnail).toMatchObject({ width: 360, height: 180, byteSize: 512 });
    expect(result.previewObjectUrl).toBe('blob:prescription-preview');
    expect(close).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:original-upload');
    expect(revokeObjectURL).not.toHaveBeenCalledWith('blob:prescription-preview');
  });

  it('decodes HEIC photos natively when supported without loading heic2any', async () => {
    const revokeObjectURL = vi.fn();
    const objectUrls = ['blob:native-heic', 'blob:prescription-preview'];
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => objectUrls.shift() ?? 'blob:fallback'),
      revokeObjectURL,
    });
    vi.stubGlobal(
      'Image',
      class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        naturalWidth = 2000;
        naturalHeight = 1000;

        set src(_value: string) {
          this.onload?.();
        }
      }
    );
    installCanvasMocks();
    installFileReaderMock();

    const original = new File([new Uint8Array(4096)], 'receta-iphone.heic', {
      type: 'image/heic',
    });
    const result = await compressPrescriptionImage(original);

    expect(heic2anyMock).not.toHaveBeenCalled();
    expect(result.full).toMatchObject({ width: 1200, height: 600, byteSize: 2048 });
    expect(result.previewObjectUrl).toBe('blob:prescription-preview');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:native-heic');
  });

  it('falls back to heic2any when browser native decoding rejects a HEIC photo', async () => {
    const convertedJpeg = new Blob([new Uint8Array(3072)], { type: 'image/jpeg' });
    heic2anyMock.mockResolvedValueOnce(convertedJpeg);
    const revokeObjectURL = vi.fn();
    const objectUrls = ['blob:raw-heic', 'blob:converted-upload', 'blob:prescription-preview'];
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => objectUrls.shift() ?? 'blob:fallback'),
      revokeObjectURL,
    });
    let attempts = 0;
    vi.stubGlobal(
      'Image',
      class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        naturalWidth = 2000;
        naturalHeight = 1000;

        set src(_value: string) {
          attempts += 1;
          if (attempts === 1) {
            this.onerror?.();
            return;
          }
          this.onload?.();
        }
      }
    );
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => {
        throw new Error('Unsupported HEIC');
      })
    );
    installCanvasMocks();
    installFileReaderMock();

    const original = new File([new Uint8Array(4096)], 'receta-flip7.heic', {
      type: 'image/heic',
    });
    const result = await compressPrescriptionImage(original);

    expect(heic2anyMock).toHaveBeenCalledWith({
      blob: original,
      toType: 'image/jpeg',
      quality: 0.92,
    });
    expect(result.full).toMatchObject({ width: 1200, height: 600, byteSize: 2048 });
    expect(result.previewObjectUrl).toBe('blob:prescription-preview');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:raw-heic');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:converted-upload');
  });

  it('supports HEIC conversion in wound-care image compression via the shared decoder', async () => {
    const convertedJpeg = new Blob([new Uint8Array(3072)], { type: 'image/jpeg' });
    heic2anyMock.mockResolvedValueOnce(convertedJpeg);
    const revokeObjectURL = vi.fn();
    const objectUrls = ['blob:wound-raw-heic', 'blob:wound-converted'];
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => objectUrls.shift() ?? 'blob:fallback'),
      revokeObjectURL,
    });
    let attempts = 0;
    vi.stubGlobal(
      'Image',
      class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        naturalWidth = 2400;
        naturalHeight = 1200;
        set src(_value: string) {
          attempts += 1;
          if (attempts === 1) {
            this.onerror?.();
            return;
          }
          this.onload?.();
        }
      }
    );
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => {
        throw new Error('Unsupported HEIC');
      })
    );
    const { canvas } = installCanvasMocks();
    (canvas as unknown as { toDataURL: (type: string) => string }).toDataURL = type =>
      `data:${type};base64,`;

    const original = new File([new Uint8Array(4096)], 'curacion-iphone.heic', {
      type: 'image/heic',
    });
    const result = await compressWoundCareImage(original);

    expect(heic2anyMock).toHaveBeenCalledWith({
      blob: original,
      toType: 'image/jpeg',
      quality: 0.92,
    });
    expect(result).toMatchObject({ width: 1920, height: 960, originalSize: 4096 });
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:wound-raw-heic');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:wound-converted');
  });
});
