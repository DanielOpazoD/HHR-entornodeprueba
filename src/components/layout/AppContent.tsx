import React from 'react';
import { UseUIStateReturn } from '@/hooks/useUIState';
import { AppContentChrome } from '@/components/layout/app-content/AppContentChrome';
import { useAppContentRuntime } from '@/components/layout/app-content/useAppContentRuntime';
import { useAppContentShellEffects } from '@/components/layout/app-content/useAppContentShellEffects';
import { buildOpenCensusDateHandler } from '@/components/layout/app-content/appContentCensusDateController';
import type { ModuleType } from '@/constants/navigationConfig';
import {
  loadReminderCenterProvider,
  type ReminderCenterProviderComponent,
} from '@/components/layout/app-content/reminderCenterProviderLoader';

const resolveModuleTheme = (mod: ModuleType): 'census' | 'nursing-handoff' =>
  mod === 'NURSING_HANDOFF' || mod === 'CUDYR' ? 'nursing-handoff' : 'census';
import type { CensusQuickActionPatient } from '@/shared/contracts/censusQuickActionPatient';
import type { DateStripRadiologyViewer } from '@/components/layout/date-strip/dateStripRadiologyViewer';
import type { AppRouterShellState } from '@/app-shell/routing/appRouterController';
import type { AppContentOverlayViews } from '@/components/layout/app-content/AppContentOverlays';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import {
  ReminderCenterContext,
  unavailableReminderCenterValue,
  useReminderCenter,
  type ReminderCenterContextValue,
} from '@/context/reminderCenterContextContract';
import { scheduleWhenIdle } from '@/shared/runtime/deferredIdleSchedule';

const REMINDER_CENTER_IDLE_TIMEOUT_MS = 600;

const AppContentOverlays = lazyWithRetry(() =>
  import('@/components/layout/app-content/AppContentOverlays').then(module => ({
    default: module.AppContentOverlays,
  }))
);

interface AppContentProps {
  ui: UseUIStateReturn;
  renderModuleRouter?: (ui: UseUIStateReturn, shell: AppRouterShellState) => React.ReactNode;
  overlayViews?: AppContentOverlayViews;
  renderFeatureQuickActions?: (patients: CensusQuickActionPatient[]) => React.ReactNode;
  radiologyViewer?: DateStripRadiologyViewer;
  /** Acciones visibles al extremo derecho de la barra de fechas del censo (p. ej. «Documentos»). */
  renderCensusTrailingActions?: (patients: CensusQuickActionPatient[]) => React.ReactNode;
  /** Warms a lazy module chunk on hover/focus before the user clicks its tab. */
  onPrefetchModule?: (module: ModuleType) => void;
  /** Warms a hovered/focused calendar day from local IndexedDB before click. */
  onPrefetchDay?: (date: string) => void;
  /** Allows secondary shell overlays to yield to initial census paint. */
  secondaryStartupReady?: boolean;
  /** Allows remote-backed secondary subsystems (reminders, backup archive probe) to yield to opening census remote confirmation. */
  postRemoteStartupReady?: boolean;
}

// Publish the deferred runtime through a provider that is present from the first
// render. Inserting the loaded provider around the chrome remounts the census.
const ReminderCenterValueBridge = ({
  onChange,
}: {
  onChange: (value: ReminderCenterContextValue) => void;
}) => {
  const value = useReminderCenter();
  React.useEffect(() => onChange(value), [value, onChange]);
  return null;
};

