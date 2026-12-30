import React from 'react';
import clsx from 'clsx';
import {
  resolveDateStripDayWindow,
  resolveDateStripVisibleDays,
  resolveIsFutureDayBlocked,
} from '@/components/layout/date-strip/dateStripDayWindowController';
import {
  buildDayDateString,
  classifyDateStripDay,
} from '@/components/layout/date-strip/dateStripDayClassification';
import type { ModuleType } from '@/constants/navigationConfig';

const shortWeekdayFormatter = new Intl.DateTimeFormat('es-CL', {
  weekday: 'short',
  timeZone: 'UTC',
});
const fullDateFormatter = new Intl.DateTimeFormat('es-CL', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

interface DateStripDayButtonsProps {
  selectedDay: number;
  setSelectedDay: React.Dispatch<React.SetStateAction<number>>;
  daysInMonth: number;
  existingDaysInMonth: number[];
  selectedYear: number;
  selectedMonth: number;
  /** Hospital calendar day (YYYY-MM-DD, Rapa Nui), whatever the device zone. */
  calendarToday: string;
  /**
   * Active clinical day (YYYY-MM-DD, 08:00/09:00 shift rollover). When present, the
   * HOY marker tracks it instead of the calendar date — before the rollover the
   * night shift's clinical "today" is still the previous calendar day. Falls back to
   * the hospital calendar date when absent (e.g. handoff modules).
   */
  clinicalToday?: string;
  currentModule?: ModuleType;
  onPrefetchDay?: (dateString: string) => void;
}

export const DateStripDayButtons: React.FC<DateStripDayButtonsProps> = ({
  selectedDay,
  setSelectedDay,
  daysInMonth,
  existingDaysInMonth,
  selectedYear,
  selectedMonth,
  calendarToday,
  clinicalToday,
  currentModule,
  onPrefetchDay,
}) => {
  const [visibleDays, setVisibleDays] = React.useState(() =>
    resolveDateStripVisibleDays(
      typeof window !== 'undefined' ? window.innerWidth : 1200,
      currentModule
    )
  );
  const existingDaysSet = React.useMemo(() => new Set(existingDaysInMonth), [existingDaysInMonth]);

  React.useEffect(() => {
    const syncVisibleDays = () => {
      const next = resolveDateStripVisibleDays(
        typeof window !== 'undefined' ? window.innerWidth : 1200,
        currentModule
      );
      setVisibleDays(prev => (prev === next ? prev : next));
    };
    syncVisibleDays();
    window.addEventListener('resize', syncVisibleDays);
    return () => window.removeEventListener('resize', syncVisibleDays);
  }, [currentModule]);

  const { startDay, endDay } = resolveDateStripDayWindow({
    selectedDay,
    daysInMonth,
    visibleDays,
    currentModule,
  });

  // Census gates future days against the clinical "today" (consistent with the HOY
  // marker), so a calendar day that is still a future clinical day before the 08:00/
  // 09:00 rollover is not selectable. Handoff (no clinical day) keeps the calendar
  // reference.
  const futureBlockReferenceDay =
    currentModule === 'CENSUS' && clinicalToday ? clinicalToday : calendarToday;

  const dayButtons = Array.from(
    { length: Math.max(0, endDay - startDay + 1) },
    (_, index): React.ReactNode => {
      const day = startDay + index;
      const calendarDate = new Date(Date.UTC(selectedYear, selectedMonth, day));
      const weekday = shortWeekdayFormatter.format(calendarDate).replace(/\.$/, '');
      const fullDate = fullDateFormatter.format(calendarDate);
      const hasData = existingDaysSet.has(day);
      const isSelected = day === selectedDay;
      const classification = clinicalToday
        ? classifyDateStripDay({
            year: selectedYear,
            monthZeroBased: selectedMonth,
            day,
            clinicalToday,
          })
        : null;
      const dayDateString = buildDayDateString(selectedYear, selectedMonth, day);
      // Clinical today drives the HOY marker; fall back to the hospital calendar date when
      // no clinical day was provided (handoff modules).
      const isClinicalToday = classification
        ? classification.isClinicalToday
        : dayDateString === calendarToday;
      // A selected day before the clinical today uses a calm neutral slate tone (distinct
      // from today's teal and unselected white pills), paired with CensusStaleDayBanner.
      const isSelectedPast = isSelected && Boolean(classification?.isBeforeClinicalToday);
      const isFutureBlocked = resolveIsFutureDayBlocked({
        selectedYear,
        selectedMonth,
        day,
        referenceDay: futureBlockReferenceDay,
      });
      const triggerDayPrefetch =
        !isSelected && !isFutureBlocked && onPrefetchDay
          ? () => onPrefetchDay(dayDateString)
          : undefined;

      return (
        <button
          key={day}
          onClick={() => !isFutureBlocked && setSelectedDay(day)}
          onPointerEnter={triggerDayPrefetch}
          onFocus={triggerDayPrefetch}
          disabled={isFutureBlocked}
          aria-pressed={isSelected}
          aria-label={`${weekday} ${day} · ${fullDate}${isClinicalToday ? ' (hoy)' : ''}`}
          title={fullDate}
          className={clsx(
            'hhr-toolbar-day flex items-center justify-center font-semibold transition-colors shrink-0 relative border',
            isFutureBlocked
              ? 'bg-slate-50 text-slate-300 border-slate-100 cursor-not-allowed'
              : isSelected
                ? isClinicalToday
                  ? 'bg-teal-50 text-teal-800 font-semibold border-teal-500'
                  : isSelectedPast
                    ? 'bg-slate-200 text-slate-800 font-semibold border-slate-400'
                    : 'bg-slate-800 text-white font-semibold border-slate-800'
                : [
                    isClinicalToday
                      ? 'bg-teal-50/70 border-teal-300 text-teal-800 font-semibold hover:bg-teal-50'
                      : 'bg-white border-slate-200/80 text-slate-500 hover:bg-slate-50 hover:text-slate-700',
                  ]
          )}
        >
          {isClinicalToday ? (
            <span className="flex flex-col items-center justify-center leading-none">
              <span className="flex items-center gap-0.5">
                <span className="font-medium">{weekday}</span> <span>{day}</span>
              </span>
              <span className="font-bold tracking-wider mt-px">HOY</span>
            </span>
          ) : (
            <span className="flex items-center gap-0.5 leading-none">
              <span className="font-medium">{weekday}</span> <span>{day}</span>
            </span>
          )}
          {hasData && (
            <span
              className={clsx(
                'absolute -bottom-0.5 w-1 h-1 rounded-full',
                isFutureBlocked ? 'bg-slate-300' : isSelected ? 'bg-green-400' : 'bg-green-500'
              )}
            />
          )}
        </button>
      );
    }
  );

  return <>{dayButtons}</>;
};
