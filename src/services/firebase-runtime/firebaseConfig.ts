import type { FirebaseApp } from 'firebase/app';
import type { AppCheck } from 'firebase/app-check';
import type { Auth } from 'firebase/auth';
import type { Firestore } from 'firebase/firestore';
import type { FirebaseStorage } from 'firebase/storage';
import type { Functions } from 'firebase/functions';
import {
  loadFirebaseConfig,
  type FirebaseRuntimeConfig,
} from '@/services/firebase-runtime/firebaseConfigLoader';
import {
  ensureFirebaseAppCheckReady,
  shouldActivateAppCheckEagerly,
} from '@/services/firebase-runtime/appCheckRuntime';
import {
  validateFirebaseRuntimeConfig,
  warnOnFirebaseAuthConfig,
} from '@/services/firebase-runtime/firebaseStartupDiagnostics';
import {
  connectAuthEmulator,
  connectFirestoreEmulator,
  initializeFirebaseCore,
  initializeFirestoreService,
} from '@/services/firebase-runtime/firebaseServiceBootstrap';
import {
  createFirebaseLazyServicesState,
  resolveFunctionsInstance,
  resolveRegionalFunctionsInstance,
  resolveStorageInstance,
} from '@/services/firebase-runtime/firebaseLazyServices';
import { createScopedLogger } from '@/services/utils/loggerScope';
import { validateClientEnv } from '@/config/envValidator';
import { mountFirebaseConfigWarning } from '@/services/auth/firebaseStartupWarningRenderer';
import { getMissingEnvWarningCopy } from '@/services/auth/firebaseStartupUiPolicy';

const FIREBASE_READY_TIMEOUT_MS = 10000;
const firebaseConfigLogger = createScopedLogger('FirebaseConfig');

// Validate environment variables early — fail fast on misconfiguration.
// In DEV the throw runs at module-evaluation time (ESM hoists imports), so
// it crashes the bootstrap chain before any UI is mounted. Without the
// overlay below the user sees a blank wallpaper instead of the actionable
// list of missing variables.
const envValidation = validateClientEnv();
if (!envValidation.success) {
  firebaseConfigLogger.error('Environment validation failed', { issues: envValidation.issues });
  if (import.meta.env.DEV) {
    mountFirebaseConfigWarning(
      'Variables de entorno faltantes para iniciar el servidor de desarrollo.',
      getMissingEnvWarningCopy(envValidation.issues)
    );
    throw new Error(`Missing required environment variables:\n${envValidation.issues.join('\n')}`);
  }
}

export let app!: FirebaseApp;
export let auth!: Auth;
export let db!: Firestore;

const lazyServicesState = createFirebaseLazyServicesState();

const getFirebaseApp = async (): Promise<FirebaseApp> => {
  await firebaseReady;
  return app;
};

export const getStorageInstance = async (): Promise<FirebaseStorage> =>
  resolveStorageInstance(await getFirebaseApp(), lazyServicesState);

export const getFunctionsInstance = async (): Promise<Functions> =>
  resolveFunctionsInstance(await getFirebaseApp(), lazyServicesState);

export const getRegionalFunctionsInstance = async (region: string): Promise<Functions> =>
  resolveRegionalFunctionsInstance(await getFirebaseApp(), lazyServicesState, region);

const loadValidatedFirebaseConfig = async (): Promise<FirebaseRuntimeConfig> => {
  try {
    const config = await loadFirebaseConfig();
    firebaseConfigLogger.info('Config loaded', {
      projectId: config.projectId,
      storageBucket: config.storageBucket || 'not_set',
    });
    validateFirebaseRuntimeConfig(config);
    warnOnFirebaseAuthConfig(config);
    return config;
  } catch (error) {
    firebaseConfigLogger.error('Failed to load Firebase config from Netlify function', error);
    throw error;
  }
};

const firebaseAppAndAuthInitPromise = (async () => {
  const config = await loadValidatedFirebaseConfig();
  const services = await initializeFirebaseCore(config);
  app = services.app;
  auth = services.auth;
  await connectAuthEmulator(services);
  return { config, ...services };
})();

