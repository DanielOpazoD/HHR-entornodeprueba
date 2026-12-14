import { useEffect, useRef } from 'react';
import {
  type LoginBackgroundMode,
  resolveLoginBackgroundImage,
} from '@/hooks/controllers/loginBackgroundModeController';
import { drawLandscape } from './loginLandscapeFrame';

export function LoginLandscape({
  mode,
  signingIn,
}: {
  mode: LoginBackgroundMode;
  signingIn: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pulse = useRef(-Infinity);

  useEffect(() => {
    pulse.current = signingIn ? performance.now() : -Infinity;
  }, [signingIn]);

  useEffect(() => {
    const surface = canvas.current;
    if (!surface || !window.matchMedia) return;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const photo = new Image();
    let timer: number | undefined;
    let elapsed = 0;

    const sync = () => {
      window.clearInterval(timer);
      if (motion.matches || document.hidden) {
        surface.hidden = true;
        return;
      }
      if (!photo.src) {
        photo.src = resolveLoginBackgroundImage(mode);
        return;
      }
      if (!photo.complete || !photo.naturalWidth) return;
      const ctx = surface.getContext('2d');
      if (!ctx) return;
      surface.hidden = false;
      ctx.imageSmoothingEnabled = false;
      let previous = performance.now();
      const paint = () => {
        const now = performance.now();
        elapsed += (now - previous) / 1000;
        previous = now;
        drawLandscape(ctx, photo, mode, elapsed, (now - pulse.current) / 1000);
      };
      paint();
      timer = window.setInterval(paint, 100);
    };

    photo.onload = sync;
    sync();
    motion.addEventListener('change', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(timer);
      photo.onload = null;
      motion.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [mode]);

  return (
    <canvas
      key={mode}
      ref={canvas}
      width={1672}
      height={941}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full object-cover object-[58%_center] lg:object-center"
    />
  );
}
