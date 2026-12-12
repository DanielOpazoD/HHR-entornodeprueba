import { CensusTools, createCensusTools } from '@/app-shell/runtime/CensusTools';
import { isChunkLoadError } from '@/utils/chunkLoadError';
import React from 'react';
import ReactDOM from 'react-dom/client';
import {
  reconcileBootstrapRuntime,
  resolveFirebaseBootstrapRuntime,
  waitForFirebaseAuthInit,
} from '@/app-shell/bootstrap/bootstrapAppRuntime';
import {
  installBootstrapRuntimeErrorListeners,
  recordBootstrapRuntimeError,
  recordBootstrapRuntimeResult,
} from '@/app-shell/bootstrap/bootstrapRuntimeTelemetry';
import {
  getFirebaseStartupFailureMessage,
  type FirebaseStartupWarningCopy,
} from '@/services/auth/firebaseStartupUiPolicy';
import { InitialLoadingScreen } from '@/components/ui/InitialLoadingScreen';
import { resolveOpeningCensusDay } from '@/app-shell/bootstrap/openingCensusDay';
import { resolvePreMountLoadingScreenDecision } from '@/app-shell/bootstrap/appShellLoadingPolicy';
import { preloadPostLoginRoute } from '@/app-shell/bootstrap/authenticatedRoutePreloadController';
import { mountFirebaseConfigWarning } from '@/services/firebase-runtime/firebaseStartupDiagnostics';
import { reportCaughtRenderError } from '@/services/observability/renderCrashReporter';
import { createScopedLogger } from '@/services/utils/loggerScope';
import { markPerf } from '@/shared/runtime/perfAudit';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Could not find root element to mount to');
}

markPerf('bootstrap:start');

// The census day this page opens on, fixed once: the header painted before sign-in and the census
// after it both start here, so a shift change while the app loads moves neither of them.
const openingDay = resolveOpeningCensusDay();

const root = ReactDOM.createRoot(rootElement, {
  onCaughtError: reportCaughtRenderError,
});
const bootLogger = createScopedLogger('Bootstrap');
const detachBootstrapRuntimeErrorListeners =
  typeof window !== 'undefined' ? installBootstrapRuntimeErrorListeners() : () => {};
const APP_SHELL_LOAD_WARNING_COPY: FirebaseStartupWarningCopy = {
  title: 'No se pudo cargar la aplicación',
  summary: 'Ocurrió un problema al cargar la pantalla principal del sistema.',
  steps: [
    'Recarga la página para descargar la versión más reciente.',
    'Si el problema persiste, verifica tu conexión a la red o cierra y vuelve a abrir la pestaña.',
    'Si continúa fallando en más de un equipo, avisa a soporte informático.',
  ],
  footnote:
    'Los registros ya guardados permanecen respaldados en el servidor o en la cola local del equipo.',
};

const isAppShellLoadFailure = (error: unknown): boolean => {
  const message =
    error instanceof Error
      ? error.message
      : error && typeof error === 'object' && 'message' in error
        ? String(error.message)
        : String(error);
  return isChunkLoadError(error) || /cannot access '.+' before initialization/i.test(message);
};

const schedulePostLoginRoutePreload = () => {
  // Let Firebase Auth finish initializeAuth() and dispatch its accounts:lookup
  // request BEFORE evaluating ~1 MB of post-login chunks on the main thread, so
  // chunk parsing overlaps the Auth network RTT instead of delaying it.
  void waitForFirebaseAuthInit()
    .catch(() => undefined)
    .then(preloadPostLoginRoute);
};

let appMounted = false;

const renderBootstrapLoadingScreen = () => {
  const pathname = window.location.pathname;
  const loadingScreenDecision = resolvePreMountLoadingScreenDecision({
    pathname,
  });
  if (loadingScreenDecision.renderBootstrapRouteChrome) {
    schedulePostLoginRoutePreload();
    void import('@/app-shell/bootstrap/BootstrapCensusChrome')
      .then(({ BootstrapRouteChrome }) => {
        if (appMounted) return;
        root.render(
          <React.StrictMode>
            <BootstrapRouteChrome day={openingDay} />
          </React.StrictMode>
        );
      })
      .catch(() => undefined);
    return;
  }

  if (!loadingScreenDecision.shouldRender) {
    return;
  }

  root.render(
    <React.StrictMode>
      <InitialLoadingScreen
        pathname={window.location.pathname}
        preferLoginShell={loadingScreenDecision.preferLoginShell}
      />
    </React.StrictMode>
  );
};

// Keep these dynamic imports in the entry, which has no importers. A new email
// chunk hash then changes just the entry instead of invalidating shared offline chunks.
const censusTools = createCensusTools(
  () => import('@/features/census/public-components'),
  () => import('@/app-shell/runtime/CensusEmailRuntimeBridge')
);

const renderApp = async () => {
  bootLogger.info('Rendering application');
  const { default: App } = await appModulePromise;
  appMounted = true;
  root.render(
    <React.StrictMode>
      <CensusTools.Provider value={censusTools}>
        <App openingDay={openingDay} />
      </CensusTools.Provider>
    </React.StrictMode>
  );
};

renderBootstrapLoadingScreen();

// Fetch the main app shell while bootstrap recovery/Firebase runtime settles so
// the login page is not blocked behind a second sequential chunk load.
markPerf('app-module:import-start');
const appModulePromise = import('@/App').then(module => {
  markPerf('app-module:import-done');
  return module;
});

reconcileBootstrapRuntime({ deferVersionCheck: true })
  .then(async clientRecovery => {
    if (clientRecovery.status === 'reload') {
      const result = {
        status: 'reload' as const,
        stage: 'client_recovery' as const,
        clientRecovery,
      };
      markPerf('bootstrap:runtime-ready', result.status);
      recordBootstrapRuntimeResult(result);
      return;
    }

    await renderApp();

    const result = await resolveFirebaseBootstrapRuntime(clientRecovery);
    markPerf('bootstrap:runtime-ready', result.status);
    recordBootstrapRuntimeResult(result);

    if (result.status === 'reload') {
      return;
    }

    if (result.status === 'blocked') {
      mountFirebaseConfigWarning(result.message, result.warningCopy);
      return;
    }
  })
  .catch(error => {
    recordBootstrapRuntimeError(error);
    bootLogger.error('Firebase initialization failed', error);
    if (isAppShellLoadFailure(error)) {
      mountFirebaseConfigWarning(
        'No se pudo cargar una parte crítica de la interfaz.',
        APP_SHELL_LOAD_WARNING_COPY
      );
      return;
    }

    mountFirebaseConfigWarning(getFirebaseStartupFailureMessage());
  })
  .finally(() => {
    // Keep the listeners active only through bootstrap to avoid mixing startup
    // incidents with later domain/runtime errors already captured elsewhere.
    detachBootstrapRuntimeErrorListeners();
  });
