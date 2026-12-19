import { useCallback, useRef, useState, type CSSProperties } from 'react';
import type {
  PointerEvent as ReactPointerEvent,
  TouchEvent as ReactTouchEvent,
  WheelEvent as ReactWheelEvent,
} from 'react';

export const LIGHTBOX_MIN_SCALE = 1;
export const LIGHTBOX_MAX_SCALE = 5;
export const LIGHTBOX_SCALE_STEP = 0.5;

export interface ImageLightboxZoomOptions {
  idleCursor?: CSSProperties['cursor'];
}

export interface ImageLightboxZoom {
  scale: number;
  rotation: number;
  isZoomed: boolean;
  isPanning: boolean;
  style: CSSProperties;
  reset: () => void;
  resetZoom: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  setZoom: (nextScale: number) => void;
  rotateClockwise: () => void;
  handlers: {
    onWheel: (e: ReactWheelEvent) => void;
    onPointerDown: (e: ReactPointerEvent) => void;
    onPointerMove: (e: ReactPointerEvent) => void;
    onPointerUp: (e: ReactPointerEvent) => void;
    onPointerCancel: (e: ReactPointerEvent) => void;
    onTouchMove: (e: ReactTouchEvent) => void;
    onTouchEnd: () => void;
  };
}

const clampScale = (value: number): number =>
  Math.max(LIGHTBOX_MIN_SCALE, Math.min(LIGHTBOX_MAX_SCALE, value));

/**
 * Shared zoom, pan, pinch-to-zoom, and 90-degree rotation state for clinical image lightboxes
 * (wound-care photographs and prescription scans). Call `reset()` when switching images.
 */
export const useImageLightboxZoom = (options: ImageLightboxZoomOptions = {}): ImageLightboxZoom => {
  const { idleCursor = 'default' } = options;
  const [scale, setScaleState] = useState(LIGHTBOX_MIN_SCALE);
  const [rotation, setRotation] = useState(0);
  const [translate, setTranslate] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const isDragging = useRef(false);
  const dragStart = useRef({ x: 0, y: 0 });
  const lastTranslate = useRef({ x: 0, y: 0 });
  const lastPinchDist = useRef<number | null>(null);

  const resetZoom = useCallback(() => {
    setScaleState(LIGHTBOX_MIN_SCALE);
    setTranslate({ x: 0, y: 0 });
    lastPinchDist.current = null;
  }, []);

  const reset = useCallback(() => {
    setScaleState(LIGHTBOX_MIN_SCALE);
    setRotation(0);
    setTranslate({ x: 0, y: 0 });
    lastPinchDist.current = null;
  }, []);

  const setZoom = useCallback((nextScale: number) => {
    const clamped = clampScale(nextScale);
    setScaleState(clamped);
    if (clamped <= LIGHTBOX_MIN_SCALE) setTranslate({ x: 0, y: 0 });
  }, []);

  const zoomIn = useCallback(() => {
    setScaleState(s => clampScale(s + LIGHTBOX_SCALE_STEP));
  }, []);

  const zoomOut = useCallback(() => {
    setScaleState(s => {
      const next = clampScale(s - LIGHTBOX_SCALE_STEP);
      if (next <= LIGHTBOX_MIN_SCALE) setTranslate({ x: 0, y: 0 });
      return next;
    });
  }, []);

  const rotateClockwise = useCallback(() => {
    setRotation(r => (r + 90) % 360);
  }, []);

  const handleWheel = useCallback(
    (e: ReactWheelEvent) => {
      e.preventDefault();
      if (e.deltaY < 0) zoomIn();
      else zoomOut();
    },
    [zoomIn, zoomOut]
  );

  const handlePointerDown = useCallback(
    (e: ReactPointerEvent) => {
      if (scale <= LIGHTBOX_MIN_SCALE) return;
      isDragging.current = true;
      setIsPanning(true);
      dragStart.current = { x: e.clientX, y: e.clientY };
      lastTranslate.current = { ...translate };
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    },
    [scale, translate]
  );

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent) => {
      if (!isDragging.current || scale <= LIGHTBOX_MIN_SCALE) return;
      setTranslate({
        x: lastTranslate.current.x + (e.clientX - dragStart.current.x),
        y: lastTranslate.current.y + (e.clientY - dragStart.current.y),
      });
    },
    [scale]
  );

  const handlePointerUp = useCallback((e: ReactPointerEvent) => {
    const target = e.currentTarget as HTMLElement;
    if (target.hasPointerCapture?.(e.pointerId)) {
      target.releasePointerCapture(e.pointerId);
    }
    isDragging.current = false;
    setIsPanning(false);
  }, []);

  const handleTouchMove = useCallback((e: ReactTouchEvent) => {
    const firstTouch = e.touches[0];
    const secondTouch = e.touches[1];
    if (e.touches.length !== 2 || !firstTouch || !secondTouch) return;
    e.preventDefault();
    const dist = Math.hypot(
      firstTouch.clientX - secondTouch.clientX,
      firstTouch.clientY - secondTouch.clientY
    );
    if (lastPinchDist.current !== null) {
      const delta = dist - lastPinchDist.current;
      setScaleState(s => {
        const next = clampScale(s + delta * 0.01);
        if (next <= LIGHTBOX_MIN_SCALE) setTranslate({ x: 0, y: 0 });
        return next;
      });
    }
    lastPinchDist.current = dist;
  }, []);

  const handleTouchEnd = useCallback(() => {
    lastPinchDist.current = null;
  }, []);

  const isZoomed = scale > LIGHTBOX_MIN_SCALE;
  const rotationSuffix = rotation !== 0 ? ` rotate(${rotation}deg)` : '';

  const style: CSSProperties = {
    transform: `translate(${translate.x}px, ${translate.y}px) scale(${scale})${rotationSuffix}`,
    transition: isPanning ? 'none' : 'transform 150ms ease-out',
    cursor: isZoomed ? (isPanning ? 'grabbing' : 'grab') : idleCursor,
  };

  return {
    scale,
    rotation,
    isZoomed,
    isPanning,
    style,
    reset,
    resetZoom,
    zoomIn,
    zoomOut,
    setZoom,
    rotateClockwise,
    handlers: {
      onWheel: handleWheel,
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: handlePointerUp,
      onPointerCancel: handlePointerUp,
      onTouchMove: handleTouchMove,
      onTouchEnd: handleTouchEnd,
    },
  };
};
