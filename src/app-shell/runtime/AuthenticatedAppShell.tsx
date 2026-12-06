import { useWarmDailyRecordSavePath } from '@/hooks/useWarmDailyRecordSavePath';
import { useStalenessGuard } from '@/hooks/useStalenessGuard';
import { useCensusStartupReady } from '@/hooks/useDeferredStartupReady';
import { useDeferredAppCheckActivation } from '@/hooks/useDeferredAppCheckActivation';
import {
  getDailyRecordLastRemoteConfirmedAt,
  subscribeDailyRecordFreshness,
} from '@/hooks/controllers/dailyRecordFreshnessGateController';
import React from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { QueryClientContext, QueryClientProvider } from '@tanstack/react-query';
import { FlaskConical } from 'lucide-react';
import { AppContent } from '@/components/layout/AppContent';
import { AppProviders } from '@/components/AppProviders';
import { AppRouter } from '@/app-shell/routing/AppRouter';
import type { AppRouterShellState } from '@/app-shell/routing/appRouterController';
import type { UseUIStateReturn } from '@/hooks/useAppState';
import { CensusEmailConfigModal, GlobalPatientSearchModal } from '@/app-shell/routing/LazyViews';
import { preloadModuleRoute } from '@/app-shell/routing/moduleRoutePreloader';
import { CensusProvider } from '@/context/CensusContext';
import { useOptionalRepositories } from '@/context/RepositoryContext';
import { queryClient } from '@/config/queryClient';
import { prefetchLocalDailyRecord } from '@/hooks/controllers/dailyRecordQueryController';
import type { AuthContextType } from '@/context/AuthContext';
import type { UseDateNavigationReturn } from '@/hooks/useDateNavigation';
import { DeferredSystemHealthReporter } from '@/app-shell/runtime/DeferredSystemHealthReporter';
import { useClinicalChecklistBridge } from './useClinicalChecklistBridge';
import { useAuthenticatedAppRuntime } from '@/app-shell/runtime/useAuthenticatedAppRuntime';
import type { CensusQuickActionPatient } from '@/shared/contracts/censusQuickActionPatient';
import type { DateStripRadiologyViewer } from '@/components/layout/date-strip/dateStripRadiologyViewer';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { markPerf } from '@/shared/runtime/perfAudit';
import { scheduleWhenIdle } from '@/shared/runtime/deferredIdleSchedule';
import { isE2ERuntimeEnabled } from '@/shared/runtime/e2eRuntime';
import { DATE_STRIP_QUICK_ACTION_BASE_CLASS } from '@/shared/ui/dateStripQuickActionStyles';
import { ClinicalLibraryToolbarFallback } from '@/components/layout/date-strip/CensusToolbarLoadingActions';

const LaboratoryQuickAction = lazyWithRetry(() =>
  import('@/features/laboratory/quick-action').then(module => ({
    default: module.LaboratoryQuickAction,
  }))
);

const ClinicalLibraryQuickAction = lazyWithRetry(() =>
  import('@/features/clinical-library/quick-action').then(module => ({
    default: module.ClinicalLibraryQuickAction,
  }))
);

const RadiologyViewerModal: DateStripRadiologyViewer = lazyWithRetry(() =>
  import('@/features/radiology/components/RadiologyViewerModal').then(module => ({
    default: module.RadiologyViewerModal,
  }))
);

const LazyHandoffExtensionConnection = lazyWithRetry(() =>
  import('./HandoffExtensionConnection').then(module => ({
    default: module.HandoffExtensionConnection,
  }))
);

const BookmarkBar = lazyWithRetry(() =>
  import('@/features/bookmarks/public').then(module => ({
    default: module.BookmarkBar,
  }))
);

const CensusConflictQuickAction = lazyWithRetry(() =>
  import('@/features/clinical-conflicts/public').then(module => ({
    default: module.CensusConflictQuickAction,
  }))
);

const ReminderBadge = lazyWithRetry(() =>
  import('@/features/reminders/badge').then(module => ({
    default: module.ReminderBadge,
  }))
);

