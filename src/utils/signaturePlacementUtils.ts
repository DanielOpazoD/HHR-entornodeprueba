/**
 * Pure normalized (0..100%) placement math for draggable & resizable signature/stamp boxes.
 *
 * Uses top-left origin percentages matching CSS `left/top/width/height`, with deterministic
 * bidirectional conversion to bottom-left PDF point rectangles.
 */

export interface NormalizedSignatureBox {
  /** Left offset in percentage of container width (0..100). */
  x: number;
  /** Top offset in percentage of container height (0..100). */
  y: number;
  /** Width in percentage of container width (0..100). */
  width: number;
  /** Height in percentage of container height (0..100). */
  height: number;
}

export interface NormalizedSignaturePlacement {
  signature?: NormalizedSignatureBox;
  stamp?: NormalizedSignatureBox;
}

export type SignatureResizeHandle = 'nw' | 'ne' | 'sw' | 'se';

export interface PdfBottomLeftBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

const DEFAULT_MIN_WIDTH_PCT = 4;
const DEFAULT_MIN_HEIGHT_PCT = 2;
const DEFAULT_MAX_WIDTH_PCT = 75;
const DEFAULT_MAX_HEIGHT_PCT = 50;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const round2 = (value: number): number => Math.round(value * 100) / 100;

export const clampNormalizedBox = (
  box: NormalizedSignatureBox,
  limits?: {
    minWidth?: number;
    minHeight?: number;
    maxWidth?: number;
    maxHeight?: number;
  }
): NormalizedSignatureBox => {
  const minW = limits?.minWidth ?? DEFAULT_MIN_WIDTH_PCT;
  const minH = limits?.minHeight ?? DEFAULT_MIN_HEIGHT_PCT;
  const maxW = limits?.maxWidth ?? DEFAULT_MAX_WIDTH_PCT;
  const maxH = limits?.maxHeight ?? DEFAULT_MAX_HEIGHT_PCT;

  const width = clamp(box.width, minW, Math.min(100, maxW));
  const height = clamp(box.height, minH, Math.min(100, maxH));
  const x = clamp(box.x, 0, Math.max(0, 100 - width));
  const y = clamp(box.y, 0, Math.max(0, 100 - height));

  return {
    x: round2(x),
    y: round2(y),
    width: round2(width),
    height: round2(height),
  };
};

export const moveNormalizedBox = (
  box: NormalizedSignatureBox,
  deltaXPct: number,
  deltaYPct: number
): NormalizedSignatureBox =>
  clampNormalizedBox({
    ...box,
    x: box.x + deltaXPct,
    y: box.y + deltaYPct,
  });

export const resizeNormalizedBox = (
  box: NormalizedSignatureBox,
  handle: SignatureResizeHandle,
  deltaXPct: number,
  deltaYPct: number
): NormalizedSignatureBox => {
  const minW = DEFAULT_MIN_WIDTH_PCT;
  const minH = DEFAULT_MIN_HEIGHT_PCT;
  const maxW = DEFAULT_MAX_WIDTH_PCT;
  const maxH = DEFAULT_MAX_HEIGHT_PCT;

  const right = box.x + box.width;
  const bottom = box.y + box.height;

  let nextX = box.x;
  let nextY = box.y;
  let nextW = box.width;
  let nextH = box.height;

  if (handle === 'se' || handle === 'ne') {
    nextW = clamp(box.width + deltaXPct, minW, Math.min(maxW, 100 - box.x));
  } else {
    nextW = clamp(box.width - deltaXPct, minW, Math.min(maxW, right));
    nextX = right - nextW;
  }

  if (handle === 'se' || handle === 'sw') {
    nextH = clamp(box.height + deltaYPct, minH, Math.min(maxH, 100 - box.y));
  } else {
    nextH = clamp(box.height - deltaYPct, minH, Math.min(maxH, bottom));
    nextY = bottom - nextH;
  }

  return clampNormalizedBox({
    x: nextX,
    y: nextY,
    width: nextW,
    height: nextH,
  });
};

export const pdfBottomLeftRectToNormalizedBox = (
  rect: PdfBottomLeftBox,
  pageWidth: number,
  pageHeight: number
): NormalizedSignatureBox =>
  clampNormalizedBox(
    {
      x: (rect.x / pageWidth) * 100,
      y: ((pageHeight - rect.y - rect.height) / pageHeight) * 100,
      width: (rect.width / pageWidth) * 100,
      height: (rect.height / pageHeight) * 100,
    },
    { minWidth: 1, minHeight: 1, maxWidth: 100, maxHeight: 100 }
  );

export const normalizedBoxToPdfBottomLeftRect = (
  box: NormalizedSignatureBox,
  pageWidth: number,
  pageHeight: number
): PdfBottomLeftBox => {
  const width = (box.width / 100) * pageWidth;
  const height = (box.height / 100) * pageHeight;
  const x = (box.x / 100) * pageWidth;
  const y = pageHeight - ((box.y + box.height) / 100) * pageHeight;
  return { x, y, width, height };
};

/**
 * Builds clean default independent boxes for Firma and Timbre on a PDF page.
 * When both assets are present in a single shared rectangle, splits them cleanly side-by-side
 * so the user immediately sees and drags each one independently without overlap.
 */
export const buildDefaultNormalizedPlacement = (
  defaultRect: PdfBottomLeftBox,
  pageWidth: number,
  pageHeight: number,
  options?: {
    stampRect?: PdfBottomLeftBox;
    hasSignature?: boolean;
    hasStamp?: boolean;
  }
): { signature: NormalizedSignatureBox; stamp: NormalizedSignatureBox } => {
  const hasSig = options?.hasSignature ?? true;
  const hasStamp = options?.hasStamp ?? true;

  if (options?.stampRect) {
    return {
      signature: pdfBottomLeftRectToNormalizedBox(defaultRect, pageWidth, pageHeight),
      stamp: pdfBottomLeftRectToNormalizedBox(options.stampRect, pageWidth, pageHeight),
    };
  }

  const fullBox = pdfBottomLeftRectToNormalizedBox(defaultRect, pageWidth, pageHeight);
  if (hasSig && hasStamp) {
    const gap = Math.min(1.2, fullBox.width * 0.04);
    const sigW = (fullBox.width - gap) * 0.54;
    const stampW = fullBox.width - gap - sigW;
    return {
      signature: clampNormalizedBox(
        { x: fullBox.x, y: fullBox.y, width: sigW, height: fullBox.height },
        { minWidth: 1, minHeight: 1, maxWidth: 100, maxHeight: 100 }
      ),
      stamp: clampNormalizedBox(
        { x: fullBox.x + sigW + gap, y: fullBox.y, width: stampW, height: fullBox.height },
        { minWidth: 1, minHeight: 1, maxWidth: 100, maxHeight: 100 }
      ),
    };
  }

  return {
    signature: fullBox,
    stamp: fullBox,
  };
};

export interface InlineSignatureTransform {
  x: number;
  y: number;
  height: number;
}

export const clampInlineSignatureTransform = (
  value: InlineSignatureTransform,
  bounds?: {
    minX?: number;
    maxX?: number;
    minY?: number;
    maxY?: number;
    minHeight?: number;
    maxHeight?: number;
  }
): InlineSignatureTransform => ({
  x: Math.round(clamp(value.x, bounds?.minX ?? -260, bounds?.maxX ?? 340)),
  y: Math.round(clamp(value.y, bounds?.minY ?? -120, bounds?.maxY ?? 120)),
  height: Math.round(clamp(value.height, bounds?.minHeight ?? 18, bounds?.maxHeight ?? 130)),
});
