import { useEffect, useRef } from 'react';
import type { LoginBackgroundMode } from '@/hooks/controllers/loginBackgroundModeController';
import {
  createFireworks,
  drawFireworks,
  FIREWORKS_HEIGHT,
  FIREWORKS_WIDTH,
  stepFireworks,
} from './loginFireworksFrame';

const FRAME_INTERVAL_MS = 40;

/**
 * Decorative New Year fireworks over the login painting. Loaded only on the celebration days,
 * never painted with reduced motion or in a hidden tab, and frozen while sign-in completes so
 * the main thread stays free for auth and bootstrap work.
 */
export default function LoginNewYearFireworks({
  mode,
  paused,
  position,
}: {
  mode: LoginBackgroundMode;
  paused: boolean;
  position?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pausedRef = useRef(paused);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    const surface = canvas.current;
    if (!surface || !window.matchMedia) return;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const show = createFireworks();
    let frameId: number | undefined;

    // `object-cover` crops the painting to the panel; tell the show which part is on screen.
    const measure = () => {
      const { width, height } = surface.getBoundingClientRect();
      if (!width || !height) return;
      const scale = Math.max(width / FIREWORKS_WIDTH, height / FIREWORKS_HEIGHT);
      const [x = 50, y = 50] = window
        .getComputedStyle(surface)
        .objectPosition.split(' ')
        .map(part => Number.parseFloat(part));
      const visibleWidth = width / scale;
      const left = (FIREWORKS_WIDTH - visibleWidth) * ((Number.isFinite(x) ? x : 50) / 100);
      const top = (FIREWORKS_HEIGHT - height / scale) * ((Number.isFinite(y) ? y : 50) / 100);
      show.view = { left, right: left + visibleWidth, top };
    };

    const stopLoop = () => {
      if (frameId !== undefined) {
        window.cancelAnimationFrame(frameId);
        frameId = undefined;
      }
    };

    const sync = () => {
      stopLoop();
      const ctx = motion.matches || document.hidden ? null : surface.getContext('2d');
      if (!ctx) {
        surface.hidden = true;
        return;
      }
      surface.hidden = false;
      measure();
      let previous = performance.now();

      const step = (now: number) => {
        if (motion.matches || document.hidden) {
          stopLoop();
          return;
        }
        if (now - previous >= FRAME_INTERVAL_MS) {
          if (!pausedRef.current) {
            stepFireworks(show, (now - previous) / 1000, mode);
            drawFireworks(ctx, show, mode);
          }
          previous = now;
        }
        frameId = window.requestAnimationFrame(step);
      };

      frameId = window.requestAnimationFrame(step);
    };

    sync();
    motion.addEventListener('change', sync);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('resize', measure);
    return () => {
      stopLoop();
      window.removeEventListener('resize', measure);
      motion.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [mode, position]);

  return (
    <canvas
      ref={canvas}
      style={{ objectPosition: position }}
      width={FIREWORKS_WIDTH}
      height={FIREWORKS_HEIGHT}
      aria-hidden="true"
      data-testid="login-new-year-fireworks"
      className="pointer-events-none absolute inset-0 h-full w-full object-cover object-[58%_center] [image-rendering:pixelated] lg:object-center"
    />
  );
}
