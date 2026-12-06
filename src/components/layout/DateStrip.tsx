/**
 * DateStrip Component
 * Navigation bar with date selection, action buttons, and export functionality.
 */

import React, { useEffect, useRef } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { CalendarClock, Search } from 'lucide-react';
import {
  resolveShiftedMonthYear,
  resolveMonthLandingDay,
} from '@/components/layout/date-strip/dateStripNavigationController';
import { DateStripDayButtons } from '@/components/layout/date-strip/DateStripDayButtons';
import type { CensusQuickActionPatient } from '@/shared/contracts/censusQuickActionPatient';
import type { DateStripRadiologyViewer } from '@/components/layout/date-strip/dateStripRadiologyViewer';
import { useDateStripWheelNavigation } from '@/components/layout/date-strip/useDateStripWheelNavigation';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { isSpecialistCensusAccessProfile } from '@/shared/access/censusAccessProfile';
import {
  SaveButton,
  EmailButton,
  BookmarkButton,
  PdfButton,
} from './date-strip/DateStripButtonControls';
import { DateStripPeriodControl } from './date-strip/DateStripPeriodControl';
import { MONTH_NAMES } from '@/constants/export';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import type { ModuleType } from '@/constants/navigationConfig';
import { canUseDayActions } from '@/shared/access/operationalAccessPolicy';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';

const HandoffSaveDropdown = lazyWithRetry(() =>
  import('./date-strip/actions/HandoffSaveDropdown').then(module => ({
    default: module.HandoffSaveDropdown,
  }))
);
const EmailDropdown = lazyWithRetry(() =>
  import('./date-strip/actions/EmailDropdown').then(module => ({
    default: module.EmailDropdown,
  }))
);
const PdfButtons = lazyWithRetry(() =>
  import('./date-strip/actions/PdfButtons').then(module => ({
    default: module.PdfButtons,
  }))
);
const DateStripQuickActions = lazyWithRetry(() =>
  import('@/components/layout/date-strip/DateStripQuickActions').then(module => ({
    default: module.DateStripQuickActions,
  }))
);
const DateStripYearNavigator = lazyWithRetry(() =>
  import('@/components/layout/date-strip/DateStripYearNavigator').then(module => ({
    default: module.DateStripYearNavigator,
  }))
);
const DateStripMonthNavigator = lazyWithRetry(() =>
  import('@/components/layout/date-strip/DateStripMonthNavigator').then(module => ({
    default: module.DateStripMonthNavigator,
  }))
);

const DateStripActionFallback = ({ widthClassName }: { widthClassName: string }) => (
  <div
    className={`hhr-toolbar-control shrink-0 rounded-lg border border-slate-100 bg-slate-50/70 ${widthClassName}`}
    aria-hidden="true"
  />
);

export interface DateNavigationProps {
  selectedYear: number;
  setSelectedYear: React.Dispatch<React.SetStateAction<number>>;
  selectedMonth: number;
  setSelectedMonth: React.Dispatch<React.SetStateAction<number>>;
  selectedDay: number;
  setSelectedDay: React.Dispatch<React.SetStateAction<number>>;
  currentDateString: string;
  /** Active clinical day (08:00/09:00 shift rollover) — drives the HOY marker. */
  clinicalToday?: string;
  /** Jump the selection back to the clinical day (the "Ir a hoy" affordance). */
  goToClinicalToday?: () => void;
  daysInMonth: number;
  existingDaysInMonth: number[];
  navigateDays: (delta: number) => void;
}

export interface DateStripActionsProps {
  onExportPDF?: () => void;
  onPrintWithBrowserOptions?: () => void;
  onOpenBedManager?: () => void;
  onExportExcel?: () => void;
  onBackupExcel?: () => Promise<void>;
  onBackupPDF?: () => Promise<void>;
  isArchived?: boolean;
  onBackupExcelStatus?: boolean;
}

export interface EmailConfigProps {
  onConfigureEmail?: () => void;
  onSendEmail?: () => void;
  onCopyShareLink?: () => void;
  emailStatus?: 'idle' | 'loading' | 'success' | 'error';
  emailErrorMessage?: string | null;
  emailBlockedReason?: string | null;
}

