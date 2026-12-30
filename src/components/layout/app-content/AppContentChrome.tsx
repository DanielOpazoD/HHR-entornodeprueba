import React from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { Navbar } from '@/components/layout/Navbar';
import { DateStrip } from '@/components/layout/DateStrip';
import { CensusStaleDayBanner } from '@/components/layout/app-content/CensusStaleDayBanner';
import { Activity, BarChart3, FileDown, FileImage, FileUp } from 'lucide-react';
import { CensusToolbarMenuTargetContext } from '@/context/CensusToolbarMenuTargetContext';
import {
  CensusOptionsMenu,
  CensusOptionsMenuSection,
} from '@/components/layout/date-strip/CensusOptionsMenu';
import {
  canAccessAppModuleRoute,
  canViewPrescriptions,
} from '@/shared/access/operationalAccessPolicy';
import {
  shouldRenderBookmarkBar,
  shouldRenderDateStrip,
} from '@/components/layout/app-content/appContentVisibilityController';
import {
  buildAppRouterShellState,
  buildDateStripProps,
  buildNavbarProps,
} from '@/components/layout/app-content/appContentChromeController';
import type { UseUIStateReturn } from '@/hooks/useAppState';
import type { AppRouterShellState } from '@/components/layout/app-content/appRouterShellState';
import type { AppContentRuntime } from '@/components/layout/app-content/useAppContentRuntime';
import type { ModuleType } from '@/constants/navigationConfig';

// Listen with the visible toolbar, even while the optional dialogs are still loading.
// A held key or a shortcut already taken by a focused editor must not toggle the search.
const usePatientSearchShortcut = (togglePatientSearch: () => void): void => {
  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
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
  renderCensusTrailingActions?: () => React.ReactNode;
  renderBookmarkBar?: () => React.ReactNode;
  renderReminderBadge?: () => React.ReactNode;
  onPrefetchModule?: (module: ModuleType) => void;
  onPrefetchDay?: (date: string) => void;
  onOpenIcu?: () => void;
}

export const AppContentChrome: React.FC<AppContentChromeProps> = ({
  ui,
  runtime,
  onOpenCensusDate,
  renderModuleRouter,
  renderCensusTrailingActions,
  renderBookmarkBar,
  renderReminderBadge,
  onPrefetchModule,
  onPrefetchDay,
  onOpenIcu,
}) => {
  usePatientSearchShortcut(ui.patientSearchModal.toggle);
  const { auth } = runtime;
  // Census-owned day tools portal here («Crear entrega de turno médica», «Limpiar datos del día»).
  const [toolsTarget, setToolsTarget] = React.useState<HTMLDivElement | null>(null);

  const dateStripProps = buildDateStripProps({ ui, runtime });
  const navbarProps = buildNavbarProps({ ui, runtime });
  const appRouterShellState = buildAppRouterShellState({ runtime, onOpenCensusDate });

  const showDateStrip = shouldRenderDateStrip({
    currentModule: ui.currentModule,
    censusViewMode: ui.censusViewMode,
  });

  return (
    <>
      <Navbar
        {...navbarProps}
        onPrefetchModule={onPrefetchModule}
        onOpenIcu={onOpenIcu}
        renderReminderBadge={renderReminderBadge}
      />

      <div className="census-operational-chrome contents">
        {showDateStrip && (
          <DateStrip
            {...dateStripProps}
            onPrefetchDay={onPrefetchDay}
            trailingActions={
              ui.currentModule === 'CENSUS' ? (
                <>
                  {renderCensusTrailingActions && (
                    <ErrorBoundary fallback={null}>{renderCensusTrailingActions()}</ErrorBoundary>
                  )}
                  {/* Patient search lives in the date bar itself (Buscar · ⌘K), not here. */}
                  <CensusOptionsMenu>
                    <CensusOptionsMenuSection title="Vistas clínicas">
                      {canAccessAppModuleRoute({ role: auth.role, module: 'CUDYR' }) && (
                        <button
                          type="button"
                          data-census-menu-action
                          onPointerEnter={() => onPrefetchModule?.('CUDYR')}
                          onFocus={() => onPrefetchModule?.('CUDYR')}
                          // The census stays until CUDYR is ready; a fallback shown first would
                          // make React hold the view back 300 ms.
                          onClick={() => React.startTransition(() => ui.setCurrentModule('CUDYR'))}
                          className="flex items-center gap-2 rounded-md text-teal-800"
                        >
                          <BarChart3 size={14} aria-hidden="true" />
                          CUDYR · control diario
                        </button>
                      )}
                      {canAccessAppModuleRoute({ role: auth.role, module: 'AUDIT_DOCUMENTS' }) && (
                        <button
                          type="button"
                          data-census-menu-action
                          onPointerEnter={() => onPrefetchModule?.('AUDIT_DOCUMENTS')}
                          onFocus={() => onPrefetchModule?.('AUDIT_DOCUMENTS')}
                          onClick={() =>
                            React.startTransition(() => ui.setCurrentModule('AUDIT_DOCUMENTS'))
                          }
                          className="flex items-center gap-2 rounded-md text-slate-700"
                        >
                          <FileDown size={14} aria-hidden="true" />
                          Documentos para auditoría
                        </button>
                      )}
                    </CensusOptionsMenuSection>
                    <CensusOptionsMenuSection title="Herramientas clínicas">
                      {onOpenIcu && (
                        <button
                          type="button"
                          data-census-menu-action
                          onClick={onOpenIcu}
                          className="flex items-center gap-2 rounded-md text-slate-700"
                        >
                          <Activity size={14} aria-hidden="true" />
                          Calculadoras y apoyo UCI
                        </button>
                      )}
                      {canViewPrescriptions(auth.role) && (
                        <a
                          href="/documentos/pendientes"
                          data-census-menu-action
                          className="flex items-center gap-2 rounded-md text-slate-700"
                        >
                          <FileUp size={14} aria-hidden="true" />
                          Pendientes Eloísa
                        </a>
                      )}
                      {canViewPrescriptions(auth.role) && (
                        <a
                          href="/recetas/visor"
                          data-census-menu-action
                          className="flex items-center gap-2 rounded-md text-slate-700"
                        >
                          <FileImage size={14} aria-hidden="true" />
                          Recetas
                        </a>
                      )}
                    </CensusOptionsMenuSection>
                    <CensusOptionsMenuSection title="Herramientas del día">
                      <div ref={setToolsTarget} />
                    </CensusOptionsMenuSection>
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
      <main className="max-w-screen-2xl mx-auto px-4 pt-2 pb-16 flex-1 w-full print:p-0 print:pb-0 print:max-w-none">
        <CensusToolbarMenuTargetContext.Provider value={toolsTarget}>
          {renderModuleRouter?.(ui, appRouterShellState)}
        </CensusToolbarMenuTargetContext.Provider>
      </main>
    </>
  );
};
