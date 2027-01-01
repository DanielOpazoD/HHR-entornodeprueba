import { useEffect, useState } from 'react';

export interface RadialPoint {
  x: number;
  y: number;
}

/**
 * Tracks an anchored floating radial ring across scroll and resize frames,
 * closing it automatically once the anchor scrolls off screen or disconnects.
 */
export const useAnchoredRadialRing = (
  anchor: HTMLElement,
  measureCenter: (anchor: HTMLElement) => RadialPoint,
  onClose: () => void
): RadialPoint => {
  const [center, setCenter] = useState(() => measureCenter(anchor));

  useEffect(() => {
    let frame = 0;
    const follow = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const box = anchor.getBoundingClientRect();
        const offScreen =
          box.bottom <= 0 ||
          box.right <= 0 ||
          box.top >= window.innerHeight ||
          box.left >= window.innerWidth;
        if (offScreen || !anchor.isConnected) onClose();
        else setCenter(measureCenter(anchor));
      });
    };
    window.addEventListener('resize', follow);
    window.addEventListener('scroll', follow, { capture: true, passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', follow);
      window.removeEventListener('scroll', follow, { capture: true });
    };
  }, [anchor, measureCenter, onClose]);

  return center;
};
