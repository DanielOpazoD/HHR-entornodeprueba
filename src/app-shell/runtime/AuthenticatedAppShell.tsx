import { eloisaConnectionPath } from '@/shared/handoff/eloisaConnection';
import { useWarmDailyRecordSavePath } from '@/hooks/useWarmDailyRecordSavePath';
import { useStalenessGuard } from '@/hooks/useStalenessGuard';
import { useCensusStartupReady, useOnlineStartupReady } from '@/hooks/useDeferredStartupReady';
import { useDeferredAppCheckActivation } from '@/hooks/useDeferredAppCheckActivation';
import {
  getDailyRecordLastRemoteConfirmedAt,
  subscribeDailyRecordFreshness,
} from '@/hooks/controllers/dailyRecordFreshnessGateController';
import React from 'react';
import { QueryClientContext, QueryClientProvider } from '@tanstack/react-query';
import { AppContent } from '@/components/layout/AppContent';
import { AppProviders } from '@/components/AppProviders';
import { AppRouter } from '@/app-shell/routing/AppRouter';
import type { AppRouterShellState } from '@/app-shell/routing/appRouterController';
import type { UseUIStateReturn } from '@/hooks/useAppState';
import { useCensusTools } from './CensusTools';
import { preloadModuleRoute } from '@/app-shell/routing/moduleRoutePreloader';
import { CensusProvider } from '@/context/CensusContext';
import { useRepositories } from '@/context/RepositoryContext';
import { queryClient } from '@/config/queryClient';
import { prefetchLocalDailyRecord } from '@/hooks/controllers/dailyRecordQueryController';
import type { AuthContextType } from '@/context/AuthContext';
import type { UseDateNavigationReturn } from '@/hooks/useDateNavigation';
import { DeferredSystemHealthReporter } from '@/app-shell/runtime/DeferredSystemHealthReporter';
import { useClinicalChecklistBridge } from './useClinicalChecklistBridge';
import { useAuthenticatedAppRuntime } from '@/app-shell/runtime/useAuthenticatedAppRuntime';
import type { CensusQuickActionPatient } from '@/shared/contracts/censusQuickActionPatient';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { markPerf } from '@/shared/runtime/perfAudit';
import { scheduleWhenIdle } from '@/shared/runtime/deferredIdleSchedule';
import { isE2ERuntimeEnabled } from '@/shared/runtime/e2eRuntime';
import { subscribeOpenLocalSyncQueue } from '@/shared/runtime/localSyncQueueEvent';
import { ClinicalLibraryToolbarFallback } from '@/components/layout/date-strip/CensusToolbarLoadingActions';

const LocalSyncQueueModal = lazyWithRetry(() =>
  import('@/features/rayen-import/index').then(module => ({
    default: module.LocalSyncQueueModal,
  }))
);

const ClinicalLibraryQuickAction = lazyWithRetry(() =>
  import('@/features/clinical-library/quick-action').then(module => ({
    default: module.ClinicalLibraryQuickAction,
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

const renderAuthenticatedModuleRouter = (ui: UseUIStateReturn, shell: AppRouterShellState) => (
  <AppRouter ui={ui} shell={shell} />
);

interface AuthenticatedAppShellProps {
  auth: AuthContextType;
  dateNav: UseDateNavigationReturn;
}

const AuthenticatedAppShellInner = ({ auth, dateNav }: AuthenticatedAppShellProps) => {
  const tools = useCensusTools();
  const overlayViews = React.useMemo(() => ({ ...tools.views, ReminderModal }), [tools]);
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
  const isGenuineLocalOnly = auth.remoteSyncState
    ? auth.remoteSyncState.mode === 'local_only'
    : auth.remoteSyncStatus === 'local_only';
  const isRemoteSettled =
    ui.currentModule !== 'CENSUS' ||
    hasOpeningDayRemoteConfirmed ||
    dailyRecordHook.bootstrapPhase === 'confirmed_empty' ||
    dailyRecordHook.bootstrapPhase === 'remote_record_timeout' ||
    isGenuineLocalOnly ||
    (isCensusSettled && isBrowserOffline);
  const isPostRemoteStartupReady = useCensusStartupReady(isRemoteSettled, 2_000);
  const onlineStartup = useOnlineStartupReady();
  const isAppCheckReady =
    hasOpeningDayRemoteConfirmed ||
    dailyRecordHook.bootstrapPhase === 'confirmed_empty' ||
    dailyRecordHook.bootstrapPhase === 'remote_record_timeout' ||
    isGenuineLocalOnly;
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

  const repositories = useRepositories();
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

  const [isLocalSyncQueueOpen, setIsLocalSyncQueueOpen] = React.useState(false);
  React.useEffect(() => subscribeOpenLocalSyncQueue(() => setIsLocalSyncQueueOpen(true)), []);

  const shouldMountHandoffExtensionConnection =
    typeof window !== 'undefined' && window.location.pathname === eloisaConnectionPath;

  return (
    <AppProviders
      dailyRecordHook={dailyRecordHook}
      secondaryStartupReady={isPostRemoteStartupReady}
    >
      <CensusProvider value={censusContextValue}>
        {censusEmailBridge}
        <DeferredSystemHealthReporter />
        {isLocalSyncQueueOpen ? (
          <React.Suspense fallback={null}>
            <LocalSyncQueueModal
              isOpen={isLocalSyncQueueOpen}
              onClose={() => setIsLocalSyncQueueOpen(false)}
            />
          </React.Suspense>
        ) : null}
        {shouldMountHandoffExtensionConnection ? (
          <React.Suspense fallback={null}>
            <LazyHandoffExtensionConnection auth={auth} />
          </React.Suspense>
        ) : null}
        <AppContent
          ui={ui}
          renderModuleRouter={renderAuthenticatedModuleRouter}
          overlayViews={overlayViews}
          renderCensusTrailingActions={renderCensusTrailingActions}
          renderBookmarkBar={renderBookmarkBar}
          renderConflictQuickAction={renderConflictQuickAction}
          renderReminderBadge={onlineStartup ? renderReminderBadge : undefined}
          loadReminderCenterProvider={loadReminderCenterProvider}
          onPrefetchModule={preloadModuleRoute}
          onPrefetchDay={handlePrefetchDay}
          secondaryStartupReady={isSecondaryStartupReady}
          postRemoteStartupReady={onlineStartup && isPostRemoteStartupReady}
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
