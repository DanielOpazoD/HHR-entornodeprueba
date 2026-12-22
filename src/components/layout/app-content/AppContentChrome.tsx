import React from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { Navbar } from '@/components/layout/Navbar';
import { DateStrip } from '@/components/layout/DateStrip';
import { CensusStaleDayBanner } from '@/components/layout/app-content/CensusStaleDayBanner';
import { Lock, Search, BarChart3 } from 'lucide-react';
import { CensusToolbarMenuTargetContext } from '@/context/CensusToolbarMenuTargetContext';
import { useOptionalDailyRecordBeds } from '@/context/DailyRecordContext';
import { CensusOptionsMenu } from '@/components/layout/date-strip/CensusOptionsMenu';
import { isSpecialistCensusAccessProfile } from '@/shared/access/censusAccessProfile';
import {
  canAccessAppModuleRoute,
  canManageClinicalConflictCenter,
} from '@/shared/access/operationalAccessPolicy';
import {
  shouldRenderBookmarkBar,
  shouldRenderDateStrip,
} from '@/components/layout/app-content/appContentVisibilityController';
import {
  buildAppRouterShellState,
  buildDateStripProps,
  buildNavbarProps,
  buildCensusQuickActionPatientsFromBeds,
} from '@/components/layout/app-content/appContentChromeController';
import type { UseUIStateReturn } from '@/hooks/useAppState';
import type { AppRouterShellState } from '@/components/layout/app-content/appRouterShellState';
import type { AppContentRuntime } from '@/components/layout/app-content/useAppContentRuntime';
import type { CensusQuickActionPatient } from '@/shared/contracts/censusQuickActionPatient';
import type { ModuleType } from '@/constants/navigationConfig';

/** Isolates bed subscriptions to the census trailing actions slot so bed edits never re-render AppContentChrome or DateStrip. */
const CensusTrailingActionsSlot: React.FC<{
  renderCensusTrailingActions?: (patients: CensusQuickActionPatient[]) => React.ReactNode;
}> = React.memo(function CensusTrailingActionsSlot({ renderCensusTrailingActions }) {
  const contextBeds = useOptionalDailyRecordBeds();
  const patients = React.useMemo(
    () => buildCensusQuickActionPatientsFromBeds(contextBeds ?? undefined),
    [contextBeds]
  );
  return <>{renderCensusTrailingActions?.(patients)}</>;
});

// Listen with the visible toolbar, even while the optional dialogs are still loading.
const usePatientSearchShortcut = (togglePatientSearch: () => void): void => {
  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'k') {
        event.preventDefault();
        togglePatientSearch();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [togglePatientSearch]);
};

export interface AppContentChromeProps {
  ui: UseUIStateReturn;
  runtime: AppContentRuntime;
  onOpenCensusDate?: (date: string) => void;
  renderModuleRouter?: (ui: UseUIStateReturn, shell: AppRouterShellState) => React.ReactNode;
  renderCensusTrailingActions?: (patients: CensusQuickActionPatient[]) => React.ReactNode;
  renderBookmarkBar?: () => React.ReactNode;
  renderConflictQuickAction?: () => React.ReactNode;
  renderReminderBadge?: () => React.ReactNode;
  onPrefetchModule?: (module: ModuleType) => void;
  onPrefetchDay?: (date: string) => void;
}

