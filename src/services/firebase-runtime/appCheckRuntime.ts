import type { FirebaseApp } from 'firebase/app';
import type { AppCheck } from 'firebase/app-check';
import type { FirebaseAppCheckProviderKind } from '@/services/firebase-runtime/firebaseConfigLoader';
import { firebaseBootstrapLogger } from '@/services/firebase-runtime/firebaseRuntimeLoggers';

export interface FirebaseAppCheckInitOptions {
  siteKey?: string;
  provider?: FirebaseAppCheckProviderKind;
}

type AppCheckDebugGlobal = typeof globalThis & {
  FIREBASE_APPCHECK_DEBUG_TOKEN?: string | boolean;
  grecaptcha?: {
    ready?: (cb: () => void) => void;
    enterprise?: {
      ready?: (cb: () => void) => void;
    };
  };
};

const RECAPTCHA_SCRIPT_URLS: Record<FirebaseAppCheckProviderKind, string> = {
  'recaptcha-v3': 'https://www.google.com/recaptcha/api.js',
  'recaptcha-enterprise': 'https://www.google.com/recaptcha/enterprise.js',
};

const RECAPTCHA_PREFLIGHT_TIMEOUT_MS = 6_000;

const appCheckByApp = new WeakMap<FirebaseApp, Promise<AppCheck | null>>();

const getErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const resolveLoadedRecaptcha = (
  providerKind: FirebaseAppCheckProviderKind
): { ready: (cb: () => void) => void } | null => {
  const root = (globalThis as AppCheckDebugGlobal).grecaptcha;
  const candidate = providerKind === 'recaptcha-enterprise' ? root?.enterprise : root;
  return candidate && typeof candidate.ready === 'function'
    ? (candidate as { ready: (cb: () => void) => void })
    : null;
};

/**
 * Verifies that the reCAPTCHA script loads and initializes within a bounded timeout
 * BEFORE calling `initializeAppCheck(app, ...)`.
 *
 * `@firebase/app-check`'s internal script loader attaches no `onerror` handler and no
 * timeout; once `initializeAppCheck` registers on `FirebaseApp`, Firestore awaits
 * `appCheckCredentials.getToken()` for every subsequent RPC/stream. Pre-flighting here
 * guarantees that hospital proxies, content blockers, or network drops fail open
 * cleanly without ever wedging Firestore reads/writes.
 */
export const preloadRecaptchaScript = async (
  providerKind: FirebaseAppCheckProviderKind,
  timeoutMs: number = RECAPTCHA_PREFLIGHT_TIMEOUT_MS
): Promise<boolean> => {
  if ((globalThis as AppCheckDebugGlobal).FIREBASE_APPCHECK_DEBUG_TOKEN) {
    return true;
  }

  const waitForReady = (recaptcha: { ready: (cb: () => void) => void }): Promise<boolean> =>
    new Promise(resolve => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timerId);
        resolve(ok);
      };
      const timerId = setTimeout(() => finish(false), timeoutMs);
      try {
        recaptcha.ready(() => finish(true));
      } catch {
        finish(false);
      }
    });

  const existingRecaptcha = resolveLoadedRecaptcha(providerKind);
  if (existingRecaptcha) {
    return waitForReady(existingRecaptcha);
  }

  if (typeof document === 'undefined' || !document.head) {
    return false;
  }

  const scriptUrl = RECAPTCHA_SCRIPT_URLS[providerKind];
  return new Promise(resolve => {
    let settled = false;
    let insertedScript: HTMLScriptElement | null = null;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timerId);
      if (!ok && insertedScript?.parentNode) {
        insertedScript.parentNode.removeChild(insertedScript);
      }
      resolve(ok);
    };

    const timerId = setTimeout(() => finish(false), timeoutMs);

    const onScriptLoaded = () => {
      const loaded = resolveLoadedRecaptcha(providerKind);
      if (!loaded) {
        finish(false);
        return;
      }
      try {
        loaded.ready(() => finish(true));
      } catch {
        finish(false);
      }
    };

    const existingTag = Array.from(document.querySelectorAll<HTMLScriptElement>('script')).find(
      tag => tag.src === scriptUrl
    );
    if (existingTag) {
      existingTag.addEventListener('load', onScriptLoaded, { once: true });
      existingTag.addEventListener('error', () => finish(false), { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = scriptUrl;
    script.async = true;
    script.onload = onScriptLoaded;
    script.onerror = () => finish(false);
    insertedScript = script;
    document.head.appendChild(script);
  });
};