const ReminderModal = lazyWithRetry(() =>
  import('@/features/reminders/modal').then(module => ({
    default: module.ReminderModal,
  }))
);

const loadReminderCenterProvider = async (): Promise<
  React.ComponentType<{ children: React.ReactNode }>
> => {
  const module = await import('@/features/reminders/provider');
  return module.ReminderCenterProvider;
};

const CensusConflictQuickActionFallback = () => (
  <button
    type="button"
    disabled
    data-census-menu-action
    data-testid="conflict-versions-loading"
    className="flex items-center gap-2 rounded-md text-slate-400 opacity-60"
  >
    Conflictos HHR
  </button>
);

const LaboratoryQuickActionFallback = () => (
  <button
    type="button"
    disabled
    aria-disabled="true"
    tabIndex={-1}
    className={`${DATE_STRIP_QUICK_ACTION_BASE_CLASS} border-emerald-200 bg-emerald-50 text-emerald-700 opacity-50`}
    title="Laboratorio / Exámenes Syslab (cargando...)"
  >
    <FlaskConical size={13} />
    <span className="hidden sm:inline">Lab</span>
  </button>
);

const AUTHENTICATED_OVERLAY_VIEWS = {
  CensusEmailConfigModal,
  GlobalPatientSearchModal,
  ReminderModal,
};

const renderAuthenticatedModuleRouter = (ui: UseUIStateReturn, shell: AppRouterShellState) => (
  <AppRouter ui={ui} shell={shell} />
);

interface AuthenticatedAppShellProps {
  auth: AuthContextType;
  dateNav: UseDateNavigationReturn;
}

