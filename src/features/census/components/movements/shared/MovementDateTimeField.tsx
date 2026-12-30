import React from 'react';
import clsx from 'clsx';
import { Time24Input } from '@/components/ui/Time24Input';
import { resolveMovementTimeInputMax } from '@/features/census/controllers/clinicalShiftCalendarController';

export interface MovementDateTimeFieldProps {
  containerClassName?: string;
  label: string;
  showDateInput?: boolean;
  dateValue: string;
  timeValue: string;
  minDate?: string;
  maxDate?: string;
  nextDay?: string;
  nextDayMaxTime?: string;
  timeError?: string;
  dateTimeError?: string;
  outsideExportDayHint?: string;
  onDateChange: (value: string) => void;
  onTimeChange: (value: string) => void;
}

/** Focus uses the app-wide ring, which turns red with the border on an invalid value. */
const resolveFieldClassName = (hasError: boolean): string =>
  clsx(
    'h-9 w-full rounded-lg border bg-white px-2.5 text-sm text-slate-800 transition-colors',
    hasError ? 'border-red-300' : 'border-slate-200 hover:border-slate-300'
  );

export const MovementDateTimeField: React.FC<MovementDateTimeFieldProps> = ({
  containerClassName,
  label,
  showDateInput = true,
  dateValue,
  timeValue,
  minDate,
  maxDate,
  nextDay,
  nextDayMaxTime,
  timeError,
  dateTimeError,
  outsideExportDayHint,
  onDateChange,
  onTimeChange,
}) => {
  const hasError = Boolean(timeError || dateTimeError);
  const maxTime =
    nextDay && nextDayMaxTime
      ? resolveMovementTimeInputMax({ dateValue, nextDay, nextDayMaxTime })
      : undefined;

  return (
    <div className={clsx('space-y-1', containerClassName)}>
      <label className="block text-[11px] font-medium text-slate-600">{label}</label>
      <div
        className={clsx(
          'gap-2',
          showDateInput ? 'grid max-w-[292px] grid-cols-[minmax(154px,1fr)_92px]' : 'max-w-[120px]'
        )}
      >
        {showDateInput && (
          <input
            type="date"
            aria-label="Fecha"
            min={minDate || undefined}
            max={maxDate || undefined}
            aria-invalid={Boolean(dateTimeError) || undefined}
            className={clsx(resolveFieldClassName(Boolean(dateTimeError)), 'tabular-nums')}
            value={dateValue}
            onChange={event => onDateChange(event.target.value)}
          />
        )}
        <Time24Input
          aria-label="Hora"
          aria-invalid={hasError || undefined}
          className={clsx(resolveFieldClassName(hasError), 'tabular-nums')}
          maxTime={maxTime}
          value={timeValue}
          onValueChange={onTimeChange}
        />
      </div>
      {timeError && <p className="mt-1 text-xs font-medium text-red-600">{timeError}</p>}
      {dateTimeError && <p className="mt-1 text-xs font-medium text-red-600">{dateTimeError}</p>}
      {!hasError && outsideExportDayHint && (
        <p className="mt-1 text-[11px] leading-snug text-amber-700">{outsideExportDayHint}</p>
      )}
    </div>
  );
};
