/**
 * App.tsx - Main Application Component
 *
 * Coordinates bootstrap state, authenticated runtime wiring, and global providers.
 */

import React from 'react';
import { FunctionsRecovery } from '@/components/ui/FunctionsRecovery';
import { LoginPage } from '@/features/auth/public';
import { GlobalErrorBoundary } from '@/components/shared/GlobalErrorBoundary';
// Initialize errorService and operationalTelemetryRecorder so global handlers and sinks are active.
import '@/services/utils/errorService';
import '@/services/observability/operationalTelemetryRecorder';
import {
  LazyAuthenticatedAppShell,
  preloadSignInRoute,
  useLoadedAuthenticatedAppShell,
} from '@/app-shell/bootstrap/authenticatedRoutePreloadController';
import { VersionProvider } from '@/context/VersionContext';
import { AppUpdateBanner } from '@/components/shared/AppUpdateBanner';
import { VersionMismatchOverlay } from '@/components/shared/VersionMismatchOverlay';
import {
  InitialLoadingScreen,
  LoginShellLoadingScreen,
} from '@/components/ui/InitialLoadingScreen';
import { ViewLoader } from '@/components/ui/ViewLoader';
import { BootstrapRouteChrome } from '@/app-shell/bootstrap/BootstrapCensusChrome';
import {
  DocumentScannerDemoView,
  DocumentScannerLocalQueueView,
  DocumentScannerQueueView,
} from '@/app-shell/routing/LazyViews';
import { resolveRuntimeLoadingScreenMode } from '@/app-shell/bootstrap/appShellLoadingPolicy';
import { AuditProvider } from '@/context/AuditContext';
import { AuthSessionOverlays } from '@/components/layout/AuthSessionOverlays';
import { AuthProvider } from '@/context/AuthProvider';
import { UIProvider } from '@/context/UIContext';
import { useAppBootstrapState } from '@/app-shell/bootstrap/useAppBootstrapState';
import { markPerf } from '@/shared/runtime/perfAudit';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';
import { useDeferredAppCheckActivation } from '@/hooks/useDeferredAppCheckActivation';
import { useActiveFeaturesPolicy } from '@/hooks/useActiveFeature';
import { isActiveFeatureEnabledForRole } from '@/shared/access/activeFeaturesPolicy';
import { useActiveFeaturesSync } from '@/app-shell/runtime/useActiveFeaturesSync';

const VersionedAppShell = ({ children }: { children: React.ReactNode }) => (
  <VersionProvider deferInitialCheck>
    <VersionMismatchOverlay />
    <AppUpdateBanner />
    {children}
  </VersionProvider>
);

const resolveLoginInitialAuthError = (
  auth: ReturnType<typeof useAppBootstrapState>['auth']
): { message: string; code?: string | null } | null => {
  if (auth.sessionState.status === 'auth_error') {
    return {
      message:
        auth.sessionState.error.userSafeMessage ||
        auth.sessionState.error.message ||
        'No fue posible completar el ingreso con Google.',
      code: auth.sessionState.error.code,
    };
  }

  if (auth.sessionState.status === 'unauthorized') {
    return {
      message:
        auth.sessionState.reason ||
        'Tu cuenta no tiene autorización para ingresar a esta aplicación.',
      code: 'auth/unauthorized',
    };
  }

  return null;
};

