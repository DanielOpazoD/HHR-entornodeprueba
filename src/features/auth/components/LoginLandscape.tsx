import { useEffect, useRef } from 'react';
import {
  type LoginBackgroundMode,
  resolveLoginBackgroundImage,
} from '@/hooks/controllers/loginBackgroundModeController';
import { drawLandscape } from './loginLandscapeFrame';

const FRAME_INTERVAL_MS = 100;

export function LoginLandscape({
  mode,
  signingIn,
  position,
}: {
  mode: LoginBackgroundMode;
  signingIn: boolean;
  position?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pulse = useRef(-Infinity);
  const signingInRef = useRef(signingIn);

  useEffect(() => {
    signingInRef.current = signingIn;
    pulse.current = signingIn ? performance.now() : -Infinity;
  }, [signingIn]);

  useEffect(() => {
    const surface = canvas.current;
    if (!surface || !window.matchMedia) return;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const photo = new Image();
    let frameId: number | undefined;
    let elapsed = 0;

    const stopLoop = () => {
      if (frameId !== undefined) {
        window.cancelAnimationFrame(frameId);
        frameId = undefined;
      }
    };

    const sync = () => {
      stopLoop();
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
      let lastPaint = -Infinity;

      const paint = (now: number) => {
        elapsed += (now - previous) / 1000;
        previous = now;
        lastPaint = now;
        const pulseSeconds = (now - pulse.current) / 1000;
        drawLandscape(ctx, photo, mode, elapsed, pulseSeconds);
      };

      const step = (now: number) => {
        if (motion.matches || document.hidden) {
          stopLoop();
          return;
        }
        // Keep the 1 s lantern confirmation pulse, then pause repainting while sign-in completes
        // so the main thread stays free for auth/bootstrap work.
        const pulseSeconds = (now - pulse.current) / 1000;
        if (!signingInRef.current || pulseSeconds < 1) {
          if (now - lastPaint >= FRAME_INTERVAL_MS) {
            paint(now);
          }
        } else {
          previous = now;
        }
        frameId = window.requestAnimationFrame(step);
      };

      paint(previous);
      frameId = window.requestAnimationFrame(step);
    };

    photo.onload = sync;
    sync();
    motion.addEventListener('change', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      stopLoop();
      photo.onload = null;
      motion.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [mode]);

  return (
    <canvas
      key={mode}
      ref={canvas}
      style={{ objectPosition: position }}
      width={1672}
      height={941}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full object-cover object-[58%_center] lg:object-center"
    />
  );
}
