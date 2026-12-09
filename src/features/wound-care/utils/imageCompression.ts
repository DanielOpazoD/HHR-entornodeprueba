/**
 * Client-side Image Compression Utility (Wound Care)
 *
 * Compresses camera photos before uploading to Firebase Storage, including
 * mobile HEIC/HEIF conversion and EXIF orientation handling via the shared
 * client image decoder.
 */

import {
  calculateScaledDimensions,
  decodeBrowserImage,
  drawScaledImageToCanvas,
} from '@/services/images/clientImageCompression';
import { canvasToBlobOrThrow } from '@/utils/canvasToBlob';

export { calculateScaledDimensions };

export interface CompressedImage {
  blob: Blob;
  width: number;
  height: number;
  originalSize: number;
  compressedSize: number;
}

export interface CompressionOptions {
  maxWidth?: number;
  maxHeight?: number;
  quality?: number;
}

const PHOTO_DEFAULTS: Required<CompressionOptions> = {
  maxWidth: 1920,
  maxHeight: 1920,
  quality: 0.8,
};

const THUMBNAIL_DEFAULTS: Required<CompressionOptions> = {
  maxWidth: 200,
  maxHeight: 200,
  quality: 0.6,
};

const PREFERRED_OUTPUT_TYPE = 'image/webp';
const FALLBACK_OUTPUT_TYPE = 'image/jpeg';

const supportsOutputType = (type: string): boolean => {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    return canvas.toDataURL(type).startsWith(`data:${type}`);
  } catch {
    return false;
  }
};

const resolveOutputType = (): string =>
  supportsOutputType(PREFERRED_OUTPUT_TYPE) ? PREFERRED_OUTPUT_TYPE : FALLBACK_OUTPUT_TYPE;

const compressWithOptions = async (
  file: File,
  options: Required<CompressionOptions>
): Promise<CompressedImage> => {
  const image = await decodeBrowserImage(
    file,
    target => new Error(`No se pudo cargar la imagen: ${target.name}`)
  );
  try {
    const { canvas, width, height } = drawScaledImageToCanvas(
      image,
      options.maxWidth,
      options.maxHeight
    );
    const blob = await canvasToBlobOrThrow(
      canvas,
      resolveOutputType(),
      options.quality,
      'Canvas toBlob returned null'
    );
    return {
      blob,
      width,
      height,
      originalSize: file.size,
      compressedSize: blob.size,
    };
  } finally {
    image.release();
  }
};

/**
 * Compress an image file for upload. Scales to max 1920px, quality 0.8.
 */
export const compressImage = (file: File, options?: CompressionOptions): Promise<CompressedImage> =>
  compressWithOptions(file, { ...PHOTO_DEFAULTS, ...options });

/**
 * Generate a small thumbnail for gallery display. Scales to max 200px, quality 0.6.
 */
export const generateThumbnail = (
  file: File,
  options?: CompressionOptions
): Promise<CompressedImage> => compressWithOptions(file, { ...THUMBNAIL_DEFAULTS, ...options });
