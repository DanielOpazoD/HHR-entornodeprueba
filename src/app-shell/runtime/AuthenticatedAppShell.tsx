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
import { useActiveFeaturesSync } from './useActiveFeaturesSync';
import { useAuthenticatedAppRuntime } from '@/app-shell/runtime/useAuthenticatedAppRuntime';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import { markPerf } from '@/shared/runtime/perfAudit';
import { scheduleWhenIdle } from '@/shared/runtime/deferredIdleSchedule';
import { isE2ELocalOnlySyncForced, isE2ERuntimeEnabled } from '@/shared/runtime/e2eRuntime';
import { ClinicalLibraryToolbarFallback } from '@/components/layout/date-strip/CensusToolbarLoadingActions';
import { buildCensusQuickActionPatientsFromBeds } from '@/components/layout/app-content/appContentChromeController';

const FugaNotificationModalHost = lazyWithRetry(() =>
  import('@/features/census/public-components').then(module => ({
    default: module.FugaNotificationModalHost,
  }))
);

const ClinicalLibraryQuickAction = lazyWithRetry(() =>
  import('@/features/clinical-library/quick-action').then(module => ({
    default: module.ClinicalLibraryQuickAction,
  }))
);

const ClinicalLibraryDrawerHost = lazyWithRetry(() =>
  import('@/features/clinical-library/quick-action').then(module => ({
    default: module.ClinicalLibraryDrawerHost,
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

const ReminderBadge = lazyWithRetry(() =>
  import('@/features/reminders/components/ReminderBadge').then(module => ({
    default: module.ReminderBadge,
  }))
);

const ReminderModal = lazyWithRetry(() =>
  import('@/features/reminders/components/ReminderModal').then(module => ({
    default: module.ReminderModal,
  }))
);

const loadReminderCenterProvider = async (): Promise<
  React.ComponentType<{ children: React.ReactNode }>
> => {
  const module = await import('@/features/reminders/context/ReminderCenterContext');
  return module.ReminderCenterProvider;
};

const renderAuthenticatedModuleRouter = (ui: UseUIStateReturn, shell: AppRouterShellState) => (
  <AppRouter ui={ui} shell={shell} />
);

const useEloisaExtensionPolicyBridge = (auth: AuthContextType): void => {
  const uid = auth.isAuthorizedSession ? auth.authorizedUser?.uid : undefined;
  const isFirebaseConnected = auth.isFirebaseConnected === true;
  const isAdmin = Boolean(uid && isAdminAppRole(auth.role));

  React.useEffect(() => {
    if (!uid || !isFirebaseConnected || isE2ELocalOnlySyncForced()) return;
    let unsubscribe = () => {};
    let disposed = false;

    const cancelIdle = scheduleWhenIdle(() => {
      if (disposed) return;
      void import('@/services/storage/eloisaExtensionPolicyService')
        .then(mod => {
          if (disposed) return;
          unsubscribe = mod.subscribeToEloisaExtensionPolicy(policy => {
            if (disposed) return;
            mod.pushEloisaExtensionPolicyToBridge(policy, {
              isAdmin,
              adminPilotAllOn: isAdmin && mod.readLocalAdminPilotPreference(),
            });
          });
        })
        .catch(() => {
          /* Ignore transient chunk-load issues on idle background bridge. */
        });
    }, 1500);

    return () => {
      disposed = true;
      cancelIdle();
      unsubscribe();
    };
  }, [uid, isFirebaseConnected, isAdmin]);
};

interface AuthenticatedAppShellProps {
  auth: AuthContextType;
  dateNav: UseDateNavigationReturn;
}

const AuthenticatedAppShellInner = ({ auth, dateNav }: AuthenticatedAppShellProps) => {
  const tools = useCensusTools();
  const overlayViews = React.useMemo(() => ({ ...tools.views, ReminderModal }), [tools]);
  useStalenessGuard();
  useClinicalChecklistBridge(auth);
  useEloisaExtensionPolicyBridge(auth);
  useActiveFeaturesSync(auth);
  const { dailyRecordHook, censusContextValue, censusEmailBridge, ui } = useAuthenticatedAppRuntime(
    { auth, dateNav }
  );
  const { bootstrapPhase, record } = dailyRecordHook;
  const outsideCensus = ui.currentModule !== 'CENSUS';
  const emptyOrTimedOut =
    bootstrapPhase === 'confirmed_empty' || bootstrapPhase === 'remote_record_timeout';
  const isCensusSettled =
    outsideCensus || Boolean(record) || bootstrapPhase === 'record_ready' || emptyOrTimedOut;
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
  const isAppCheckReady = hasOpeningDayRemoteConfirmed || emptyOrTimedOut || isGenuineLocalOnly;
  const isRemoteSettled = outsideCensus || isAppCheckReady || (isCensusSettled && isBrowserOffline);
  const isPostRemoteStartupReady = useCensusStartupReady(isRemoteSettled, 2_000);
  const onlineStartup = useOnlineStartupReady();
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

  const [libraryOpen, setLibraryOpen] = React.useState(false);
  const [libraryMinimized, setLibraryMinimized] = React.useState(false);
  const [libraryRestoreSignal, setLibraryRestoreSignal] = React.useState(0);
  const [icuOpen, setIcuOpen] = React.useState(false);

  const handleOpenOrRestoreLibrary = React.useCallback(() => {
    setIcuOpen(false);
    if (libraryOpen && libraryMinimized) {
      setLibraryRestoreSignal(count => count + 1);
      return;
    }
    setLibraryOpen(true);
  }, [libraryMinimized, libraryOpen]);

  const handleLibraryMinimizedChange = React.useCallback((minimized: boolean) => {
    setLibraryMinimized(minimized);
    if (!minimized) {
      setIcuOpen(false);
    }
  }, []);

  const handleCloseLibrary = React.useCallback(() => {
    setLibraryOpen(false);
    setLibraryMinimized(false);
    const trigger = document.querySelector<HTMLButtonElement>(
      '[data-testid="clinical-library-quick-action"]'
    );
    trigger?.focus();
  }, []);

  const handleOpenIcu = React.useCallback(() => {
    if (libraryOpen && !libraryMinimized) {
      setLibraryOpen(false);
    }
    setIcuOpen(true);
  }, [libraryMinimized, libraryOpen]);

  const handleCloseIcu = React.useCallback(() => {
    setIcuOpen(false);
    const trigger =
      document.querySelector<HTMLButtonElement>('[data-testid="census-options-trigger"]') ??
      document.querySelector<HTMLButtonElement>('[data-testid="navbar-brand-trigger"]');
    trigger?.focus();
  }, []);

  const libraryPatients = React.useMemo(
    () => (libraryOpen ? buildCensusQuickActionPatientsFromBeds(record?.beds) : []),
    [libraryOpen, record?.beds]
  );

  const renderCensusTrailingActions = React.useCallback(
    () => (
      <React.Suspense fallback={<ClinicalLibraryToolbarFallback />}>
        <ClinicalLibraryQuickAction
          isOpen={libraryOpen}
          isMinimized={libraryMinimized}
          onOpenOrRestore={handleOpenOrRestoreLibrary}
        />
      </React.Suspense>
    ),
    [handleOpenOrRestoreLibrary, libraryMinimized, libraryOpen]
  );

  const renderBookmarkBar = React.useCallback(() => <BookmarkBar />, []);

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

  const shouldMountHandoffExtensionConnection =
    typeof window !== 'undefined' && window.location.pathname === eloisaConnectionPath;

  return (
    <AppProviders
      dailyRecordHook={dailyRecordHook}
      secondaryStartupReady={isPostRemoteStartupReady}
    >
      <CensusProvider value={censusContextValue}>
        {censusEmailBridge}
        <DeferredSystemHealthReporter enabled={isPostRemoteStartupReady} />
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
          renderReminderBadge={onlineStartup ? renderReminderBadge : undefined}
          loadReminderCenterProvider={loadReminderCenterProvider}
          onPrefetchModule={preloadModuleRoute}
          onPrefetchDay={handlePrefetchDay}
          onOpenIcu={handleOpenIcu}
          secondaryStartupReady={isSecondaryStartupReady}
          postRemoteStartupReady={onlineStartup && isPostRemoteStartupReady}
        />
        {libraryOpen && (
          <React.Suspense fallback={null}>
            <ClinicalLibraryDrawerHost
              mode="documents"
              isOpen={libraryOpen}
              patients={libraryPatients}
              restoreSignal={libraryRestoreSignal}
              onClose={handleCloseLibrary}
              onMinimizedChange={handleLibraryMinimizedChange}
            />
          </React.Suspense>
        )}
        {icuOpen && (
          <React.Suspense fallback={null}>
            <ClinicalLibraryDrawerHost mode="icu" isOpen={icuOpen} onClose={handleCloseIcu} />
          </React.Suspense>
        )}
        <React.Suspense fallback={null}>
          <FugaNotificationModalHost />
        </React.Suspense>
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