export const AppContentChrome: React.FC<AppContentChromeProps> = ({
  ui,
  runtime,
  onOpenCensusDate,
  renderModuleRouter,
  renderCensusTrailingActions,
  renderBookmarkBar,
  renderConflictQuickAction,
  renderReminderBadge,
  onPrefetchModule,
  onPrefetchDay,
}) => {
  usePatientSearchShortcut(ui.patientSearchModal.toggle);
  const { auth } = runtime;
  const [handoffTarget, setHandoffTarget] = React.useState<HTMLDivElement | null>(null);

  const dateStripProps = buildDateStripProps({ ui, runtime });
  const navbarProps = buildNavbarProps({ ui, runtime });
  const appRouterShellState = buildAppRouterShellState({ ui, runtime, onOpenCensusDate });

  const showDateStrip = shouldRenderDateStrip({
    currentModule: ui.currentModule,
    censusViewMode: ui.censusViewMode,
  });

  return (
    <>
      <Navbar
        {...navbarProps}
        onPrefetchModule={onPrefetchModule}
        renderReminderBadge={renderReminderBadge}
      />

      <div className="census-operational-chrome contents">
        {showDateStrip && (
          <DateStrip
            {...dateStripProps}
            onPrefetchDay={onPrefetchDay}
            hideQuickActions={ui.currentModule === 'CENSUS'}
            trailingActions={
              ui.currentModule === 'CENSUS' ? (
                <>
                  <CensusTrailingActionsSlot
                    renderCensusTrailingActions={renderCensusTrailingActions}
                  />
                  <CensusOptionsMenu>
                    {dateStripProps.onOpenPatientSearch && (
                      <button
                        type="button"
                        data-census-menu-action
                        onClick={dateStripProps.onOpenPatientSearch}
                        title="Buscar paciente (Ctrl+K)"
                        className="flex items-center gap-2 rounded-md text-slate-600"
                      >
                        <Search size={14} />
                        Buscar paciente
                      </button>
                    )}
                    {!isSpecialistCensusAccessProfile(
                      dateStripProps.accessProfile ?? 'default'
                    ) && (
                      <button
                        type="button"
                        data-census-menu-action
                        onClick={() => ui.bedManagerModal.open()}
                        title="Bloqueo de camas"
                        className="flex items-center gap-2 rounded-md text-slate-600"
                      >
                        <Lock size={14} />
                        Camas
                      </button>
                    )}
                    {canAccessAppModuleRoute({ role: auth.role, module: 'CUDYR' }) && (
                      <button
                        type="button"
                        data-census-menu-action
                        onPointerEnter={() => onPrefetchModule?.('CUDYR')}
                        onFocus={() => onPrefetchModule?.('CUDYR')}
                        // The census stays until CUDYR is ready; a fallback shown first would make
                        // React hold the view back 300 ms.
                        onClick={() => React.startTransition(() => ui.setCurrentModule('CUDYR'))}
                        className="flex items-center gap-2 rounded-md text-teal-800"
                      >
                        <BarChart3 size={14} />
                        CUDYR · control diario
                      </button>
                    )}
                    {canManageClinicalConflictCenter(auth.role) && renderConflictQuickAction && (
                      <ErrorBoundary fallback={null}>{renderConflictQuickAction()}</ErrorBoundary>
                    )}
                    <div ref={setHandoffTarget} />
                  </CensusOptionsMenu>
                </>
              ) : undefined
            }
          />
        )}

        {showDateStrip && ui.currentModule === 'CENSUS' && dateStripProps.clinicalToday && (
          <CensusStaleDayBanner
            currentDateString={dateStripProps.currentDateString}
            clinicalToday={dateStripProps.clinicalToday}
            onGoToClinicalToday={dateStripProps.goToClinicalToday}
          />
        )}

        {renderBookmarkBar &&
          shouldRenderBookmarkBar({
            currentModule: ui.currentModule,
            censusViewMode: ui.censusViewMode,
            showBookmarksBar: ui.showBookmarksBar,
            role: auth.role,
          }) && (
            <ErrorBoundary fallback={null}>
              <React.Suspense fallback={null}>{renderBookmarkBar()}</React.Suspense>
            </ErrorBoundary>
          )}
      </div>
      <main className="max-w-screen-2xl mx-auto px-4 pt-4 pb-20 flex-1 w-full print:p-0 print:pb-0 print:max-w-none">
        <CensusToolbarMenuTargetContext.Provider value={handoffTarget}>
          {renderModuleRouter?.(ui, appRouterShellState)}
        </CensusToolbarMenuTargetContext.Provider>
      </main>
    </>
  );
};
