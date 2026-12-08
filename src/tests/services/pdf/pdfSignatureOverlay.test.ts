import { describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  computeSignatureAndStampPlacements,
  drawSignatureAndStampOnPdfPage,
  topLeftRectToBottomLeft,
} from '@/services/pdf/pdfSignatureOverlay';
import { findOpaqueBounds, removeNearWhiteBackgroundPixels } from '@/utils/signatureImageUtils';

const SAMPLE_PNG = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9foAAAAASUVORK5CYII=',
    'base64'
  )
);

describe('pdfSignatureOverlay & signatureImageUtils', () => {
  it('converts top-left rectangles to bottom-left PDF points accurately', () => {
    expect(topLeftRectToBottomLeft(792, [90, 662, 176, 45])).toEqual({
      x: 90,
      y: 85,
      width: 176,
      height: 45,
    });
  });

  it('places signature and stamp side by side inside wide boxes without exceeding bounds', () => {
    const rect = { x: 100, y: 80, width: 180, height: 45 };
    const result = computeSignatureAndStampPlacements(
      rect,
      { width: 400, height: 150 },
      { width: 200, height: 200 }
    );
    expect(result.signature).toBeDefined();
    expect(result.stamp).toBeDefined();
    const sig = result.signature!;
    const stamp = result.stamp!;
    expect(sig.x).toBeGreaterThanOrEqual(rect.x);
    expect(stamp.x).toBeGreaterThan(sig.x + sig.width);
    expect(stamp.x + stamp.width).toBeLessThanOrEqual(rect.x + rect.width + 0.01);
    expect(sig.y).toBeGreaterThanOrEqual(rect.y);
    expect(sig.y + sig.height).toBeLessThanOrEqual(rect.y + rect.height + 0.01);
    expect(stamp.y).toBeGreaterThanOrEqual(rect.y);
    expect(stamp.y + stamp.height).toBeLessThanOrEqual(rect.y + rect.height + 0.01);
  });

  it('stacks signature above stamp inside tall/narrow boxes without clipping', () => {
    const rect = { x: 20, y: 20, width: 40, height: 50 };
    const result = computeSignatureAndStampPlacements(
      rect,
      { width: 100, height: 40 },
      { width: 100, height: 60 }
    );
    expect(result.signature!.y).toBeGreaterThan(result.stamp!.y + result.stamp!.height);
    expect(result.signature!.y + result.signature!.height).toBeLessThanOrEqual(
      rect.y + rect.height + 0.01
    );
  });

  it('embeds signature and stamp PNGs onto a PDF page cleanly, including custom per-asset rects', async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([612, 792]);
    const drew = await drawSignatureAndStampOnPdfPage(
      pdf,
      page,
      { x: 90, y: 85, width: 176, height: 45 },
      {
        signaturePng: SAMPLE_PNG,
        stampPng: SAMPLE_PNG,
        signatureRect: { x: 120, y: 200, width: 140, height: 40 },
        stampRect: { x: 320, y: 180, width: 150, height: 60 },
      }
    );
    expect(drew).toBe(true);
    const saved = await pdf.save();
    expect(saved.byteLength).toBeGreaterThan(500);
  });

  it('keeps an unpositioned stamp inside the default rect when only signatureRect was customized', async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([612, 792]);
    const drawImageSpy = vi.spyOn(page, 'drawImage');
    const defaultRect = { x: 90, y: 85, width: 176, height: 45 };
    const customSignatureRect = { x: 380, y: 400, width: 140, height: 40 };

    await drawSignatureAndStampOnPdfPage(pdf, page, defaultRect, {
      signaturePng: SAMPLE_PNG,
      stampPng: SAMPLE_PNG,
      signatureRect: customSignatureRect,
      stampRect: undefined,
    });

    expect(drawImageSpy).toHaveBeenCalledTimes(2);
    const sigDrawOptions = drawImageSpy.mock.calls[0]?.[1];
    const stampDrawOptions = drawImageSpy.mock.calls[1]?.[1];
    expect(sigDrawOptions?.x).toBeGreaterThanOrEqual(customSignatureRect.x);
    expect(stampDrawOptions?.x).toBeGreaterThanOrEqual(defaultRect.x);
    expect(stampDrawOptions?.x).toBeLessThanOrEqual(defaultRect.x + defaultRect.width);
    expect(stampDrawOptions?.y).toBeGreaterThanOrEqual(defaultRect.y);
    expect(stampDrawOptions?.y).toBeLessThanOrEqual(defaultRect.y + defaultRect.height);
  });

  it('removes near-white neutral background pixels while preserving colored ink and finds tight bounds', () => {
    // 3x1 pixels: pure white background, blue stamp ink, dark black pen stroke
    const pixels = new Uint8ClampedArray([
      250,
      250,
      250,
      255, // near-white -> transparent
      30,
      80,
      210,
      255, // blue ink -> preserved
      15,
      15,
      20,
      255, // black pen -> preserved
    ]);
    removeNearWhiteBackgroundPixels(pixels);
    expect(pixels[3]).toBe(0);
    expect(pixels[7]).toBe(255);
    expect(pixels[11]).toBe(255);

    const bounds = findOpaqueBounds(pixels, 3, 1, 0);
    expect(bounds).toEqual({ x: 1, y: 0, width: 2, height: 1 });
  });
});
