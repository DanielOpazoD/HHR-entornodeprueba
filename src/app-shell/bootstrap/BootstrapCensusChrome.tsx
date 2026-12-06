import { BOOTSTRAP_PLACEHOLDER_UID } from '@/constants/security';
import { resolveCurrentClinicalDay } from '@/utils/clinicalDayUtils';
import { CensusToolbarLoadingActions } from '@/components/layout/date-strip/CensusToolbarLoadingActions';
import React from 'react';
import { DateStrip } from '@/components/layout/DateStrip';
import { Navbar } from '@/components/layout/Navbar';
import { ViewLoader } from '@/components/ui/ViewLoader';
import { LoginShellLoadingScreen } from '@/components/ui/InitialLoadingScreen';
import { AuthContext, type AuthContextType, type UserRole } from '@/context/AuthContext';
import { UIProvider } from '@/context/UIContext';
import type { ModuleType } from '@/constants/navigationConfig';
import { CensusOperationalStateBanner, resolveCensusOperationalState } from '@/features/census';
import {
  resolveModuleFromPathname,
  shouldShowPrintButtonForModule,
} from '@/hooks/controllers/appStateNavigationController';
import { shouldRenderDateStrip } from '@/components/layout/app-content/appContentVisibilityController';
import { beginPendingLogout, markRecentManualLogout } from '@/services/auth/authLogoutState';
import { getConfirmedAuthRole } from '@/services/auth/authRoleLookup';
import {
  clearPersistedFirebaseAuthState,
  clearRecentAuthenticatedSessionHint,
} from '@/services/auth/authStorageHints';
import { canEditAnyAppModule } from '@/shared/access/operationalAccessPolicy';

const FIREBASE_AUTH_STORAGE_PREFIX = 'firebase:authUser:';
const FALLBACK_BOOTSTRAP_ROLE: UserRole = 'viewer';

const noop = () => {};
const noopAsync = async () => {};

/**
 * Real logout for the bootstrap chrome. This shell is visually identical to
 * the authenticated app while the runtime rehydrates, so the logout control
 * must work here too (it used to be a noop, which read as "logout is broken").
 */
let bootstrapLogoutInFlight = false;

const runBootstrapManualLogout = async (): Promise<void> => {
  if (bootstrapLogoutInFlight) return;
  bootstrapLogoutInFlight = true;
  const finishLogout = beginPendingLogout();
  try {
    // Inside the try on purpose: a storage write can throw (private browsing
    // quota, blocked storage), and the user must still leave the shell.
    markRecentManualLogout();
    clearRecentAuthenticatedSessionHint();
    clearPersistedFirebaseAuthState();
    const [{ recordAuditConnectionEndLocally }, { broadcastLogout }] = await Promise.all([
      import('@/services/admin/auditSession/auditConnectionTracker'),
      import('@/services/auth/authBroadcastChannel'),
    ]);
    // Firebase is not ready here: the end is kept on the device and sent at the next sign-in.
    recordAuditConnectionEndLocally(window.localStorage, 'manual', Date.now());
    broadcastLogout('manual');
  } catch {
    // Best-effort: storage or broadcast failures must not block logout.
  }

  try {
    // Match the normal logout contract: close Firebase and remove sensitive
    // owner-scoped clinical state before another person uses this browser.
    const [{ clearSessionScopedClientState }, { signOut: firebaseSessionSignOut }] =
      await Promise.all([
        import('@/services/session/sessionScopedStorageService'),
        import('@/services/auth/authSession'),
      ]);
    await Promise.allSettled([
      clearSessionScopedClientState('manual', async () => {
        try {
          await firebaseSessionSignOut();
        } finally {
          clearPersistedFirebaseAuthState();
        }
      }),
    ]);
  } finally {
    finishLogout();
    bootstrapLogoutInFlight = false;
    window.location.replace('/');
  }
};

const noopSetNumber: React.Dispatch<React.SetStateAction<number>> = () => {};
const noopImportJson: React.ChangeEventHandler<HTMLInputElement> = () => {};
const BOOTSTRAP_CENSUS_VIEW_MODE = 'REGISTER' as const;
const BOOTSTRAP_CENSUS_OPERATIONAL_STATE = resolveCensusOperationalState({
  branch: 'register',
  bootstrapPhase: 'remote_record_bootstrapping',
  syncStatus: 'idle',
  hasRecord: false,
  isAuthenticated: true,
});

