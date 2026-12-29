import { useCensusSyncProtection, SYNC_READ_ONLY_MESSAGE } from '@/hooks/useCensusSyncProtection';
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
import { useDateStripWheelNavigation } from '@/components/layout/date-strip/useDateStripWheelNavigation';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { isSpecialistCensusAccessProfile } from '@/shared/access/censusAccessProfile';
import {
  SaveButton,
  HandoffPdfButton,
  EmailButton,
  BookmarkButton,
  PdfButton,
} from './date-strip/DateStripButtonControls';
import { DateStripYearNavigator } from './date-strip/DateStripYearNavigator';
import { DateStripMonthNavigator } from './date-strip/DateStripMonthNavigator';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import { addCalendarDays } from '@/utils/clinicalDateUtils';
import type { ModuleType } from '@/constants/navigationConfig';
import { canUseDayActions } from '@/shared/access/operationalAccessPolicy';
import { useOnlineStartupReady } from '@/hooks/useDeferredStartupReady';
import { EmailDropdown } from './date-strip/actions/EmailDropdown';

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
  onExportExcel?: () => void;
  onBackupPDF?: (mode?: 'print-and-backup') => Promise<void>;
  isArchived?: boolean;
}

import type { CensusEmailBlockingIssue } from '@/shared/census/censusEmailPreflightPolicy';

export interface EmailConfigProps {
  onConfigureEmail?: () => void;
  onSendEmail?: () => void;
  emailStatus?: 'idle' | 'loading' | 'success' | 'error';
  emailErrorMessage?: string | null;
  emailBlockedReason?: string | null;
  emailBlockingIssues?: CensusEmailBlockingIssue[];
}

export interface BookmarkConfigProps {
  onToggleBookmarks?: () => void;
  showBookmarks?: boolean;
  role?: string;
}

export interface DateStripProps
  extends DateNavigationProps, DateStripActionsProps, EmailConfigProps, BookmarkConfigProps {
  isBackingUp: boolean;
  currentModule: ModuleType;
  accessProfile?: CensusAccessProfile;
  onOpenPatientSearch?: () => void;
  isLoading?: boolean;
  trailingActions?: React.ReactNode;
  onPrefetchDay?: (dateString: string) => void;
}

/** AppContentChrome opens the search with either modifier; show the one this keyboard labels. */
const resolvePatientSearchShortcut = () => {
  const runtime =
    typeof navigator === 'undefined'
      ? undefined
      : (navigator as Navigator & { userAgentData?: { platform?: string } });
  const platform =
    runtime?.userAgentData?.platform || runtime?.platform || runtime?.userAgent || '';
  return /mac|iphone|ipad|ipod/i.test(platform)
    ? { hint: '⌘K', title: '⌘K' }
    : { hint: 'Ctrl K', title: 'Ctrl+K' };
};

