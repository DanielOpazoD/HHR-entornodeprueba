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
};

const appCheckByApp = new WeakMap<FirebaseApp, Promise<AppCheck | null>>();

const getErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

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
