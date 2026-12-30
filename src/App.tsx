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
  PrescriptionAdminView,
  PrescriptionUploadView,
  PrescriptionVisorView,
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
  const isPrescriptionsUploadRoute = pathname.startsWith('/recetas/upload');
  const isPrescriptionsVisorRoute = pathname.startsWith('/recetas/visor');
  const isPrescriptionsAdminRoute = pathname.startsWith('/admin/recetas-config');
  const isDocumentScannerDemoRoute =
    pathname === '/documentos/escanear-demo' || pathname.startsWith('/documentos/escanear-demo/');
  const isDocumentScannerQueueRoute =
    pathname === '/documentos/pendientes' || pathname.startsWith('/documentos/pendientes/');
  const isDocumentScannerLocalQueueRoute =
    import.meta.env.DEV && pathname.startsWith('/documentos/pendientes-local');
  const isPublicStandaloneRoute =
    isPrescriptionsUploadRoute || isDocumentScannerDemoRoute || isDocumentScannerLocalQueueRoute;
  const isPrivateRoute =
    isPrescriptionsVisorRoute || isPrescriptionsAdminRoute || isDocumentScannerQueueRoute;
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

  useDeferredAppCheckActivation({
    enabled: isPublicStandaloneRoute || isAuthenticatedStandaloneRoute,
    ready: true,
    immediate: true,
  });

  if (isPrescriptionsUploadRoute) {
    return (
      <VersionedAppShell>
        <React.Suspense fallback={<ViewLoader />}>
          <PrescriptionUploadView />
        </React.Suspense>
      </VersionedAppShell>
    );
  }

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
      <LoginPage
        onLoginSuccess={() => setLoginCompletionPending(true)}
        initialAuthError={initialAuthError}
        onPreloadPostLoginRoute={preloadSignInRoute}
      />
    );
  }

  if (isPrescriptionsVisorRoute) {
    return (
      <VersionedAppShell>
        <React.Suspense fallback={<ViewLoader />}>
          <PrescriptionVisorView />
        </React.Suspense>
      </VersionedAppShell>
    );
  }

  if (isPrescriptionsAdminRoute) {
    return (
      <VersionedAppShell>
        <React.Suspense fallback={<ViewLoader />}>
          <PrescriptionAdminView />
        </React.Suspense>
      </VersionedAppShell>
    );
  }

  if (isDocumentScannerQueueRoute) {
    return (
      <VersionedAppShell>
        <React.Suspense fallback={<ViewLoader />}>
          <DocumentScannerQueueView />
        </React.Suspense>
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
