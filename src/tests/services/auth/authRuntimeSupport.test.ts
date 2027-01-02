// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@/services/utils/loggerService';

import {
  clearRecentManualLogout,
  hasRecentManualLogout,
  markRecentManualLogout,
} from '@/services/auth/authLogoutState';
import {
  AUTH_BOOTSTRAP_TIMEOUTS_MS,
  resolveAuthBootstrapBudget,
} from '@/services/auth/authBootstrapBudgets';
import { mountFirebaseConfigWarning } from '@/services/auth/firebaseStartupWarningRenderer';
import {
  clearGoogleLoginAttemptHint,
  clearRecentAuthenticatedSessionHint,
  hasRecentGoogleLoginAttemptHint,
  hasPersistedFirebaseAuthHint,
  hasRecentAuthenticatedSessionHint,
  markGoogleLoginAttemptHint,
} from '@/services/auth/authStorageHints';

describe('authRuntimeSupport', () => {
  let loggerWarnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    loggerWarnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    window.sessionStorage.clear();
    window.localStorage.clear();
    document.body.innerHTML = '<div id="root"></div>';
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('tracks recent manual logout state and expires stale entries', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-22T20:00:00.000Z'));

    markRecentManualLogout();
    expect(hasRecentManualLogout()).toBe(true);

    vi.setSystemTime(new Date('2026-03-22T20:03:00.000Z'));
    expect(hasRecentManualLogout()).toBe(false);

    markRecentManualLogout();
    clearRecentManualLogout();
    expect(hasRecentManualLogout()).toBe(false);
  });

  it('treats blocked session storage as an unavailable logout hint', () => {
    const storageGetter = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('Storage blocked', 'SecurityError');
    });

    expect(() => markRecentManualLogout()).not.toThrow();
    expect(hasRecentManualLogout()).toBe(false);
    expect(() => clearRecentManualLogout()).not.toThrow();

    storageGetter.mockRestore();
  });

  it('mounts the Firebase startup warning in the root element with highlighted env vars', () => {
    mountFirebaseConfigWarning('firebase warning', {
      title: 'Config pendiente',
      summary: 'Hay variables faltantes.',
      steps: [
        'Configura VITE_FIREBASE_API_KEY y VITE_FIREBASE_PROJECT_ID.',
        'Revisa VITE_FIREBASE_AUTH_DOMAIN.',
      ],
      footnote: 'Sin esto la app no inicia.',
    });

    expect(loggerWarnSpy).toHaveBeenCalledWith(
      'FirebaseStartupWarningRenderer',
      'firebase warning',
      undefined
    );
    expect(document.getElementById('root')?.innerHTML).toContain(
      '<code>VITE_FIREBASE_API_KEY</code>'
    );
    expect(document.getElementById('root')?.innerHTML).toContain(
      '<code>VITE_FIREBASE_PROJECT_ID</code>'
    );
    const reloadButton = document.querySelector<HTMLButtonElement>('[data-startup-reload="true"]');
    expect(reloadButton?.textContent?.trim()).toBe('Recargar aplicación');
    expect(document.getElementById('root')?.innerHTML).not.toContain('onclick=');
  });

  it('escapes HTML payloads in startup warning copy instead of injecting markup', () => {
    mountFirebaseConfigWarning('xss check', {
      title: '<img src=x onerror=alert(1)>',
      summary: '<script>window.__xss=1</script>',
      steps: ['<b>Paso</b> con VITE_FIREBASE_API_KEY_B64'],
      footnote: '<a href="javascript:alert(1)">pie</a>',
    });

    const root = document.getElementById('root');
    expect(root?.querySelector('img')).toBeNull();
    expect(root?.querySelector('script')).toBeNull();
    expect(root?.querySelector('b')).toBeNull();
    expect(root?.querySelector('a')).toBeNull();
    expect(root?.querySelector('code')?.textContent).toBe('VITE_FIREBASE_API_KEY_B64');
    expect(root?.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('resolves bootstrap budgets with the intended precedence', () => {
    expect(
      resolveAuthBootstrapBudget({
        hasRecentManualLogout: true,
        isOnline: false,
        hasPendingRedirect: true,
      })
    ).toEqual({
      profile: 'recent_manual_logout',
      timeoutMs: AUTH_BOOTSTRAP_TIMEOUTS_MS.recentManualLogout,
    });

    expect(
      resolveAuthBootstrapBudget({
        hasRecentManualLogout: false,
        isOnline: false,
        hasPendingRedirect: true,
      })
    ).toEqual({
      profile: 'offline',
      timeoutMs: AUTH_BOOTSTRAP_TIMEOUTS_MS.offline,
    });

    expect(
      resolveAuthBootstrapBudget({
        hasRecentManualLogout: false,
        isOnline: true,
        hasPendingRedirect: true,
      })
    ).toEqual({
      profile: 'redirect_pending',
      timeoutMs: AUTH_BOOTSTRAP_TIMEOUTS_MS.redirectPending,
    });

    expect(
      resolveAuthBootstrapBudget({
        hasRecentManualLogout: false,
        isOnline: true,
        hasPendingRedirect: false,
      })
    ).toEqual({
      profile: 'default',
      timeoutMs: AUTH_BOOTSTRAP_TIMEOUTS_MS.default,
    });
  });

  it('detects persisted Firebase auth hints only in sessionStorage (ignores legacy localStorage)', () => {
    expect(hasPersistedFirebaseAuthHint()).toBe(false);

    window.localStorage.setItem('firebase:authUser:test:[DEFAULT]', '{"uid":"abc"}');
    expect(hasPersistedFirebaseAuthHint()).toBe(false);

    window.sessionStorage.setItem('firebase:authUser:test:[DEFAULT]', '{"uid":"abc"}');
    expect(hasPersistedFirebaseAuthHint()).toBe(true);
  });

  it('detects the app session hint for authenticated same-tab refreshes', () => {
    expect(hasRecentAuthenticatedSessionHint()).toBe(false);

    window.sessionStorage.setItem('hhr_logged_this_session', 'true');
    expect(hasRecentAuthenticatedSessionHint()).toBe(true);

    clearRecentAuthenticatedSessionHint();
    expect(hasRecentAuthenticatedSessionHint()).toBe(false);
  });

  it('tracks a short-lived Google login attempt hint without storing user data', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-22T20:00:00.000Z'));

    expect(hasRecentGoogleLoginAttemptHint()).toBe(false);

    markGoogleLoginAttemptHint();
    expect(hasRecentGoogleLoginAttemptHint()).toBe(true);

    vi.setSystemTime(new Date('2026-03-22T20:03:00.000Z'));
    expect(hasRecentGoogleLoginAttemptHint()).toBe(false);

    markGoogleLoginAttemptHint();
    clearGoogleLoginAttemptHint();
    expect(hasRecentGoogleLoginAttemptHint()).toBe(false);
  });
});
