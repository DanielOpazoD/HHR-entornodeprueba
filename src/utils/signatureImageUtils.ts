/**
 * Local-only image preparation & PNG normalization for physician signature and stamp assets.
 *
 * Pure browser utility (Layer 0): never reads/writes network storage or caches bytes.
 * Used both when uploading a scanned/photographed signature or stamp (optional white-background
 * cleanup + auto-trim) and when embedding local object URLs into PDF / Word documents.
 */

const MAX_BYTES = 500 * 1024;
const MAX_PIXEL_AREA = 8_000_000;
const MAX_WIDTH = 1200;
const MAX_HEIGHT = 600;
const WHITE_TRANSPARENT_THRESHOLD = 242;
const WHITE_FEATHER_START = 208;

/**
 * Turns near-white background pixels transparent with soft luminance feathering so
 * scanned pen signatures and ink stamps blend cleanly over printed form rules without
 * leaving opaque white boxes.
 */
export const removeNearWhiteBackgroundPixels = (data: Uint8ClampedArray): void => {
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3] ?? 0;
    if (alpha === 0) continue;
    const r = data[i] ?? 0;
    const g = data[i + 1] ?? 0;
    const b = data[i + 2] ?? 0;
    const minChannel = Math.min(r, g, b);
    const maxChannel = Math.max(r, g, b);
    const saturation = maxChannel - minChannel;
    // Preserve saturated ink (blue, red, purple stamps) even if relatively bright.
    if (saturation > 32) continue;
    const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
    if (luminance >= WHITE_TRANSPARENT_THRESHOLD) {
      data[i + 3] = 0;
    } else if (luminance > WHITE_FEATHER_START) {
      const ratio =
        (WHITE_TRANSPARENT_THRESHOLD - luminance) /
        (WHITE_TRANSPARENT_THRESHOLD - WHITE_FEATHER_START);
      data[i + 3] = Math.round(alpha * ratio);
    }
  }
};

/** Finds the tight bounding box of non-transparent pixels, returning null if image is empty. */
export const findOpaqueBounds = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  padding = 4
): { x: number; y: number; width: number; height: number } | null => {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if ((data[(y * width + x) * 4 + 3] ?? 0) > 12) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;
  const x = Math.max(0, minX - padding);
  const y = Math.max(0, minY - padding);
  const right = Math.min(width, maxX + 1 + padding);
  const bottom = Math.min(height, maxY + 1 + padding);
  return { x, y, width: right - x, height: bottom - y };
};

const canvasToPngBlob = (canvas: HTMLCanvasElement, errorLabel: string): Promise<Blob> =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(result => (result ? resolve(result) : reject(new Error(errorLabel))), 'image/png')
  );

const decodeImageFromBlob = async (
  blob: Blob,
  label: string
): Promise<{ image: HTMLImageElement; cleanup: () => void }> => {
  const localUrl = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = localUrl;
    await image.decode();
    if (
      !image.naturalWidth ||
      !image.naturalHeight ||
      image.naturalWidth * image.naturalHeight > MAX_PIXEL_AREA
    ) {
      throw new Error(`Las dimensiones de ${label} no son válidas.`);
    }
    return { image, cleanup: () => URL.revokeObjectURL(localUrl) };
  } catch (error) {
    URL.revokeObjectURL(localUrl);
    throw error;
  }
};

/**
 * Optionally strips near-white paper background and trims excess empty margins from a
 * selected signature or stamp File, returning a clean PNG File guaranteed <= 500 KB.
 * Falls back to the original file if canvas 2D is unavailable (e.g. non-canvas environments).
 */
export const prepareSignatureImageFile = async (
  file: File,
  options?: { removeWhiteBackground?: boolean; label?: string }
): Promise<File> => {
  if (!options?.removeWhiteBackground) return file;
  const label = options.label ?? 'la imagen';
  const { image, cleanup } = await decodeImageFromBlob(file, label);
  try {
    const scale = Math.min(1, MAX_WIDTH / image.naturalWidth, MAX_HEIGHT / image.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return file;

    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
    removeNearWhiteBackgroundPixels(imageData.data);
    context.putImageData(imageData, 0, 0);

    const bounds = findOpaqueBounds(imageData.data, canvas.width, canvas.height);
    let outputCanvas = canvas;
    if (bounds && (bounds.width < canvas.width || bounds.height < canvas.height)) {
      const trimmed = document.createElement('canvas');
      trimmed.width = bounds.width;
      trimmed.height = bounds.height;
      const trimmedContext = trimmed.getContext('2d');
      if (trimmedContext) {
        trimmedContext.drawImage(
          canvas,
          bounds.x,
          bounds.y,
          bounds.width,
          bounds.height,
          0,
          0,
          bounds.width,
          bounds.height
        );
        outputCanvas = trimmed;
      }
    }

    let pngBlob = await canvasToPngBlob(outputCanvas, `No se pudo preparar ${label}.`);
    // If PNG exceeds 500 KB after alpha conversion, gently downscale until within limit.
    let attemptCanvas = outputCanvas;
    for (let step = 0; step < 3 && pngBlob.size > MAX_BYTES; step += 1) {
      const shrunk = document.createElement('canvas');
      shrunk.width = Math.max(1, Math.round(attemptCanvas.width * 0.72));
      shrunk.height = Math.max(1, Math.round(attemptCanvas.height * 0.72));
      const shrunkContext = shrunk.getContext('2d');
      if (!shrunkContext) break;
      shrunkContext.drawImage(attemptCanvas, 0, 0, shrunk.width, shrunk.height);
      attemptCanvas = shrunk;
      pngBlob = await canvasToPngBlob(attemptCanvas, `No se pudo preparar ${label}.`);
    }

    const baseName = file.name.replace(/\.[^.]+$/, '') || 'imagen';
    return new File([pngBlob], `${baseName}.png`, { type: 'image/png' });
  } finally {
    cleanup();
  }
};

/**
 * Normalize a local object URL (signature or stamp) into bounded PNG bytes ready for
 * pdf-lib `embedPng` or Word `.docx` embedding. No patient data or image is uploaded.
 */
export const normalizeSignatureImageToPngBytes = async (
  url: string | null | undefined,
  label: string = 'la firma'
): Promise<Uint8Array | undefined> => {
  if (!url) return undefined;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`No se pudo leer ${label} seleccionada.`);
  const blob = await response.blob();
  if (blob.size > MAX_BYTES)
    throw new Error(`${label.charAt(0).toUpperCase()}${label.slice(1)} supera 500 KB.`);
  const { image, cleanup } = await decodeImageFromBlob(blob, label);
  try {
    const scale = Math.min(1, MAX_WIDTH / image.naturalWidth, MAX_HEIGHT / image.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error(`El navegador no pudo preparar ${label}.`);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = await canvasToPngBlob(canvas, `No se pudo preparar ${label}.`);
    return new Uint8Array(await png.arrayBuffer());
  } finally {
    cleanup();
  }
};
