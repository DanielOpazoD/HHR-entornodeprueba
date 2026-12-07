/**
 * Single source of truth for Promise-wrapped `HTMLCanvasElement.toBlob`.
 */

export const canvasToBlob = (
  canvas: HTMLCanvasElement,
  type = 'image/jpeg',
  quality?: number
): Promise<Blob | null> =>
  new Promise(resolve => {
    canvas.toBlob(resolve, type, quality);
  });

export const canvasToBlobOrThrow = async (
  canvas: HTMLCanvasElement,
  type = 'image/jpeg',
  quality?: number,
  errorMessage = 'No se pudo generar la imagen.'
): Promise<Blob> => {
  const blob = await canvasToBlob(canvas, type, quality);
  if (!blob) {
    throw new Error(errorMessage);
  }
  return blob;
};