const DeferredReminderCenterProvider: React.FC<{
  children: React.ReactNode;
  ready?: boolean;
}> = ({ children, ready = true }) => {
  const [Provider, setProvider] = React.useState<ReminderCenterProviderComponent | null>(null);
  const [loadedValue, setLoadedValue] = React.useState<ReminderCenterContextValue | null>(null);
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [eagerRequested, setEagerRequested] = React.useState(false);
  const pendingOpenRef = React.useRef(false);

  React.useEffect(() => {
    if (Provider || (!ready && !eagerRequested)) return undefined;
    let mounted = true;
    const startLoad = () => {
      void loadReminderCenterProvider()
        .then(provider => {
          if (mounted) {
            setLoadFailed(false);
            setProvider(() => provider);
          }
        })
        .catch(() => {
          // Optional reminders must not interrupt the authenticated clinical shell.
          if (mounted) setLoadFailed(true);
        });
    };
    if (eagerRequested) {
      startLoad();
      return () => {
        mounted = false;
      };
    }
    const cancelIdle = scheduleWhenIdle(startLoad, REMINDER_CENTER_IDLE_TIMEOUT_MS);
    return () => {
      mounted = false;
      cancelIdle();
    };
  }, [Provider, eagerRequested, ready]);

  React.useEffect(() => {
    if (loadedValue && pendingOpenRef.current) {
      pendingOpenRef.current = false;
      loadedValue.openCenter();
    }
  }, [loadedValue]);

  const deferredOpenCenter = React.useCallback(() => {
    pendingOpenRef.current = true;
    setEagerRequested(true);
  }, []);

  const fallbackValue = React.useMemo<ReminderCenterContextValue>(
    () => ({
      ...unavailableReminderCenterValue,
      loading: !loadFailed,
      openCenter: deferredOpenCenter,
    }),
    [deferredOpenCenter, loadFailed]
  );

  return (
    <ReminderCenterContext.Provider value={loadedValue ?? fallbackValue}>
      {Provider ? (
        <Provider>
          <ReminderCenterValueBridge onChange={setLoadedValue} />
        </Provider>
      ) : null}
      {children}
    </ReminderCenterContext.Provider>
  );
};

export const AppContent: React.FC<AppContentProps> = ({
  ui,
  renderModuleRouter,
  overlayViews,
  renderFeatureQuickActions,
  radiologyViewer,
  renderCensusTrailingActions,
  onPrefetchModule,
  onPrefetchDay,
  secondaryStartupReady = true,
  postRemoteStartupReady = secondaryStartupReady,
}) => {
  const runtime = useAppContentRuntime({
    ui,
    canVerifyArchiveStatusReady: postRemoteStartupReady,
  });
  const { auth, dateNav } = runtime;

  const openCensusDate = React.useMemo(
    () =>
      buildOpenCensusDateHandler({
        setCurrentModule: ui.setCurrentModule,
        setCensusViewMode: ui.setCensusViewMode,
        setSelectedYear: dateNav.setSelectedYear,
        setSelectedMonth: dateNav.setSelectedMonth,
        setSelectedDay: dateNav.setSelectedDay,
      }),
    [
      dateNav.setSelectedDay,
      dateNav.setSelectedMonth,
      dateNav.setSelectedYear,
      ui.setCensusViewMode,
      ui.setCurrentModule,
    ]
  );

  useAppContentShellEffects({
    role: auth.role,
    currentModule: ui.currentModule,
    setCurrentModule: ui.setCurrentModule,
    setSelectedShift: ui.setSelectedShift,
  });

  return (
    <DeferredReminderCenterProvider ready={postRemoteStartupReady}>
      <div
        data-module={resolveModuleTheme(ui.currentModule)}
        className="min-h-screen bg-slate-100 font-sans flex flex-col print:bg-white print:p-0"
      >
        <AppContentChrome
          ui={ui}
          runtime={runtime}
          onOpenCensusDate={openCensusDate}
          renderModuleRouter={renderModuleRouter}
          renderFeatureQuickActions={renderFeatureQuickActions}
          radiologyViewer={radiologyViewer}
          renderCensusTrailingActions={renderCensusTrailingActions}
          onPrefetchModule={onPrefetchModule}
          onPrefetchDay={onPrefetchDay}
        />
        {secondaryStartupReady ? (
          <React.Suspense fallback={null}>
            <AppContentOverlays
              ui={ui}
              runtime={runtime}
              onOpenCensusDate={openCensusDate}
              overlayViews={overlayViews}
            />
          </React.Suspense>
        ) : null}
      </div>
    </DeferredReminderCenterProvider>
  );
};
