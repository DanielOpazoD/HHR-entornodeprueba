// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FirebaseApp } from 'firebase/app';
import { firebaseBootstrapLogger } from '@/services/firebase-runtime/firebaseRuntimeLoggers';

const mocks = vi.hoisted(() => ({
  initializeAppCheck: vi.fn(),
  reCaptchaV3Calls: [] as string[],
  reCaptchaEnterpriseCalls: [] as string[],
  loggerInfo: vi.fn(),
  loggerWarn: vi.fn(),
}));

vi.mock('firebase/app-check', () => ({
  initializeAppCheck: mocks.initializeAppCheck,
  ReCaptchaV3Provider: class ReCaptchaV3Provider {
    siteKey: string;
    kind = 'v3';
    constructor(siteKey: string) {
      this.siteKey = siteKey;
      mocks.reCaptchaV3Calls.push(siteKey);
    }
  },
  ReCaptchaEnterpriseProvider: class ReCaptchaEnterpriseProvider {
    siteKey: string;
    kind = 'enterprise';
    constructor(siteKey: string) {
      this.siteKey = siteKey;
      mocks.reCaptchaEnterpriseCalls.push(siteKey);
    }
  },
}));

import {
  ensureFirebaseAppCheckReady,
  preloadRecaptchaScript,
  shouldActivateAppCheckEagerly,
} from '@/services/firebase-runtime/appCheckRuntime';

type TestRecaptchaGlobal = typeof globalThis & {
  FIREBASE_APPCHECK_DEBUG_TOKEN?: unknown;
  grecaptcha?: unknown;
};

const makeApp = (): FirebaseApp => ({ name: '[DEFAULT]', options: {} }) as unknown as FirebaseApp;