const normalizeStorageUser = (value: unknown) => {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const user = value as {
    uid?: unknown;
    email?: unknown;
    displayName?: unknown;
  };

  if (typeof user.uid !== 'string' || user.uid.trim().length === 0) {
    return null;
  }

  return {
    uid: user.uid,
    email: typeof user.email === 'string' ? user.email : null,
    displayName: typeof user.displayName === 'string' ? user.displayName : null,
  };
};

const readPersistedFirebaseAuthUser = () => {
  if (typeof window === 'undefined') {
    return null;
  }

  // Auth persistence is tab-scoped (sessionStorage); ignore legacy localStorage entries.
  const storages = [window.sessionStorage];

  for (const storage of storages) {
    try {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (!key?.startsWith(FIREBASE_AUTH_STORAGE_PREFIX)) {
          continue;
        }

        const parsed = normalizeStorageUser(JSON.parse(storage.getItem(key) ?? 'null'));
        if (parsed) {
          return parsed;
        }
      }
    } catch {
      // Ignore malformed storage entries and keep probing.
    }
  }

  return null;
};

const toBootstrapDate = (isoDate: string) => ({
  selectedYear: Number(isoDate.slice(0, 4)),
  selectedMonth: Number(isoDate.slice(5, 7)) - 1,
  selectedDay: Number(isoDate.slice(8, 10)),
});

const resolveDaysInMonth = (year: number, monthIndex: number) =>
  new Date(year, monthIndex + 1, 0).getDate();

const resolveBootstrapModule = (): ModuleType => {
  if (typeof window === 'undefined') {
    return 'CENSUS';
  }

  return resolveModuleFromPathname(window.location.pathname) ?? 'CENSUS';
};

const resolveBootstrapRole = (
  persistedUser: ReturnType<typeof readPersistedFirebaseAuthUser>
): UserRole => {
  if (!persistedUser) {
    return FALLBACK_BOOTSTRAP_ROLE;
  }

  return getConfirmedAuthRole(persistedUser) ?? FALLBACK_BOOTSTRAP_ROLE;
};

const buildBootstrapAuthContextValue = (
  persistedUser: ReturnType<typeof readPersistedFirebaseAuthUser>,
  signOut: AuthContextType['signOut'] = runBootstrapManualLogout
): AuthContextType => {
  const bootstrapRole = resolveBootstrapRole(persistedUser);
  const isEditor = canEditAnyAppModule(bootstrapRole);
  const currentUser = persistedUser
    ? {
        ...persistedUser,
        role: bootstrapRole,
      }
    : ({
        uid: BOOTSTRAP_PLACEHOLDER_UID,
        email: null,
        displayName: null,
        role: bootstrapRole,
      } satisfies NonNullable<AuthContextType['currentUser']>);

  return {
    sessionState: {
      status: 'authorized',
      user: currentUser,
    },
    authRuntime: {
      sessionStatus: 'authorized',
      authLoading: false,
      isFirebaseConnected: true,
      isOnline: true,
      bootstrapPending: true,
      pendingAgeMs: 0,
      budgetProfile: 'default',
      timeoutMs: 15_000,
      runtimeState: 'recoverable',
      issues: [],
    },
    currentUser,
    authorizedUser: currentUser,
    role: bootstrapRole,
    isLoading: true,
    isAuthenticated: true,
    isAuthorizedSession: true,
    isAnonymousSignature: false,
    isUnauthorized: false,
    isEditor,
    isViewer: !isEditor,
    isFirebaseConnected: true,
    remoteSyncStatus: 'ready',
    remoteSyncState: {
      mode: 'enabled',
      reason: 'ready',
    },
    signOut,
  };
};

/**
 * `day` is the census day this chrome shows: the opening day `src/index.tsx` fixed once (`resolveOpeningCensusDay`) for
 * this page load, or the census's own selected day once it runs.
 */
