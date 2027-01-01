// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  LIGHTBOX_MAX_SCALE,
  LIGHTBOX_MIN_SCALE,
  useImageLightboxZoom,
} from '@/features/wound-care/hooks/useImageLightboxZoom';

describe('useImageLightboxZoom', () => {
  it('clamps scale within bounds and tracks zoomed state', () => {
    const { result } = renderHook(() => useImageLightboxZoom({ idleCursor: 'zoom-in' }));
    expect(result.current.scale).toBe(LIGHTBOX_MIN_SCALE);
    expect(result.current.isZoomed).toBe(false);
    expect(result.current.style.cursor).toBe('zoom-in');

    act(() => result.current.zoomIn());
    expect(result.current.scale).toBe(1.5);
    expect(result.current.isZoomed).toBe(true);
    expect(result.current.style.cursor).toBe('grab');

    act(() => result.current.setZoom(99));
    expect(result.current.scale).toBe(LIGHTBOX_MAX_SCALE);

    act(() => result.current.setZoom(0.1));
    expect(result.current.scale).toBe(LIGHTBOX_MIN_SCALE);
    expect(result.current.isZoomed).toBe(false);
  });

  it('rotates in 90-degree increments and distinguishes resetZoom from full reset', () => {
    const { result } = renderHook(() => useImageLightboxZoom());

    act(() => {
      result.current.setZoom(2);
      result.current.rotateClockwise();
    });
    expect(result.current.rotation).toBe(90);
    expect(result.current.style.transform).toContain('rotate(90deg)');

    act(() => result.current.resetZoom());
    expect(result.current.scale).toBe(1);
    expect(result.current.rotation).toBe(90);

    act(() => result.current.reset());
    expect(result.current.scale).toBe(1);
    expect(result.current.rotation).toBe(0);
    expect(result.current.style.transform).not.toContain('rotate(');
  });
});