export interface SyncConfigProps {
  syncStatus?: import('@/context/dailyRecordContextContracts').SyncStatus;
  lastSyncTime?: Date | null;
}

export interface BookmarkConfigProps {
  onToggleBookmarks?: () => void;
  showBookmarks?: boolean;
  role?: string;
}

export interface DateStripProps
  extends
    DateNavigationProps,
    DateStripActionsProps,
    EmailConfigProps,
    SyncConfigProps,
    BookmarkConfigProps {
  isBackingUp: boolean;
  currentModule: ModuleType;
  accessProfile?: CensusAccessProfile;
  censusQuickActionPatients?: CensusQuickActionPatient[];
  renderFeatureQuickActions?: (patients: CensusQuickActionPatient[]) => React.ReactNode;
  radiologyViewer?: DateStripRadiologyViewer;
  onOpenPatientSearch?: () => void;
  hideQuickActions?: boolean;
  isLoading?: boolean;
  trailingActions?: React.ReactNode;
  onPrefetchDay?: (dateString: string) => void;
}

export const DateStrip: React.FC<DateStripProps> = ({
  hideQuickActions = false,
  isLoading = false,
  trailingActions,
  onPrefetchDay,
  selectedYear,
  setSelectedYear,
  selectedMonth,
  setSelectedMonth,
  selectedDay,
  setSelectedDay,
  currentDateString,
  clinicalToday,
  goToClinicalToday,
  navigateDays,
  daysInMonth,
  existingDaysInMonth,
  onExportPDF,
  onPrintWithBrowserOptions,
  onOpenBedManager,
  onExportExcel,
  onBackupExcel: _onBackupExcel,
  onBackupPDF,
  isArchived = false,
  onConfigureEmail,
  onSendEmail,
  onCopyShareLink,
  emailStatus = 'idle',
  emailErrorMessage,
  emailBlockedReason,
  syncStatus: _syncStatus,
  lastSyncTime: _lastSyncTime,
  onToggleBookmarks,
  showBookmarks,
  role,
  isBackingUp,
  currentModule,
  accessProfile = 'default',
  censusQuickActionPatients = [],
  renderFeatureQuickActions,
  radiologyViewer,
  onOpenPatientSearch,
}) => {
  const daysContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = daysContainerRef.current;
    if (!container) return;
    const revealSelection = () => {
      const selected = container.querySelector('[aria-pressed="true"]');
      if (!selected || container.scrollWidth <= container.clientWidth) return;
      const bounds = container.getBoundingClientRect();
      const selection = selected.getBoundingClientRect();
      if (selection.left < bounds.left) container.scrollLeft -= bounds.left - selection.left;
      else if (selection.right > bounds.right)
        container.scrollLeft += selection.right - bounds.right;
    };
    revealSelection();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(revealSelection);
    observer.observe(container);
    return () => observer.disconnect();
  }, [selectedDay, selectedMonth, selectedYear]);

  const isGuest = !canUseDayActions(role);

  const changeMonth = (delta: number) => {
    const nextMonthYear = resolveShiftedMonthYear({
      month: selectedMonth,
      year: selectedYear,
      delta,
    });

    setSelectedMonth(nextMonthYear.month);
    setSelectedYear(nextMonthYear.year);
    setSelectedDay(resolveMonthLandingDay(nextMonthYear.year, nextMonthYear.month, currentModule));
  };

  const calendarToday = getClinicalCalendarDateISO();
  const specialistCensusAccess =
    currentModule === 'CENSUS' && isSpecialistCensusAccessProfile(accessProfile);
  const isHandoffModule = currentModule === 'NURSING_HANDOFF';
  const canShowRoleRestrictedActions = !isGuest && !specialistCensusAccess;

  const showBookmarkAction = !isGuest && Boolean(onToggleBookmarks);
  const showHandoffPdfButton = isHandoffModule && !isGuest && Boolean(onExportPDF);
  const showHandoffSaveDropdown = isHandoffModule && !isGuest;
  const showCensusExcelAction =
    currentModule === 'CENSUS' && canShowRoleRestrictedActions && Boolean(onExportExcel);
  const showEmailAction = canShowRoleRestrictedActions && Boolean(onSendEmail);
  const showCensusPdfAction = currentModule === 'CENSUS' && Boolean(onExportPDF);
  const hasLeadingActions =
    showBookmarkAction ||
    showHandoffPdfButton ||
    showHandoffSaveDropdown ||
    showCensusExcelAction ||
    showEmailAction ||
    showCensusPdfAction;

  const showPatientSearch = !isHandoffModule && Boolean(onOpenPatientSearch);
  const showClinicalQuickActions = currentModule === 'CENSUS';
  const bedManagerAction = specialistCensusAccess ? undefined : onOpenBedManager;
  const mountQuickActions = showClinicalQuickActions || Boolean(bedManagerAction);
  const showQuickActionsSection = !hideQuickActions && (showPatientSearch || mountQuickActions);

  // Keep the census shortcut visible, including on today, so the toolbar
  // retains its layout across day changes and refresh bootstrap.
  const isViewingClinicalToday = !clinicalToday || currentDateString === clinicalToday;
  const showGoToToday = currentModule === 'CENSUS' && Boolean(goToClinicalToday);

  useDateStripWheelNavigation({ containerRef: daysContainerRef, navigateDays });

  return (
    <div
      data-app-top-bar
      inert={isLoading || undefined}
      aria-busy={isLoading || undefined}
      className="hhr-date-strip bg-white border-b border-slate-200/80 shadow-[0_1px_3px_rgba(0,0,0,0.06)] sticky z-40 print:hidden flex items-center"
      style={{ transform: 'translateZ(0)' }}
    >
      <div className="hhr-date-strip-inner mx-auto px-3 sm:px-5 py-0.5 w-full flex items-center">
        <div className="hhr-date-navigation flex min-w-0 flex-1 items-center gap-2 max-md:overflow-x-auto">
          {hasLeadingActions && (
            <>
              <div className="flex items-center gap-1 shrink-0 min-w-0">
                {showBookmarkAction && onToggleBookmarks && (
                  <BookmarkButton
                    onToggleBookmarks={onToggleBookmarks}
                    showBookmarks={showBookmarks}
                  />
                )}

                {showHandoffPdfButton && onExportPDF && <PdfButton onExportPDF={onExportPDF} />}

                {showHandoffSaveDropdown && (
                  <React.Suspense
                    fallback={<DateStripActionFallback widthClassName="min-w-[40px]" />}
                  >
                    <HandoffSaveDropdown
                      onExportPDF={onExportPDF}
                      onPrintWithBrowserOptions={onPrintWithBrowserOptions}
                      onBackupPDF={onBackupPDF}
                      isArchived={isArchived}
                      isBackingUp={isBackingUp}
                      showFirebaseBackupOption={false}
                    />
                  </React.Suspense>
                )}

                {showCensusExcelAction && onExportExcel && (
                  <SaveButton
                    onClick={onExportExcel}
                    isArchived={isArchived}
                    isBackingUp={isBackingUp}
                  />
                )}

                {showEmailAction && (
                  <ErrorBoundary
                    fallback={
                      <EmailButton
                        disabled
                        emailStatus={emailStatus}
                        emailErrorMessage={emailErrorMessage}
                      />
                    }
                  >
                    <React.Suspense
                      fallback={
                        <EmailButton
                          disabled
                          emailStatus={emailStatus}
                          emailErrorMessage={emailErrorMessage}
                        />
                      }
                    >
                      <EmailDropdown
                        onSendEmail={onSendEmail}
                        onCopyShareLink={onCopyShareLink}
                        onConfigureEmail={onConfigureEmail}
                        emailStatus={emailStatus}
                        emailErrorMessage={emailErrorMessage}
                        emailBlockedReason={emailBlockedReason}
                      />
                    </React.Suspense>
                  </ErrorBoundary>
                )}

                {showCensusPdfAction && (
                  <ErrorBoundary fallback={<PdfButton disabled />}>
                    <React.Suspense fallback={<PdfButton disabled />}>
                      <PdfButtons onExportPDF={onExportPDF} />
                    </React.Suspense>
                  </ErrorBoundary>
                )}
              </div>

              <div
                className="h-4 w-px bg-slate-200/70"
                data-testid="date-strip-leading-divider"
                aria-hidden="true"
              />
            </>
          )}

          <React.Suspense
            fallback={<DateStripPeriodControl disabled kind="year" label={selectedYear} />}
          >
            <DateStripYearNavigator selectedYear={selectedYear} setSelectedYear={setSelectedYear} />
          </React.Suspense>

          <div className="h-4 w-px bg-slate-200/70" />

          <React.Suspense
            fallback={
              <DateStripPeriodControl
                disabled
                kind="month"
                label={MONTH_NAMES[selectedMonth] ?? ''}
              />
            }
          >
            <DateStripMonthNavigator
              selectedMonth={selectedMonth}
              onChangeMonth={changeMonth}
              onSelectMonth={(month: number) => {
                setSelectedMonth(month);
                setSelectedDay(resolveMonthLandingDay(selectedYear, month, currentModule));
              }}
            />
          </React.Suspense>

          <div className="h-4 w-px bg-slate-200/70" />

          <div
            ref={daysContainerRef}
            className="flex gap-1 py-0.5 overflow-hidden justify-center shrink-0"
          >
            <DateStripDayButtons
              selectedDay={selectedDay}
              setSelectedDay={setSelectedDay}
              daysInMonth={daysInMonth}
              existingDaysInMonth={existingDaysInMonth}
              selectedYear={selectedYear}
              selectedMonth={selectedMonth}
              calendarToday={calendarToday}
              clinicalToday={clinicalToday}
              currentModule={currentModule}
              onPrefetchDay={onPrefetchDay}
            />
          </div>

          {showGoToToday && (
            <button
              onClick={goToClinicalToday}
              onPointerEnter={() => {
                if (!isViewingClinicalToday && clinicalToday) {
                  onPrefetchDay?.(clinicalToday);
                }
              }}
              onFocus={() => {
                if (!isViewingClinicalToday && clinicalToday) {
                  onPrefetchDay?.(clinicalToday);
                }
              }}
              aria-label="Ir a hoy"
              aria-current={isViewingClinicalToday ? 'date' : undefined}
              className="hhr-toolbar-control flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-0 font-semibold text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-800"
              title="Volver al día de hoy"
            >
              <CalendarClock size={13} aria-hidden="true" />
              <span className="hidden sm:inline">Ir a hoy</span>
            </button>
          )}

          {showQuickActionsSection && (
            <>
              <div
                className="h-4 w-px bg-slate-200/70"
                data-testid="date-strip-quick-actions-divider"
                aria-hidden="true"
              />

              <div className="flex min-w-0 shrink-0 items-center justify-end gap-1 overflow-x-auto">
                {showPatientSearch && onOpenPatientSearch && (
                  <button
                    onClick={onOpenPatientSearch}
                    className="hhr-toolbar-control flex items-center justify-center gap-1 px-3 py-0 bg-slate-50 hover:bg-slate-100 text-slate-500 hover:text-slate-700 rounded-lg border border-slate-200 transition-colors font-semibold min-w-[96px]"
                    title="Buscar paciente (Ctrl+K)"
                  >
                    <Search size={13} />
                    <span className="hidden sm:inline">Buscar</span>
                  </button>
                )}

                {mountQuickActions && (
                  <React.Suspense
                    fallback={
                      <div
                        className="hhr-toolbar-control w-[168px] shrink-0 rounded-lg border border-slate-100 bg-slate-50/70"
                        aria-hidden="true"
                      />
                    }
                  >
                    <DateStripQuickActions
                      onOpenBedManager={bedManagerAction}
                      renderFeatureQuickActions={renderFeatureQuickActions}
                      radiologyViewer={radiologyViewer}
                      hideClinicalQuickActions={!showClinicalQuickActions}
                      censusQuickActionPatients={
                        showClinicalQuickActions ? censusQuickActionPatients : []
                      }
                    />
                  </React.Suspense>
                )}
              </div>
            </>
          )}
        </div>
        {trailingActions && (
          <div className="ml-auto flex shrink-0 items-center gap-2 pl-2">{trailingActions}</div>
        )}
      </div>
    </div>
  );
};
