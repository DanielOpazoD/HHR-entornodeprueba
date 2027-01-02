import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';
import { isChunkLoadError } from '@/utils/chunkLoadError';

export type HeicConverter = (options: {
  blob: Blob;
  toType: string;
  quality?: number;
}) => Promise<Blob | Blob[]>;

export class HeicConverterLoadFailure extends Error {
  constructor(cause: unknown) {
    super('HEIC/HEIF converter runtime could not be loaded.', { cause });
    this.name = 'HeicConverterLoadFailure';
  }
}

const resolveHeicConverter = async (): Promise<HeicConverter> => {
  const { default: heic2any } = await import('heic2any');
  return heic2any as HeicConverter;
};

export const loadHeicConverter = createCachedRuntimeLoader(
  resolveHeicConverter,
  error => new HeicConverterLoadFailure(error)
);

const HIGH_EFFICIENCY_IMAGE_DECODE_ERROR =
  'La foto está en formato HEIC/HEIF y este navegador no pudo convertirla. En Samsung, cambia "Imágenes de alta eficiencia" a desactivado o comparte la foto como JPEG e intenta nuevamente.';

const HIGH_EFFICIENCY_IMAGE_CONVERTER_LOAD_ERROR =
  'No se pudo cargar el conversor HEIC/HEIF. Revisa la conexión, abre la app con internet e intenta nuevamente.';

export const buildHighEfficiencyImageDecodeError = (cause?: unknown): Error =>
  new Error(HIGH_EFFICIENCY_IMAGE_DECODE_ERROR, { cause });

export const buildHighEfficiencyImageConverterLoadError = (cause?: unknown): Error =>
  new Error(HIGH_EFFICIENCY_IMAGE_CONVERTER_LOAD_ERROR, { cause });

const findDynamicImportLoadError = (error: unknown): unknown | null => {
  if (error instanceof TypeError && isChunkLoadError(error)) return error;
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof TypeError && isChunkLoadError(cause) ? cause : null;
};

export const withJpegExtension = (fileName: string): string => {
  const baseName = fileName.includes('.') ? fileName.replace(/\.[^.]+$/, '') : fileName;
  return `${baseName}.jpg`;
};

export const convertHighEfficiencyImageToJpeg = async (file: File): Promise<File> => {
  try {
    const heic2any = await loadHeicConverter();
    const converted = await heic2any({
      blob: file,
      toType: 'image/jpeg',
      quality: 0.92,
    });
    const blob = Array.isArray(converted) ? converted[0] : converted;
    if (!blob || blob.size === 0) throw new Error('empty HEIC conversion');

    return new File([blob], withJpegExtension(file.name), {
      type: 'image/jpeg',
      lastModified: file.lastModified || Date.now(),
    });
  } catch (error) {
    if (error instanceof HeicConverterLoadFailure) {
      throw buildHighEfficiencyImageConverterLoadError(
        findDynamicImportLoadError(error.cause) ?? error.cause ?? error
      );
    }
    const loadError = findDynamicImportLoadError(error);
    if (loadError) throw buildHighEfficiencyImageConverterLoadError(loadError);
    throw buildHighEfficiencyImageDecodeError(error);
  }
};
