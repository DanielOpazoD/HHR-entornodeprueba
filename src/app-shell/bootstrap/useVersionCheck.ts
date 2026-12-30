import { useEffect } from 'react';
import { reconcileBootstrapRuntime } from '@/app-shell/bootstrap/bootstrapAppRuntime';
import { ACTIVITY_EVENTS } from '@/constants/security';
import { versionCheckLogger } from '@/hooks/hookLoggers';
import {
  getAvailableBuildUpdate,
  markChunkLoadUpdateSuspected,
} from '@/shared/runtime/appBuildUpdateSignal';

// Paste, autofill and speech input can change a field without a key or pointer event.
const VERSION_ACTIVITY_EVENTS = [...ACTIVITY_EVENTS, 'input'];
const VERSION_CHECK_DELAY_MS = 1000;
const VERSION_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const VERSION_CHECK_DEDUP_WINDOW_MS = 30_000;

/**
 * Automatic reload waits until the tab has been idle with no unsaved edits, while detection still
 * probes `/version.json` on focus, reconnect and periodic intervals so active users immediately
 * see the non-blocking update banner and can click «Actualizar» whenever convenient.
 */
export const VERSION_RELOAD_IDLE_MS = 10 * 60 * 1000;

export const useVersionCheck = (): void => {
  useEffect(() => {
    let lastActivityAt = 0;
    let mounted = true;
    const onActivity = () => {
      lastActivityAt = Date.now();
    };

    const canCheckVersion = () =>
      mounted && navigator.onLine && document.visibilityState !== 'hidden';

    const canAutoReload = () =>
      canCheckVersion() &&
      Date.now() - lastActivityAt >= VERSION_RELOAD_IDLE_MS &&
      !document.querySelector('[data-unsaved-changes="true"]');

    const runCheck = async ({ skipWhenUpdateAlreadySignaled = false } = {}) => {
      if (!canCheckVersion()) return;
      // Avoid redundant focus/visibility probes once the banner is already visible for an active user.
      if (skipWhenUpdateAlreadySignaled && !canAutoReload() && getAvailableBuildUpdate() !== null) {
        return;
      }
      try {
        // Asked again once version.json answers: the person may have resumed editing meanwhile.
        await reconcileBootstrapRuntime({
          canReloadForNewVersion: canAutoReload,
          // Focus and visibility often fire together. Only confirmed matches are reused.
          minRevalidateIntervalMs: VERSION_CHECK_DEDUP_WINDOW_MS,
        });
      } catch (error) {
        versionCheckLogger.warn('Check failed (offline?)', error);
      }
    };

    const checkVersion = () => {
      void runCheck();
    };
    const checkVersionOnPassiveResume = () => {
      void runCheck({ skipWhenUpdateAlreadySignaled: true });
    };
    const handlePreloadError = () => {
      if (!mounted || !navigator.onLine) return;
      markChunkLoadUpdateSuspected();
      void reconcileBootstrapRuntime({
        canReloadForNewVersion: () => false,
      }).catch(error => {
        versionCheckLogger.warn('Post-preload version check failed', error);
      });
    };

    const timeoutId = window.setTimeout(checkVersion, VERSION_CHECK_DELAY_MS);
    const intervalId = window.setInterval(checkVersion, VERSION_CHECK_INTERVAL_MS);

    // Capture also sees scrolling inside panels, which does not bubble to the window.
    const activityOptions = { capture: true, passive: true } as const;
    VERSION_ACTIVITY_EVENTS.forEach(event =>
      window.addEventListener(event, onActivity, activityOptions)
    );
    window.addEventListener('focus', checkVersionOnPassiveResume);
    window.addEventListener('online', checkVersion);
    window.addEventListener('vite:preloadError', handlePreloadError);
    document.addEventListener('visibilitychange', checkVersionOnPassiveResume);

    return () => {
      mounted = false;
      window.clearTimeout(timeoutId);
      window.clearInterval(intervalId);
      VERSION_ACTIVITY_EVENTS.forEach(event =>
        window.removeEventListener(event, onActivity, activityOptions)
      );
      window.removeEventListener('focus', checkVersionOnPassiveResume);
      window.removeEventListener('online', checkVersion);
      window.removeEventListener('vite:preloadError', handlePreloadError);
      document.removeEventListener('visibilitychange', checkVersionOnPassiveResume);
    };
  }, []);
};
