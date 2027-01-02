import React from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { Navbar } from '@/components/layout/Navbar';
import { DateStrip } from '@/components/layout/DateStrip';
import { Activity, BarChart3, CalendarClock, FileDown } from 'lucide-react';
import { formatDateForDisplay } from '@/utils/dateDisplayUtils';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';
import { CensusToolbarMenuTargetContext } from '@/context/CensusToolbarMenuTargetContext';
import {
  CensusOptionsMenu,
  CensusOptionsMenuSection,
} from '@/components/layout/date-strip/CensusOptionsMenu';
import { canAccessAppModuleRoute } from '@/shared/access/operationalAccessPolicy';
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

interface CensusStaleDayBannerProps {
  /** The day currently being viewed (YYYY-MM-DD). */
  currentDateString: string;
  /** Active clinical day (YYYY-MM-DD, 08:00/09:00 shift rollover). */
  clinicalToday: string;
  /** Direct jump back to the active clinical day. */
  onGoToClinicalToday?: () => void;
}

/**
 * Thin "third bar" that sits directly under the date strip (the white bar) whenever
 * the census is parked on a day other than the clinical "today" — a continuous,
 * non-modal cue in smaller type. Renders nothing when already on the clinical day, so
 * the night shift working its own clinical day before the rollover never sees it.
 *
 * Shares the responsive chrome offset; layered below the date strip. Its fixed one-line height
 * (`h-7`) is what the census table header adds to its own sticky offset, so neither covers the other.
 */
export const CensusStaleDayBanner: React.FC<CensusStaleDayBannerProps> = ({
  currentDateString,
  clinicalToday,
  onGoToClinicalToday,
}) => {
  if (!clinicalToday || currentDateString === clinicalToday) {
    return null;
  }

  const viewedLabel = formatDateForDisplay(currentDateString);
  const todayLabel = formatDateForDisplay(clinicalToday);

  return (
    <div
      data-app-top-bar
      data-stale-day-banner
      role="status"
      aria-live="polite"
      style={{ zIndex: LAYER_Z_INDEX.staleDayNotice }}
      className="sticky top-[var(--hhr-chrome-height)] flex h-7 items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 text-slate-600 print:hidden"
    >
      <CalendarClock size={13} className="shrink-0 text-slate-500" aria-hidden="true" />
      <p className="flex-1 truncate text-[11px] leading-tight">
        Estás viendo el <span className="font-semibold">{viewedLabel}</span>. El día de hoy es{' '}
        <span className="font-semibold">{todayLabel}</span>.
      </p>
      {onGoToClinicalToday ? (
        <button
          type="button"
          onClick={onGoToClinicalToday}
          className="shrink-0 rounded px-2 py-0.5 text-[11px] font-semibold text-teal-700 transition-colors hover:bg-teal-50 hover:text-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
        >
          Volver a hoy
        </button>
      ) : null}
    </div>
  );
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
                    {onOpenIcu && (
                      <CensusOptionsMenuSection title="Herramientas clínicas">
                        <button
                          type="button"
                          data-census-menu-action
                          onClick={onOpenIcu}
                          className="flex items-center gap-2 rounded-md text-slate-700"
                        >
                          <Activity size={14} aria-hidden="true" />
                          Calculadoras y apoyo UCI
                        </button>
                      </CensusOptionsMenuSection>
                    )}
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
