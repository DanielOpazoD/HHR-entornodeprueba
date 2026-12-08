import type { PDFDocument, PDFImage, PDFPage } from 'pdf-lib';

/**
 * Shared PDF overlay composer for physician signature and stamp PNGs.
 *
 * Places one or both images cleanly inside a measured rectangle on any PDF page,
 * preserving aspect ratio, preventing clipping, and never leaving the target box.
 */
export interface PdfSignatureAssets {
  signaturePng?: Uint8Array;
  stampPng?: Uint8Array;
  /** Optional custom rectangle for signature (bottom-left PDF points), overriding template default. */
  signatureRect?: PdfBottomLeftRect;
  /** Optional custom rectangle for stamp (bottom-left PDF points), overriding template default. */
  stampRect?: PdfBottomLeftRect;
}

/** Rectangle in standard PDF coordinates (origin at bottom-left of page, in points). */
export interface PdfBottomLeftRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Convert `[x, yTop, width, height]` (top-left origin) to standard bottom-left PDF coordinates. */
export const topLeftRectToBottomLeft = (
  pageHeight: number,
  rect: readonly [number, number, number, number]
): PdfBottomLeftRect => {
  const [x, yTop, width, height] = rect;
  return {
    x,
    y: pageHeight - yTop - height,
    width,
    height,
  };
};

export const hasPdfSignatureAssets = (assets?: PdfSignatureAssets): boolean =>
  Boolean(assets?.signaturePng || assets?.stampPng);

const fitImageInsideRect = (
  image: PDFImage,
  rect: PdfBottomLeftRect,
  verticalAlign: 'center' | 'bottom' = 'center'
) => {
  const { width, height } = image.scaleToFit(rect.width, rect.height);
  const x = rect.x + (rect.width - width) / 2;
  const y =
    verticalAlign === 'bottom'
      ? rect.y + Math.min(2, (rect.height - height) / 2)
      : rect.y + (rect.height - height) / 2;
  return { x, y, width, height };
};

/**
 * Computes exact placements for signature and/or stamp inside a target rectangle.
 * Pure helper so layout geometry can be unit-tested deterministically.
 */
export const computeSignatureAndStampPlacements = (
  rect: PdfBottomLeftRect,
  signatureSize?: { width: number; height: number },
  stampSize?: { width: number; height: number },
  stampRect?: PdfBottomLeftRect
): {
  signature?: { x: number; y: number; width: number; height: number };
  stamp?: { x: number; y: number; width: number; height: number };
} => {
  const scaleToFit = (
    natural: { width: number; height: number },
    maxW: number,
    maxH: number
  ): { width: number; height: number } => {
    if (natural.width <= 0 || natural.height <= 0 || maxW <= 0 || maxH <= 0) {
      return { width: 0, height: 0 };
    }
    const factor = Math.min(maxW / natural.width, maxH / natural.height);
    return { width: natural.width * factor, height: natural.height * factor };
  };

  if (signatureSize && stampSize && !stampRect) {
    const preferHorizontal = rect.width >= rect.height * 1.35;
    if (preferHorizontal) {
      const gap = Math.min(6, Math.max(2, rect.width * 0.04));
      const availableW = Math.max(1, rect.width - gap);
      const sigBoxW = availableW * 0.54;
      const stampBoxW = availableW - sigBoxW;
      const sigDim = scaleToFit(signatureSize, sigBoxW, rect.height);
      const stampDim = scaleToFit(stampSize, stampBoxW, rect.height);
      const combinedW = sigDim.width + gap + stampDim.width;
      const startX = rect.x + (rect.width - combinedW) / 2;
      return {
        signature: {
          x: startX,
          y: rect.y + (rect.height - sigDim.height) / 2,
          width: sigDim.width,
          height: sigDim.height,
        },
        stamp: {
          x: startX + sigDim.width + gap,
          y: rect.y + (rect.height - stampDim.height) / 2,
          width: stampDim.width,
          height: stampDim.height,
        },
      };
    }

    const gap = Math.min(4, Math.max(1.5, rect.height * 0.05));
    const availableH = Math.max(1, rect.height - gap);
    const sigBoxH = availableH * 0.52;
    const stampBoxH = availableH - sigBoxH;
    const sigDim = scaleToFit(signatureSize, rect.width, sigBoxH);
    const stampDim = scaleToFit(stampSize, rect.width, stampBoxH);
    const combinedH = sigDim.height + gap + stampDim.height;
    const startY = rect.y + (rect.height - combinedH) / 2;
    return {
      stamp: {
        x: rect.x + (rect.width - stampDim.width) / 2,
        y: startY,
        width: stampDim.width,
        height: stampDim.height,
      },
      signature: {
        x: rect.x + (rect.width - sigDim.width) / 2,
        y: startY + stampDim.height + gap,
        width: sigDim.width,
        height: sigDim.height,
      },
    };
  }

  const placements: {
    signature?: { x: number; y: number; width: number; height: number };
    stamp?: { x: number; y: number; width: number; height: number };
  } = {};

  if (signatureSize) {
    const dim = scaleToFit(signatureSize, rect.width, rect.height);
    placements.signature = {
      x: rect.x + (rect.width - dim.width) / 2,
      y: rect.y + (rect.height - dim.height) / 2,
      width: dim.width,
      height: dim.height,
    };
  }

  if (stampSize) {
    const target = stampRect ?? rect;
    const dim = scaleToFit(stampSize, target.width, target.height);
    placements.stamp = {
      x: target.x + (target.width - dim.width) / 2,
      y: target.y + (target.height - dim.height) / 2,
      width: dim.width,
      height: dim.height,
    };
  }

  return placements;
};

/**
 * Draws the provided signature and/or stamp PNGs onto `page` inside `rect`
 * (and optional `stampRect`). Returns true if at least one image was drawn.
 */
export const drawSignatureAndStampOnPdfPage = async (
  pdf: PDFDocument,
  page: PDFPage,
  rect: PdfBottomLeftRect,
  assets?: PdfSignatureAssets,
  stampRect?: PdfBottomLeftRect
): Promise<boolean> => {
  if (!hasPdfSignatureAssets(assets)) return false;

  const [signatureImage, stampImage] = await Promise.all([
    assets?.signaturePng ? pdf.embedPng(assets.signaturePng) : Promise.resolve(undefined),
    assets?.stampPng ? pdf.embedPng(assets.stampPng) : Promise.resolve(undefined),
  ]);

  const effectiveSignatureRect = assets?.signatureRect ?? rect;
  const effectiveStampRect = assets?.stampRect ?? stampRect;
  const hasExplicitSeparateRects = Boolean(assets?.signatureRect || assets?.stampRect || stampRect);

  if (signatureImage && stampImage && !hasExplicitSeparateRects) {
    const placements = computeSignatureAndStampPlacements(
      effectiveSignatureRect,
      { width: signatureImage.width, height: signatureImage.height },
      { width: stampImage.width, height: stampImage.height }
    );
    if (placements.signature) page.drawImage(signatureImage, placements.signature);
    if (placements.stamp) page.drawImage(stampImage, placements.stamp);
    return true;
  }

  if (signatureImage) {
    page.drawImage(signatureImage, fitImageInsideRect(signatureImage, effectiveSignatureRect));
  }
  if (stampImage) {
    page.drawImage(
      stampImage,
      fitImageInsideRect(stampImage, effectiveStampRect ?? effectiveSignatureRect)
    );
  }
  return Boolean(signatureImage || stampImage);
};