export const shouldActivateAppCheckEagerly = (): boolean =>
  import.meta.env.VITE_FIREBASE_APP_CHECK_EAGER === 'true';

export const isAppCheckSkippedByEnvironment = (): boolean => {
  if (typeof window === 'undefined') return true;
  if (import.meta.env.VITE_E2E_MODE === 'true') return true;
  if (
    import.meta.env.VITE_AUTH_EMULATOR_HOST ||
    import.meta.env.VITE_FIRESTORE_EMULATOR_HOST ||
    import.meta.env.VITE_FUNCTIONS_EMULATOR_HOST
  ) {
    return true;
  }
  return false;
};

const configureDevDebugTokenIfPresent = (): void => {
  if (!import.meta.env.DEV) return;
  const rawToken = String(import.meta.env.VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN || '').trim();
  if (!rawToken) return;
  const target = globalThis as AppCheckDebugGlobal;
  target.FIREBASE_APPCHECK_DEBUG_TOKEN = rawToken === 'true' ? true : rawToken;
};

/**
 * Lazily activates Firebase App Check when a reCAPTCHA site key is configured.
 *
 * Design invariants:
 * - Zero bytes of `firebase/app-check` are fetched when `siteKey` is absent or in emulator/E2E mode.
 * - Strictly non-blocking and fail-open: offline clinical browsers or strict hospital proxies
 *   continue operating without crashing bootstrap.
 * - Idempotent per `FirebaseApp` instance.
 */
export const ensureFirebaseAppCheckReady = (
  app: FirebaseApp,
  options: FirebaseAppCheckInitOptions
): Promise<AppCheck | null> => {
  const siteKey = String(options.siteKey || '').trim();
  if (!siteKey || isAppCheckSkippedByEnvironment()) {
    return Promise.resolve(null);
  }

  const existing = appCheckByApp.get(app);
  if (existing) return existing;

  const providerKind: FirebaseAppCheckProviderKind = options.provider ?? 'recaptcha-v3';
  const initPromise = (async (): Promise<AppCheck | null> => {
    try {
      configureDevDebugTokenIfPresent();
      const recaptchaReady = await preloadRecaptchaScript(providerKind);
      if (!recaptchaReady) {
        firebaseBootstrapLogger.warn(
          '[FirebaseAppCheck] reCAPTCHA script unavailable or timed out; skipping App Check so Firestore never stalls',
          { provider: providerKind }
        );
        return null;
      }
      const { initializeAppCheck, ReCaptchaEnterpriseProvider, ReCaptchaV3Provider } =
        await import('firebase/app-check');
      const provider =
        providerKind === 'recaptcha-enterprise'
          ? new ReCaptchaEnterpriseProvider(siteKey)
          : new ReCaptchaV3Provider(siteKey);
      const instance = initializeAppCheck(app, {
        provider,
        isTokenAutoRefreshEnabled: true,
      });
      firebaseBootstrapLogger.info('Firebase App Check initialized', {
        provider: providerKind,
      });
      return instance;
    } catch (error) {
      firebaseBootstrapLogger.warn(
        '[FirebaseAppCheck] Non-fatal initialization failure; continuing without App Check',
        { message: getErrorMessage(error), provider: providerKind }
      );
      return null;
    }
  })();

  appCheckByApp.set(app, initPromise);
  return initPromise;
};