describe('appCheckRuntime – ensureFirebaseAppCheckReady', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(firebaseBootstrapLogger, 'info').mockImplementation(mocks.loggerInfo);
    vi.spyOn(firebaseBootstrapLogger, 'warn').mockImplementation(mocks.loggerWarn);
    vi.spyOn(firebaseBootstrapLogger, 'error').mockImplementation(() => {});
    mocks.reCaptchaV3Calls.length = 0;
    mocks.reCaptchaEnterpriseCalls.length = 0;
    vi.stubEnv('VITE_E2E_MODE', '');
    vi.stubEnv('VITE_AUTH_EMULATOR_HOST', '');
    vi.stubEnv('VITE_FIRESTORE_EMULATOR_HOST', '');
    vi.stubEnv('VITE_FUNCTIONS_EMULATOR_HOST', '');
    vi.stubEnv('VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN', '');
    delete (globalThis as TestRecaptchaGlobal).FIREBASE_APPCHECK_DEBUG_TOKEN;
    (globalThis as TestRecaptchaGlobal).grecaptcha = {
      ready: (cb: () => void) => cb(),
      enterprise: { ready: (cb: () => void) => cb() },
    };
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    delete (globalThis as TestRecaptchaGlobal).FIREBASE_APPCHECK_DEBUG_TOKEN;
    delete (globalThis as TestRecaptchaGlobal).grecaptcha;
    document.querySelectorAll('script[src*="recaptcha"]').forEach(el => el.remove());
  });

  it('skips initialization without loading App Check when siteKey is absent', async () => {
    const result = await ensureFirebaseAppCheckReady(makeApp(), {});
    expect(result).toBeNull();
    expect(mocks.initializeAppCheck).not.toHaveBeenCalled();
  });

  it('skips initialization in E2E or emulator environments even when siteKey is set', async () => {
    vi.stubEnv('VITE_E2E_MODE', 'true');
    expect(await ensureFirebaseAppCheckReady(makeApp(), { siteKey: 'site-key-e2e' })).toBeNull();

    vi.stubEnv('VITE_E2E_MODE', '');
    vi.stubEnv('VITE_FIRESTORE_EMULATOR_HOST', '127.0.0.1:8080');
    expect(await ensureFirebaseAppCheckReady(makeApp(), { siteKey: 'site-key-emu' })).toBeNull();
    expect(mocks.initializeAppCheck).not.toHaveBeenCalled();
  });

  it('initializes ReCaptchaV3Provider idempotently per FirebaseApp instance', async () => {
    const app = makeApp();
    const fakeInstance = { app };
    mocks.initializeAppCheck.mockReturnValue(fakeInstance);

    const [first, second] = await Promise.all([
      ensureFirebaseAppCheckReady(app, { siteKey: ' 6Lc-v3-site-key ' }),
      ensureFirebaseAppCheckReady(app, { siteKey: ' 6Lc-v3-site-key ' }),
    ]);

    expect(first).toBe(fakeInstance);
    expect(second).toBe(fakeInstance);
    expect(mocks.initializeAppCheck).toHaveBeenCalledTimes(1);
    expect(mocks.reCaptchaV3Calls).toEqual(['6Lc-v3-site-key']);
    expect(mocks.initializeAppCheck).toHaveBeenCalledWith(
      app,
      expect.objectContaining({
        isTokenAutoRefreshEnabled: true,
        provider: expect.objectContaining({ kind: 'v3', siteKey: '6Lc-v3-site-key' }),
      })
    );
  });

  it('supports ReCaptchaEnterpriseProvider when explicitly configured', async () => {
    const app = makeApp();
    const fakeInstance = { app };
    mocks.initializeAppCheck.mockReturnValue(fakeInstance);

    const instance = await ensureFirebaseAppCheckReady(app, {
      siteKey: '6Lc-ent-key',
      provider: 'recaptcha-enterprise',
    });

    expect(instance).toBe(fakeInstance);
    expect(mocks.reCaptchaEnterpriseCalls).toEqual(['6Lc-ent-key']);
  });

  it('fails open without throwing when App Check initialization rejects', async () => {
    const app = makeApp();
    mocks.initializeAppCheck.mockImplementation(() => {
      throw new Error('Blocked by hospital proxy');
    });

    const instance = await ensureFirebaseAppCheckReady(app, { siteKey: '6Lc-blocked-key' });

    expect(instance).toBeNull();
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      expect.stringContaining('Non-fatal initialization failure'),
      expect.objectContaining({ message: 'Blocked by hospital proxy' })
    );
  });

  it('keeps App Check deferred by default and opts into eager boot only when env flag is true', () => {
    vi.stubEnv('VITE_FIREBASE_APP_CHECK_EAGER', '');
    expect(shouldActivateAppCheckEagerly()).toBe(false);

    vi.stubEnv('VITE_FIREBASE_APP_CHECK_EAGER', 'true');
    expect(shouldActivateAppCheckEagerly()).toBe(true);
  });

  it('fails open before calling initializeAppCheck when the reCAPTCHA script fails to load', async () => {
    delete (globalThis as TestRecaptchaGlobal).grecaptcha;
    const app = makeApp();
    const promise = ensureFirebaseAppCheckReady(app, {
      siteKey: '6Lc-blocked-script',
      provider: 'recaptcha-enterprise',
    });

    await Promise.resolve();
    const script = document.querySelector<HTMLScriptElement>(
      'script[src="https://www.google.com/recaptcha/enterprise.js"]'
    );
    expect(script).not.toBeNull();
    script?.onerror?.(new Event('error'));

    await expect(promise).resolves.toBeNull();
    expect(mocks.initializeAppCheck).not.toHaveBeenCalled();
    expect(
      document.querySelector('script[src="https://www.google.com/recaptcha/enterprise.js"]')
    ).toBeNull();
  });

  it('times out reCAPTCHA script preflight cleanly without poisoning Firestore', async () => {
    vi.useFakeTimers();
    try {
      delete (globalThis as TestRecaptchaGlobal).grecaptcha;
      const promise = preloadRecaptchaScript('recaptcha-enterprise', 50);
      vi.advanceTimersByTime(60);
      await expect(promise).resolves.toBe(false);
      expect(
        document.querySelector('script[src="https://www.google.com/recaptcha/enterprise.js"]')
      ).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
