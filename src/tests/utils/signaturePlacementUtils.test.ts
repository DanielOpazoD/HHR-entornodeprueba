import { describe, expect, it } from 'vitest';
import {
  buildDefaultNormalizedPlacement,
  clampInlineSignatureTransform,
  moveNormalizedBox,
  normalizedBoxToPdfBottomLeftRect,
  pdfBottomLeftRectToNormalizedBox,
  resizeNormalizedBox,
} from '@/utils/signaturePlacementUtils';

describe('signaturePlacementUtils', () => {
  it('round-trips PDF bottom-left rectangles and normalized top-left percentage boxes', () => {
    const original = { x: 90, y: 85, width: 176, height: 45 };
    const normalized = pdfBottomLeftRectToNormalizedBox(original, 612, 792);
    const restored = normalizedBoxToPdfBottomLeftRect(normalized, 612, 792);
    expect(restored.x).toBeCloseTo(original.x, 0);
    expect(restored.y).toBeCloseTo(original.y, 0);
    expect(restored.width).toBeCloseTo(original.width, 0);
    expect(restored.height).toBeCloseTo(original.height, 0);
  });

  it('splits shared signature rect side-by-side when both signature and stamp exist', () => {
    const boxes = buildDefaultNormalizedPlacement(
      { x: 100, y: 100, width: 200, height: 50 },
      600,
      800,
      {
        hasSignature: true,
        hasStamp: true,
      }
    );
    expect(boxes.signature.x).toBeCloseTo(16.67, 1);
    expect(boxes.stamp.x).toBeGreaterThan(boxes.signature.x + boxes.signature.width);
    expect(boxes.stamp.x + boxes.stamp.width).toBeLessThanOrEqual(50.1);
  });

  it('moves boxes smoothly while clamping inside [0..100%] bounds', () => {
    const start = { x: 80, y: 85, width: 15, height: 10 };
    expect(moveNormalizedBox(start, 20, 20)).toEqual({ x: 85, y: 90, width: 15, height: 10 });
    expect(moveNormalizedBox(start, -100, -100)).toEqual({ x: 0, y: 0, width: 15, height: 10 });
  });

  it('resizes from all four corners while enforcing minimum and maximum dimensions', () => {
    const start = { x: 30, y: 40, width: 20, height: 10 };
    const biggerSE = resizeNormalizedBox(start, 'se', 10, 5);
    expect(biggerSE).toEqual({ x: 30, y: 40, width: 30, height: 15 });

    const movedNW = resizeNormalizedBox(start, 'nw', -5, -4);
    expect(movedNW).toEqual({ x: 25, y: 36, width: 25, height: 14 });

    const tiny = resizeNormalizedBox(start, 'se', -50, -50);
    expect(tiny.width).toBeGreaterThanOrEqual(4);
    expect(tiny.height).toBeGreaterThanOrEqual(2);
  });

  it('clamps inline DOM signature transforms cleanly', () => {
    expect(clampInlineSignatureTransform({ x: 999, y: -999, height: 2 })).toEqual({
      x: 340,
      y: -120,
      height: 18,
    });
  });
});