export const BootstrapRouteChrome: React.FC<{
  day: string;
  onLogout?: AuthContextType['signOut'];
}> = ({ day, onLogout }) => {
  const bootstrapDate = toBootstrapDate(day);
  const [bootstrapModule] = React.useState(resolveBootstrapModule);
  const [persistedUser] = React.useState(readPersistedFirebaseAuthUser);
  const [isLoggingOut, setIsLoggingOut] = React.useState(false);
  const handleBootstrapLogout = React.useCallback(async () => {
    setIsLoggingOut(true);
    await runBootstrapManualLogout();
  }, []);
  const handleManualLogout = onLogout ?? handleBootstrapLogout;
  const authValue = React.useMemo(
    () => buildBootstrapAuthContextValue(persistedUser, handleManualLogout),
    [persistedUser, handleManualLogout]
  );
  const userEmail = persistedUser?.email ?? authValue.currentUser?.email ?? null;
  const daysInMonth = React.useMemo(
    () => resolveDaysInMonth(bootstrapDate.selectedYear, bootstrapDate.selectedMonth),
    [bootstrapDate.selectedMonth, bootstrapDate.selectedYear]
  );
  const currentDateString = `${bootstrapDate.selectedYear}-${String(bootstrapDate.selectedMonth + 1).padStart(2, '0')}-${String(bootstrapDate.selectedDay).padStart(2, '0')}`;
  const renderDateStrip = shouldRenderDateStrip({
    currentModule: bootstrapModule,
    censusViewMode: BOOTSTRAP_CENSUS_VIEW_MODE,
  });
  const canUseCensusChromeActions = bootstrapModule === 'CENSUS';
  const canUseHandoffPrintActions = shouldShowPrintButtonForModule(bootstrapModule);

  if (isLoggingOut) return <LoginShellLoadingScreen phase="closing" />;

  return (
    <UIProvider>
      <AuthContext.Provider value={authValue}>
        <div className="min-h-screen bg-slate-100 font-sans flex flex-col print:bg-white print:p-0">
          <Navbar
            currentModule={bootstrapModule}
            setModule={noop}
            censusViewMode={BOOTSTRAP_CENSUS_VIEW_MODE}
            setCensusViewMode={noop}
            onOpenBedManager={noop}
            onExportCSV={noop}
            onImportJSON={noopImportJson}
            userEmail={userEmail}
            onLogout={() => {
              void handleManualLogout();
            }}
            isFirebaseConnected
            hideRuntimeIndicators
          />
          {renderDateStrip && (
            <DateStrip
              isLoading
              hideQuickActions={canUseCensusChromeActions}
              trailingActions={
                canUseCensusChromeActions ? <CensusToolbarLoadingActions /> : undefined
              }
              selectedYear={bootstrapDate.selectedYear}
              setSelectedYear={noopSetNumber}
              selectedMonth={bootstrapDate.selectedMonth}
              setSelectedMonth={noopSetNumber}
              selectedDay={bootstrapDate.selectedDay}
              setSelectedDay={noopSetNumber}
              currentDateString={currentDateString}
              clinicalToday={resolveCurrentClinicalDay()}
              goToClinicalToday={noop}
              daysInMonth={daysInMonth}
              existingDaysInMonth={[]}
              navigateDays={noop}
              onExportPDF={canUseHandoffPrintActions ? noop : undefined}
              onExportExcel={canUseCensusChromeActions ? noop : undefined}
              onBackupExcel={canUseCensusChromeActions ? noopAsync : undefined}
              onBackupPDF={canUseHandoffPrintActions ? noopAsync : undefined}
              onConfigureEmail={canUseCensusChromeActions ? noop : undefined}
              onSendEmail={canUseCensusChromeActions ? noop : undefined}
              emailStatus="idle"
              isBackingUp={false}
              currentModule={bootstrapModule}
              onOpenBedManager={bootstrapModule === 'CENSUS' ? noop : undefined}
              onOpenPatientSearch={noop}
              onToggleBookmarks={bootstrapModule === 'CENSUS' ? noop : undefined}
              showBookmarks={false}
              role={authValue.role}
            />
          )}
          <main className="max-w-screen-2xl mx-auto px-4 pt-4 pb-20 flex-1 w-full print:p-0 print:pb-0 print:max-w-none">
            {bootstrapModule === 'CENSUS' ? (
              <CensusOperationalStateBanner state={BOOTSTRAP_CENSUS_OPERATIONAL_STATE} />
            ) : (
              <ViewLoader />
            )}
          </main>
        </div>
      </AuthContext.Provider>
    </UIProvider>
  );
};