const AuthenticatedAppShellInner = ({ auth, dateNav }: AuthenticatedAppShellProps) => {
  useStalenessGuard();
  useClinicalChecklistBridge(auth);
  const { dailyRecordHook, censusContextValue, censusEmailBridge, ui } = useAuthenticatedAppRuntime(
    { auth, dateNav }
  );
  const isCensusSettled =
    ui.currentModule !== 'CENSUS' ||
    Boolean(dailyRecordHook.record) ||
    dailyRecordHook.bootstrapPhase === 'record_ready' ||
    dailyRecordHook.bootstrapPhase === 'confirmed_empty' ||
    dailyRecordHook.bootstrapPhase === 'remote_record_timeout';
  const isSecondaryStartupReady = useCensusStartupReady(isCensusSettled);
  const openingDay = dateNav.currentDateString || '';
  const hasOpeningDayRemoteConfirmed = React.useSyncExternalStore(
    subscribeDailyRecordFreshness,
    () =>
      Boolean(openingDay && typeof getDailyRecordLastRemoteConfirmedAt(openingDay) === 'number'),
    () => false
  );
  const isBrowserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const isRemoteSettled =
    ui.currentModule !== 'CENSUS' ||
    hasOpeningDayRemoteConfirmed ||
    dailyRecordHook.bootstrapPhase === 'confirmed_empty' ||
    dailyRecordHook.bootstrapPhase === 'remote_record_timeout' ||
    auth.remoteSyncStatus === 'local_only' ||
    (isCensusSettled && isBrowserOffline);
  const isPostRemoteStartupReady = useCensusStartupReady(isRemoteSettled, 2_000);
  const isAppCheckReady =
    hasOpeningDayRemoteConfirmed ||
    dailyRecordHook.bootstrapPhase === 'confirmed_empty' ||
    dailyRecordHook.bootstrapPhase === 'remote_record_timeout' ||
    auth.remoteSyncStatus === 'local_only';
  useDeferredAppCheckActivation({
    enabled: true,
    ready: isAppCheckReady,
    fallbackMs: 4_000,
    idleTimeoutMs: 1_500,
  });
  useWarmDailyRecordSavePath({ ready: isPostRemoteStartupReady });
  const isLocalHygieneEligible =
    isPostRemoteStartupReady &&
    hasOpeningDayRemoteConfirmed &&
    !isBrowserOffline &&
    auth.remoteSyncStatus !== 'local_only' &&
    !isE2ERuntimeEnabled();
  React.useEffect(() => {
    if (!isLocalHygieneEligible) return undefined;
    return scheduleWhenIdle(() => {
      void import('@/services/storage/indexeddb/indexedDbLocalHygieneService')
        .then(module => module.runPostStartupLocalStorageHygiene({ activeDate: openingDay }))
        .catch(() => undefined);
    }, 5_000);
  }, [isLocalHygieneEligible, openingDay]);
  React.useEffect(() => {
    markPerf('auth-shell:mounted');
  }, []);

  const renderFeatureQuickActions = React.useCallback(
    (patients: CensusQuickActionPatient[]) => (
      <ErrorBoundary fallback={<LaboratoryQuickActionFallback />}>
        <React.Suspense fallback={<LaboratoryQuickActionFallback />}>
          <LaboratoryQuickAction patients={patients} />
        </React.Suspense>
      </ErrorBoundary>
    ),
    []
  );

  const renderCensusTrailingActions = React.useCallback(
    (patients: CensusQuickActionPatient[]) => (
      <React.Suspense fallback={<ClinicalLibraryToolbarFallback />}>
        <ClinicalLibraryQuickAction patients={patients} />
      </React.Suspense>
    ),
    []
  );

  const renderBookmarkBar = React.useCallback(() => <BookmarkBar />, []);

  const renderConflictQuickAction = React.useCallback(
    () => (
      <React.Suspense fallback={<CensusConflictQuickActionFallback />}>
        <CensusConflictQuickAction />
      </React.Suspense>
    ),
    []
  );

  const renderReminderBadge = React.useCallback(() => <ReminderBadge />, []);

  const repositories = useOptionalRepositories();
  const handlePrefetchDay = React.useCallback(
    (date: string) => {
      const dailyRecord = repositories?.dailyRecord;
      if (!dailyRecord || !date) {
        return;
      }
      void prefetchLocalDailyRecord(queryClient, dailyRecord, date).catch(() => undefined);
    },
    [repositories]
  );

  const shouldMountHandoffExtensionConnection =
    typeof window !== 'undefined' && window.location.pathname === '/conectar-entrega-turno';

  return (
    <AppProviders
      dailyRecordHook={dailyRecordHook}
      secondaryStartupReady={isPostRemoteStartupReady}
    >
      <CensusProvider value={censusContextValue}>
        {censusEmailBridge}
        <DeferredSystemHealthReporter />
        {shouldMountHandoffExtensionConnection ? (
          <React.Suspense fallback={null}>
            <LazyHandoffExtensionConnection auth={auth} />
          </React.Suspense>
        ) : null}
        <AppContent
          ui={ui}
          renderModuleRouter={renderAuthenticatedModuleRouter}
          overlayViews={AUTHENTICATED_OVERLAY_VIEWS}
          renderFeatureQuickActions={renderFeatureQuickActions}
          radiologyViewer={RadiologyViewerModal}
          renderCensusTrailingActions={renderCensusTrailingActions}
          renderBookmarkBar={renderBookmarkBar}
          renderConflictQuickAction={renderConflictQuickAction}
          renderReminderBadge={renderReminderBadge}
          loadReminderCenterProvider={loadReminderCenterProvider}
          onPrefetchModule={preloadModuleRoute}
          onPrefetchDay={handlePrefetchDay}
          secondaryStartupReady={isSecondaryStartupReady}
          postRemoteStartupReady={isPostRemoteStartupReady}
        />
      </CensusProvider>
    </AppProviders>
  );
};

export const AuthenticatedAppShell = (props: AuthenticatedAppShellProps) => {
  const existingQueryClient = React.useContext(QueryClientContext);
  if (existingQueryClient) {
    return <AuthenticatedAppShellInner {...props} />;
  }
  return (
    <QueryClientProvider client={queryClient}>
      <AuthenticatedAppShellInner {...props} />
    </QueryClientProvider>
  );
};
