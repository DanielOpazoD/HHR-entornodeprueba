/**
 * Shared client-side image decoding, HEIC/HEIF conversion, EXIF-aware bitmap
 * fallback, proportional scaling, and canvas encoding primitives.
 */
import {
  buildHighEfficiencyImageDecodeError,
  convertHighEfficiencyImageToJpeg,
} from '@/services/images/highEfficiencyImageConverter';

export interface DecodedBrowserImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

export const isHighEfficiencyImage = (file: File): boolean =>
  file.type === 'image/heic' || file.type === 'image/heif' || /\.(heic|heif)$/i.test(file.name);

export const calculateScaledDimensions = (
  width: number,
  height: number,
  maxWidth: number,
  maxHeight: number
): { width: number; height: number } => {
  if (width <= maxWidth && height <= maxHeight) {
    return { width, height };
  }

  const ratio = Math.min(maxWidth / width, maxHeight / height);
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
  };
};

const defaultDecodeError = (file: File): Error =>
  isHighEfficiencyImage(file)
    ? buildHighEfficiencyImageDecodeError()
    : new Error(
        'No se pudo decodificar la imagen capturada. Intenta compartirla como JPEG o tomar una nueva foto desde la cámara.'
      );

const loadImageElement = (
  file: File,
  buildDecodeError: (file: File) => Error
): Promise<DecodedBrowserImage> =>
  new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      resolve({
        source: image,
        width: image.naturalWidth || image.width,
        height: image.naturalHeight || image.height,
        release: () => URL.revokeObjectURL(objectUrl),
      });
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(buildDecodeError(file));
    };
    image.src = objectUrl;
  });

const loadImageBitmap = async (
  file: File,
  buildDecodeError: (file: File) => Error
): Promise<DecodedBrowserImage> => {
  const createBitmap = globalThis.createImageBitmap?.bind(globalThis);
  if (!createBitmap) {
    throw buildDecodeError(file);
  }

  try {
    const bitmap = await createBitmap(file, { imageOrientation: 'from-image' });
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      release: () => bitmap.close?.(),
    };
  } catch {
    throw buildDecodeError(file);
  }
};

const decodeNativeImage = async (
  file: File,
  buildDecodeError: (file: File) => Error
): Promise<DecodedBrowserImage> => {
  try {
    return await loadImageElement(file, buildDecodeError);
  } catch {
    return loadImageBitmap(file, buildDecodeError);
  }
};

/**
 * Decodes a browser File into a drawable CanvasImageSource:
 * 1. Tries native `<img>` object URL decode.
 * 2. Falls back to `createImageBitmap(..., { imageOrientation: 'from-image' })`.
 * 3. For HEIC/HEIF photos (iPhone/Samsung), converts via lazy `heic2any` and retries.
 */
export const decodeBrowserImage = async (
  file: File,
  buildDecodeError: (file: File) => Error = defaultDecodeError
): Promise<DecodedBrowserImage> => {
  try {
    return await decodeNativeImage(file, buildDecodeError);
  } catch (error) {
    if (!isHighEfficiencyImage(file)) {
      throw error;
    }
    const convertedFile = await convertHighEfficiencyImageToJpeg(file);
    return decodeNativeImage(convertedFile, buildDecodeError);
  }
};

export const drawScaledImageToCanvas = (
  image: Pick<DecodedBrowserImage, 'source' | 'width' | 'height'>,
  maxWidth: number,
  maxHeight: number,
  createCanvas: () => HTMLCanvasElement = () => document.createElement('canvas')
): { canvas: HTMLCanvasElement; width: number; height: number } => {
  const { width, height } = calculateScaledDimensions(
    image.width,
    image.height,
    maxWidth,
    maxHeight
  );
  const canvas = createCanvas();
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('No se pudo crear el contexto de canvas para comprimir la imagen.');
  }
  context.drawImage(image.source, 0, 0, width, height);
  return { canvas, width, height };
};

export const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIndex = result.indexOf(',');
      resolve(commaIndex === -1 ? result : result.slice(commaIndex + 1));
    };
    reader.onerror = () => reject(new Error('No se pudo leer el blob comprimido.'));
    reader.readAsDataURL(blob);
  });
