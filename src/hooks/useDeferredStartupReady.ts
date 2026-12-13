import { useEffect, useState } from 'react';
import { scheduleWhenIdle, supportsIdleCallback } from '@/shared/runtime/deferredIdleSchedule';

const DEFAULT_CENSUS_STARTUP_FALLBACK_MS = 1_500;

/**
 * Returns true once the browser reaches idle (bounded by `timeoutMs`) after `enabled`
 * becomes true. Sticky once unlocked so subsequent re-renders never re-suspend work.
 */
export const useIdleReady = (enabled = true, timeoutMs = 400): boolean => {
  const [idleReady, setIdleReady] = useState<boolean>(() => !supportsIdleCallback());

  useEffect(() => {
    if (!enabled || idleReady) {
      return undefined;
    }

    return scheduleWhenIdle(() => {
      setIdleReady(true);
    }, timeoutMs);
  }, [enabled, idleReady, timeoutMs]);

  return enabled && idleReady;
};

/**
 * Sticky startup gate for secondary authenticated subsystems ("census first"):
 * stays false while the opening census day is still loading so IndexedDB, the
 * main thread and Firestore's WebChannel serve today's census without contention.
 * Unlocks immediately once `isCensusSettled` becomes true, or after `fallbackMs`
 * so slow or offline sessions never starve secondary features.
 */
export const useCensusStartupReady = (
  isCensusSettled: boolean,
  fallbackMs = DEFAULT_CENSUS_STARTUP_FALLBACK_MS
): boolean => {
  const [unlocked, setUnlocked] = useState<boolean>(() => isCensusSettled);

  if (isCensusSettled && !unlocked) {
    setUnlocked(true);
  }

  useEffect(() => {
    if (unlocked || isCensusSettled) {
      return undefined;
    }

    const timeoutId = window.setTimeout(() => {
      setUnlocked(true);
    }, fallbackMs);

    return () => window.clearTimeout(timeoutId);
  }, [isCensusSettled, unlocked, fallbackMs]);

  return unlocked || isCensusSettled;
};

// Optional network modules can wait on a cold offline start. Once mounted, keep
// them alive across disconnects so an open menu or edit is never lost.
export const useOnlineStartupReady = () => {
  const [ready, setReady] = useState(
    () => typeof navigator === 'undefined' || navigator.onLine !== false
  );
  useEffect(() => {
    if (ready) return;
    const resume = () => setReady(true);
    if (navigator.onLine) resume();
    else window.addEventListener('online', resume, { once: true });
    return () => window.removeEventListener('online', resume);
  }, [ready]);
  return ready;
};