const DateStripComponent: React.FC<DateStripProps> = ({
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
  onExportExcel,
  onBackupPDF,
  isArchived = false,
  onConfigureEmail,
  onSendEmail,
  emailStatus = 'idle',
  emailErrorMessage,
  emailBlockedReason,
  emailBlockingIssues,
  onToggleBookmarks,
  showBookmarks,
  role,
  isBackingUp,
  currentModule,
  accessProfile = 'default',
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
  const futureBlockReferenceDay =
    currentModule === 'CENSUS' && clinicalToday ? clinicalToday : calendarToday;

  useEffect(() => {
    if (isLoading) return undefined;
    const handleDayShortcut = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return;
      }
      const delta = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
      if (!delta) return;

      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) {
        return;
      }
      if (
        delta > 0 &&
        addCalendarDays(currentDateString, delta) > addCalendarDays(futureBlockReferenceDay, 1)
      ) {
        return;
      }

      event.preventDefault();
      navigateDays(delta);
    };

    document.addEventListener('keydown', handleDayShortcut);
    return () => document.removeEventListener('keydown', handleDayShortcut);
  }, [currentDateString, futureBlockReferenceDay, isLoading, navigateDays]);
  const specialistCensusAccess =
    currentModule === 'CENSUS' && isSpecialistCensusAccessProfile(accessProfile);
  const isHandoffModule = currentModule === 'NURSING_HANDOFF';
  const canShowRoleRestrictedActions = !isGuest && !specialistCensusAccess;

  const showBookmarkAction = !isGuest && Boolean(onToggleBookmarks);
  const showHandoffPdf = isHandoffModule && !isGuest && Boolean(onBackupPDF);
  const showCensusExcelAction =
    currentModule === 'CENSUS' && canShowRoleRestrictedActions && Boolean(onExportExcel);
  const onlineStartup = useOnlineStartupReady();
  const disabledEmail = (
    <EmailButton
      disabled
      emailStatus={emailStatus}
      emailErrorMessage={onlineStartup ? emailErrorMessage : 'Sin conexión'}
    />
  );
  const showEmailAction = canShowRoleRestrictedActions && Boolean(onSendEmail);
  const showCensusPdfAction = currentModule === 'CENSUS' && Boolean(onExportPDF);
  const hasLeadingActions =
    showBookmarkAction ||
    showHandoffPdf ||
    showCensusExcelAction ||
    showEmailAction ||
    showCensusPdfAction;

  const showPatientSearch = !isHandoffModule && Boolean(onOpenPatientSearch);
  const patientSearchShortcut = resolvePatientSearchShortcut();

  // Keep the census shortcut visible, including on today, so the toolbar
  // retains its layout across day changes and refresh bootstrap.
  const syncProtected = useCensusSyncProtection();
  const isViewingClinicalToday = !clinicalToday || currentDateString === clinicalToday;
  const showGoToToday = currentModule === 'CENSUS' && Boolean(goToClinicalToday);

  useDateStripWheelNavigation({ containerRef: daysContainerRef, navigateDays });

  return (
    <div
      data-app-top-bar
      inert={isLoading || undefined}
      aria-busy={isLoading || undefined}
      className="hhr-date-strip bg-white border-b border-slate-200/80 sticky z-40 print:hidden flex items-center"
      style={{ transform: 'translateZ(0)' }}
    >
      <div className="hhr-date-strip-inner mx-auto px-3 sm:px-5 py-0.5 w-full flex items-center">
        <div className="hhr-date-navigation flex min-w-0 flex-1 items-center gap-2 max-md:overflow-x-auto">
          {hasLeadingActions && (
            <>
              <div
                inert={syncProtected || undefined}
                className="flex items-center gap-1 shrink-0 min-w-0 inert:opacity-50"
              >
                {showBookmarkAction && onToggleBookmarks && (
                  <BookmarkButton
                    onToggleBookmarks={onToggleBookmarks}
                    showBookmarks={showBookmarks}
                  />
                )}

                {showHandoffPdf && onBackupPDF && (
                  <HandoffPdfButton
                    onBackupPDF={onBackupPDF}
                    isArchived={isArchived}
                    isBackingUp={isBackingUp}
                  />
                )}

                {showCensusExcelAction && onExportExcel && (
                  <SaveButton
                    onClick={onExportExcel}
                    isArchived={isArchived}
                    isBackingUp={isBackingUp}
                  />
                )}

                {showEmailAction &&
                  (onlineStartup ? (
                    <ErrorBoundary fallback={disabledEmail}>
                      <EmailDropdown
                        onSendEmail={onSendEmail}
                        onConfigureEmail={onConfigureEmail}
                        emailStatus={emailStatus}
                        emailErrorMessage={emailErrorMessage}
                        emailBlockedReason={emailBlockedReason}
                        emailBlockingIssues={emailBlockingIssues}
                      />
                    </ErrorBoundary>
                  ) : (
                    disabledEmail
                  ))}

                {showCensusPdfAction && onExportPDF && <PdfButton onExportPDF={onExportPDF} />}
              </div>

              <div
                className="h-4 w-px bg-slate-200/70"
                data-testid="date-strip-leading-divider"
                aria-hidden="true"
              />
            </>
          )}

          <DateStripYearNavigator selectedYear={selectedYear} setSelectedYear={setSelectedYear} />

          <div className="h-4 w-px bg-slate-200/70" />

          <DateStripMonthNavigator
            selectedMonth={selectedMonth}
            onChangeMonth={changeMonth}
            onSelectMonth={(month: number) => {
              setSelectedMonth(month);
              setSelectedDay(resolveMonthLandingDay(selectedYear, month, currentModule));
            }}
          />

          <div className="h-4 w-px bg-slate-200/70" />

          <div
            ref={daysContainerRef}
            aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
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
              type="button"
              onClick={goToClinicalToday}
              disabled={isViewingClinicalToday}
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
              className={`hhr-toolbar-control flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg border px-2.5 py-0 font-semibold transition-colors ${
                isViewingClinicalToday
                  ? 'cursor-default border-transparent bg-transparent text-slate-400/75'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-900'
              }`}
              title={
                isViewingClinicalToday ? 'Ya estás viendo el día de hoy' : 'Volver al día de hoy'
              }
            >
              <CalendarClock size={13} aria-hidden="true" />
              <span className="hidden text-[11px] sm:inline">Ir a hoy</span>
            </button>
          )}

          {showPatientSearch && onOpenPatientSearch && (
            <>
              <div
                className="h-4 w-px bg-slate-200/70"
                data-testid="date-strip-quick-actions-divider"
                aria-hidden="true"
              />

              <div className="flex min-w-0 shrink-0 items-center justify-end gap-1 overflow-x-auto">
                <button
                  type="button"
                  onClick={onOpenPatientSearch}
                  aria-keyshortcuts="Control+K Meta+K"
                  className="hhr-toolbar-control flex items-center justify-center gap-1 px-3 py-0 bg-slate-50 hover:bg-slate-100 text-slate-500 hover:text-slate-700 rounded-lg border border-slate-200 transition-colors font-semibold min-w-[96px]"
                  title={`Buscar paciente (${patientSearchShortcut.title})`}
                >
                  <Search size={13} />
                  <span className="hidden sm:inline">Buscar</span>
                  {/* From xl only: on narrower bars the days keep that width. */}
                  <kbd
                    aria-hidden="true"
                    data-testid="patient-search-shortcut-hint"
                    className="hidden h-4 items-center rounded border border-slate-200 bg-white px-1 font-mono text-[9px] font-medium leading-none text-slate-500 xl:inline-flex"
                  >
                    {patientSearchShortcut.hint}
                  </kbd>
                </button>
              </div>
            </>
          )}
        </div>
        {syncProtected ? (
          <span
            role="status"
            title={SYNC_READ_ONLY_MESSAGE}
            className="ml-auto shrink-0 rounded-md bg-teal-50 px-2 py-1 text-[11px] font-medium text-teal-800"
          >
            Eloísa · Solo lectura
          </span>
        ) : (
          trailingActions && (
            <div className="ml-auto flex shrink-0 items-center gap-2 pl-2">{trailingActions}</div>
          )
        )}
      </div>
    </div>
  );
};

export const DateStrip = React.memo(DateStripComponent);