function App({ openingDay }: { openingDay: string }) {
  const bootstrapState = useAppBootstrapState(openingDay);
  const [loginCompletionPending, setLoginCompletionPending] = React.useState(false);
  if (useChangedOnRender([bootstrapState.auth.sessionState], 'updatesOnly'))
    setLoginCompletionPending(false);
  markPerf('app:first-render');
  React.useEffect(() => {
    if (bootstrapState.status === 'authenticated') {
      markPerf('auth:ready');
    }
  }, [bootstrapState.status]);

  const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';
  const isDocumentScannerDemoRoute =
    pathname === '/documentos/escanear-demo' || pathname.startsWith('/documentos/escanear-demo/');
  const isDocumentScannerQueueRoute =
    pathname === '/documentos/pendientes' || pathname.startsWith('/documentos/pendientes/');
  const isDocumentScannerLocalQueueRoute =
    import.meta.env.DEV && pathname.startsWith('/documentos/pendientes-local');
  const isPublicStandaloneRoute = isDocumentScannerDemoRoute || isDocumentScannerLocalQueueRoute;
  const isPrivateRoute = isDocumentScannerQueueRoute;
  const isAuthenticatedStandaloneRoute =
    bootstrapState.status === 'authenticated' && isPrivateRoute;
  const loadingScreenMode =
    bootstrapState.status === 'loading'
      ? resolveRuntimeLoadingScreenMode({ pathname, bootstrapState })
      : null;

  // Load UI code during session reconciliation. Rendering still requires admission.
  const loadedAuthenticatedShell = useLoadedAuthenticatedAppShell(
    !isPublicStandaloneRoute &&
      !isPrivateRoute &&
      (bootstrapState.status === 'authenticated' || loadingScreenMode === 'bootstrap-route-chrome')
  );

  const activeFeaturesPolicy = useActiveFeaturesPolicy();
  useActiveFeaturesSync(bootstrapState.auth);

  useDeferredAppCheckActivation({
    enabled: isPublicStandaloneRoute || isAuthenticatedStandaloneRoute,
    ready: true,
    immediate: true,
  });

  if (isDocumentScannerDemoRoute) {
    return (
      <VersionedAppShell>
        <React.Suspense fallback={<ViewLoader />}>
          <DocumentScannerDemoView />
        </React.Suspense>
      </VersionedAppShell>
    );
  }

  if (isDocumentScannerLocalQueueRoute) {
    return (
      <VersionedAppShell>
        <React.Suspense fallback={<ViewLoader />}>
          <DocumentScannerLocalQueueView />
        </React.Suspense>
      </VersionedAppShell>
    );
  }

  if (bootstrapState.status === 'loading') {
    if (loadingScreenMode === 'bootstrap-route-chrome') {
      // The census's current day: the opening day at first, the day the user chose afterwards.
      return <BootstrapRouteChrome day={bootstrapState.dateNav.currentDateString} />;
    }

    return (
      <InitialLoadingScreen
        pathname={pathname}
        preferLoginShell={loadingScreenMode === 'login-shell'}
        phase={bootstrapState.phase === 'rehydrating' ? 'validating' : 'preparing'}
      />
    );
  }

  if (bootstrapState.status === 'unauthenticated') {
    const initialAuthError = resolveLoginInitialAuthError(bootstrapState.auth);
    if (loginCompletionPending && !initialAuthError) {
      return <LoginShellLoadingScreen phase="validating" />;
    }
    return (
      <VersionProvider enableRuntimeContractCheck={false}>
        <AppUpdateBanner />
        <LoginPage
          onLoginSuccess={() => setLoginCompletionPending(true)}
          initialAuthError={initialAuthError}
          onPreloadPostLoginRoute={preloadSignInRoute}
        />
      </VersionProvider>
    );
  }

  if (isDocumentScannerQueueRoute) {
    const scannerEnabled = isActiveFeatureEnabledForRole(
      activeFeaturesPolicy,
      'documentScanner',
      bootstrapState.auth.role
    );
    return (
      <VersionedAppShell>
        {scannerEnabled ? (
          <React.Suspense fallback={<ViewLoader />}>
            <DocumentScannerQueueView />
          </React.Suspense>
        ) : (
          <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
            <div className="max-w-sm rounded-xl border border-slate-200 bg-white p-6 text-center shadow-xs">
              <h1 className="text-sm font-semibold text-slate-900">Escáner de documentos oculto</h1>
              <p className="mt-1.5 text-xs text-slate-500">
                Esta función permanece desactivada. Un administrador puede habilitarla en
                Administración → Censo y clínica → Funciones activas.
              </p>
              <a
                href="/census"
                className="mt-4 inline-flex items-center justify-center rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800"
              >
                Volver al censo
              </a>
            </div>
          </div>
        )}
      </VersionedAppShell>
    );
  }

  const bootstrapShellFallback = (
    <BootstrapRouteChrome
      day={bootstrapState.dateNav.currentDateString}
      onLogout={bootstrapState.auth.signOut}
    />
  );

  if (loadedAuthenticatedShell === undefined) {
    return <VersionedAppShell>{bootstrapShellFallback}</VersionedAppShell>;
  }

  if (loadedAuthenticatedShell === null) {
    return (
      <VersionedAppShell>
        <React.Suspense fallback={bootstrapShellFallback}>
          <LazyAuthenticatedAppShell auth={bootstrapState.auth} dateNav={bootstrapState.dateNav} />
        </React.Suspense>
      </VersionedAppShell>
    );
  }

  return (
    <VersionedAppShell>
      {React.createElement(loadedAuthenticatedShell, {
        auth: bootstrapState.auth,
        dateNav: bootstrapState.dateNav,
      })}
    </VersionedAppShell>
  );
}

const AppWithErrorBoundary = ({ openingDay }: { openingDay: string }) => {
  return (
    <GlobalErrorBoundary>
      <FunctionsRecovery />
      <App openingDay={openingDay} />
    </GlobalErrorBoundary>
  );
};

/** `openingDay` is the census day this page opened on, fixed once in src/index.tsx. */
export default function ProvidedApp({ openingDay }: { openingDay: string }) {
  return (
    <AuthProvider>
      <UIProvider>
        <AuditProvider>
          <AppWithErrorBoundary openingDay={openingDay} />
        </AuditProvider>
      </UIProvider>
      <AuthSessionOverlays />
    </AuthProvider>
  );
}
