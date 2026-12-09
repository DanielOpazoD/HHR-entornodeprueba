/**
 * Prescription Image Compression Service
 *
 * Pure browser-side helper that turns the raw camera/file capture into
 * the two compressed JPEGs the upload Cloud Function expects:
 *
 *   - **Full**: max 1200px on the longest side, JPEG quality 0.7. Target
 *     size around 150–400 KB.
 *   - **Thumbnail**: max 360px on the longest side, JPEG quality 0.6.
 *     Used by the visor's listing.
 *
 * Server still validates the resulting bytes (size cap 4 MB per blob).
 */
import {
  blobToBase64,
  decodeBrowserImage,
  drawScaledImageToCanvas,
  type DecodedBrowserImage,
} from '@/services/images/clientImageCompression';
import { canvasToBlobOrThrow } from '@/utils/canvasToBlob';

export const PRESCRIPTION_FULL_IMAGE_MAX_DIMENSION = 1200;
export const PRESCRIPTION_THUMBNAIL_IMAGE_MAX_DIMENSION = 360;
export const PRESCRIPTION_FULL_IMAGE_QUALITY = 0.7;
export const PRESCRIPTION_THUMBNAIL_IMAGE_QUALITY = 0.6;

export interface CompressedPrescriptionImage {
  /** Base64 (no data-URL prefix) ready to be sent to the Cloud Function. */
  base64: string;
  width: number;
  height: number;
  /** Decoded byte length (for validation + UI feedback). */
  byteSize: number;
}

export interface CompressedPrescriptionImageBundle {
  full: CompressedPrescriptionImage;
  thumbnail: CompressedPrescriptionImage;
  /** Object URL to preview the compressed JPEG in the form before submit. */
  previewObjectUrl: string;
}

const ACCEPTED_FILE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
]);

/** Releases the preview URL once the form no longer needs it. */
export const releaseCompressedPrescriptionImagePreview = (objectUrl: string): void => {
  if (typeof URL === 'undefined') return;
  try {
    URL.revokeObjectURL(objectUrl);
  } catch {
    // Object URLs are best-effort; the browser eventually GCs them.
  }
};

const assertSupportedFileType = (file: File): void => {
  if (file.type && !ACCEPTED_FILE_TYPES.has(file.type)) {
    throw new Error(`Formato no soportado: ${file.type}.`);
  }
};

const drawCompressedJpeg = async (
  image: DecodedBrowserImage,
  maxDimension: number,
  quality: number
): Promise<{ blob: Blob; width: number; height: number }> => {
  const { canvas, width, height } = drawScaledImageToCanvas(image, maxDimension, maxDimension);
  const blob = await canvasToBlobOrThrow(
    canvas,
    'image/jpeg',
    quality,
    'La compresión de la imagen devolvió un blob vacío.'
  );
  return { blob, width, height };
};

/**
 * Compresses a raw camera/file capture into both full + thumbnail JPEGs
 * encoded as base64, plus a preview object URL the form can render
 * before submit. Caller must call `releaseCompressedPrescriptionImagePreview`
 * once it no longer needs the preview URL.
 */
export const compressPrescriptionImage = async (
  file: File
): Promise<CompressedPrescriptionImageBundle> => {
  assertSupportedFileType(file);
  const image = await decodeBrowserImage(file);
  try {
    const fullDraw = await drawCompressedJpeg(
      image,
      PRESCRIPTION_FULL_IMAGE_MAX_DIMENSION,
      PRESCRIPTION_FULL_IMAGE_QUALITY
    );
    const thumbDraw = await drawCompressedJpeg(
      image,
      PRESCRIPTION_THUMBNAIL_IMAGE_MAX_DIMENSION,
      PRESCRIPTION_THUMBNAIL_IMAGE_QUALITY
    );
    const fullBase64 = await blobToBase64(fullDraw.blob);
    const thumbBase64 = await blobToBase64(thumbDraw.blob);
    const previewObjectUrl = URL.createObjectURL(fullDraw.blob);
    return {
      full: {
        base64: fullBase64,
        width: fullDraw.width,
        height: fullDraw.height,
        byteSize: fullDraw.blob.size,
      },
      thumbnail: {
        base64: thumbBase64,
        width: thumbDraw.width,
        height: thumbDraw.height,
        byteSize: thumbDraw.blob.size,
      },
      previewObjectUrl,
    };
  } finally {
    image.release();
  }
};
