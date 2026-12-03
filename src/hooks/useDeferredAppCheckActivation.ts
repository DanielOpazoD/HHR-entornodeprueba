import { useEffect, useRef } from 'react';
import { defaultFirebaseConfigRuntimeAdapter } from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';
import { scheduleWhenIdle } from '@/shared/runtime/deferredIdleSchedule';

const DEFAULT_IDLE_TIMEOUT_MS = 1_500;

export interface UseDeferredAppCheckActivationOptions {
  /** Whether App Check activation is eligible on the current route/state. */
  enabled: boolean;
  /** True once critical startup reads (such as opening census remote confirmation) have settled. */
  ready: boolean;
  /** Skip idle deferral and activate immediately once `enabled && ready`. */
  immediate?: boolean;
  /** Bounded fallback delay (ms) while `enabled && !ready` so offline/slow tabs never starve. */
  fallbackMs?: number;
  /** Maximum browser idle wait (ms) once `ready` becomes true. */
  idleTimeoutMs?: number;
  /** Custom activator override for unit testing. */
  activate?: () => Promise<unknown> | void;
}

const defaultActivateAppCheck = (): Promise<unknown> =>
  defaultFirebaseConfigRuntimeAdapter.activateAppCheck?.() ?? Promise.resolve(null);

/**
 * Defers Firebase App Check activation off the critical census startup path so
 * Firestore's opening Listen/channel connects immediately without waiting on
 * reCAPTCHA Enterprise script/iframe bootstrap.
 */
export const useDeferredAppCheckActivation = ({
  enabled,
  ready,
  immediate = false,
  fallbackMs,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  activate = defaultActivateAppCheck,
}: UseDeferredAppCheckActivationOptions): void => {
  const triggeredRef = useRef(false);

  useEffect(() => {
    if (!enabled || triggeredRef.current) {
      return undefined;
    }

    const triggerOnce = () => {
      if (triggeredRef.current) return;
      triggeredRef.current = true;
      void Promise.resolve(activate()).catch(() => undefined);
    };

    if (ready) {
      if (immediate) {
        triggerOnce();
        return undefined;
      }
      return scheduleWhenIdle(triggerOnce, idleTimeoutMs);
    }

    if (typeof fallbackMs === 'number' && fallbackMs > 0) {
      let cancelIdle: (() => void) | undefined;
      const timeoutId = window.setTimeout(() => {
        cancelIdle = scheduleWhenIdle(triggerOnce, idleTimeoutMs);
      }, fallbackMs);
      return () => {
        window.clearTimeout(timeoutId);
        cancelIdle?.();
      };
    }

    return undefined;
  }, [activate, enabled, fallbackMs, idleTimeoutMs, immediate, ready]);
};