/**
 * Resolves as soon as Firebase App and Auth are instantiated (`initializeAuth`
 * has scheduled `accounts:lookup`), before `auth.authStateReady()` waits for
 * the network response. Used by the bootstrap entrypoint to defer heavy
 * post-login chunk preloads until the Auth token lookup is already in flight.
 */
export const whenFirebaseAuthInitialized = (): Promise<void> =>
  firebaseAppAndAuthInitPromise.then(() => undefined);

const firebaseCoreBootstrapPromise = (async () => {
  const services = await firebaseAppAndAuthInitPromise;
  // Wait for Firebase Auth to finish reading tab sessionStorage before
  // resolving firebaseReady so same-tab reloads (F5) observe auth.currentUser
  // immediately instead of treating the restoring session as signed out.
  if (typeof services.auth.authStateReady === 'function') {
    await services.auth.authStateReady();
  }
  return services;
})();

export const firebaseReady = (async () => {
  firebaseConfigLogger.info('Starting Firebase ready sequence');

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(
      () => reject(new Error('Firebase initialization timed out')),
      FIREBASE_READY_TIMEOUT_MS
    );
  });

  try {
    const services = (await Promise.race([firebaseCoreBootstrapPromise, timeout])) as {
      app: FirebaseApp;
      auth: Auth;
    };

    return services;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    firebaseConfigLogger.error('Critical initialization error', { message });
    throw err;
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
})();

let firestoreBootstrapPromise: Promise<{
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
}> | null = null;

/**
 * Initializes Firestore on demand so unauthenticated login screens do not download
 * the Firestore SDK (~388 KB) before a session exists.
 */
export const ensureFirestoreReady = (): Promise<{
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
}> => {
  if (!firestoreBootstrapPromise) {
    // Overlap vendor-firebase-firestore chunk download/parse with auth core bootstrap.
    void import('firebase/firestore').catch(() => {});
    firestoreBootstrapPromise = (async () => {
      // Firestore only requires the initialized FirebaseApp instance; waiting only
      // on firebaseAppAndAuthInitPromise lets Firestore initialize in parallel
      // with auth.authStateReady() (accounts:lookup ~300–440 ms).
      const coreServices = await firebaseAppAndAuthInitPromise;
      const firestoreServices = await initializeFirestoreService(coreServices.app);
      await connectFirestoreEmulator(firestoreServices);
      db = firestoreServices.db;
      return {
        app: coreServices.app,
        auth: coreServices.auth,
        db,
      };
    })();

    void firestoreBootstrapPromise.catch(error => {
      // A failed warm-up must not block the next explicit read after connectivity returns.
      firestoreBootstrapPromise = null;
      const message = error instanceof Error ? error.message : String(error);
      firebaseConfigLogger.error('Firestore initialization failed', { message });
    });
  }

  return firestoreBootstrapPromise;
};

/**
 * Activates Firebase App Check lazily once critical startup reads (opening census
 * remote confirmation) have completed, avoiding a ~500 ms reCAPTCHA Enterprise
 * token gate on Firestore's initial Listen/channel during observation mode.
 *
 * Idempotent per FirebaseApp instance and strictly fail-open.
 */
export const activateFirebaseAppCheckIfConfigured = async (): Promise<AppCheck | null> => {
  try {
    const coreServices = await firebaseCoreBootstrapPromise;
    return ensureFirebaseAppCheckReady(coreServices.app, {
      siteKey: coreServices.config.appCheckSiteKey,
      provider: coreServices.config.appCheckProvider,
    });
  } catch {
    return null;
  }
};

// Warm Firestore on same-tab reload once core is ready. App Check stays deferred until
// post-census confirmation unless eager activation is explicitly opted into via env.
void firebaseCoreBootstrapPromise
  .then(coreServices => {
    if (shouldActivateAppCheckEagerly()) {
      void ensureFirebaseAppCheckReady(coreServices.app, {
        siteKey: coreServices.config.appCheckSiteKey,
        provider: coreServices.config.appCheckProvider,
      });
    }
    if (coreServices.auth.currentUser) {
      void ensureFirestoreReady();
    }
  })
  .catch(() => {
    // Core bootstrap errors are reported through firebaseReady.
  });
