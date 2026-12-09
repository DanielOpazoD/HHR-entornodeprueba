import { useEffect, useState } from 'react';
import { scheduleWhenIdle, supportsIdleCallback } from '@/shared/runtime/deferredIdleSchedule';

export const useDeferredCensusEnhancement = (enabled: boolean): boolean => {
  const [isDeferredEnabled, setIsDeferredEnabled] = useState(false);

  useEffect(() => {
    // Yield to browser paint + idle on real browsers so the first census frame
    // renders occupied beds before mounting below-the-fold sections and secondary
    // badge queries. Keep deterministic setTimeout(0) when idle callbacks are absent.
    if (supportsIdleCallback() && typeof window.requestAnimationFrame === 'function') {
      let cancelIdle: (() => void) | null = null;
      const rafId = window.requestAnimationFrame(() => {
        cancelIdle = scheduleWhenIdle(() => {
          setIsDeferredEnabled(enabled);
        }, 400);
      });
      return () => {
        window.cancelAnimationFrame(rafId);
        cancelIdle?.();
      };
    }

    const timeoutId = window.setTimeout(() => {
      setIsDeferredEnabled(enabled);
    }, 0);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [enabled]);

  return enabled && isDeferredEnabled;
};
