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
  minDate: string;
  maxDate: string;
  nextDay: string;
  nextDayMaxTime: string;
  timeError?: string;
  dateTimeError?: string;
  onDateChange: (value: string) => void;
  onTimeChange: (value: string) => void;
}

/** Focus uses the app-wide ring, which turns red with the border on an invalid value. */
const resolveFieldClassName = (hasError: boolean): string =>
  clsx(
    'w-full p-2 bg-slate-50 border rounded-lg text-sm transition-all',
    hasError ? 'border-red-300' : 'border-slate-200'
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
  onDateChange,
  onTimeChange,
}) => {
  const hasError = Boolean(timeError || dateTimeError);

  return (
    <div className={clsx('space-y-1.5', containerClassName)}>
      <label className="block text-[9px] font-bold text-slate-400 uppercase tracking-widest ml-1">
        {label}
      </label>
      <div
        className={clsx(
          'max-w-[280px] gap-2',
          showDateInput ? 'grid grid-cols-2' : 'max-w-[120px]'
        )}
      >
        {showDateInput && (
          <input
            type="date"
            min={minDate}
            max={maxDate}
            aria-invalid={Boolean(dateTimeError) || undefined}
            className={resolveFieldClassName(Boolean(dateTimeError))}
            value={dateValue}
            onChange={event => onDateChange(event.target.value)}
          />
        )}
        <Time24Input
          aria-label="Hora"
          aria-invalid={hasError || undefined}
          className={clsx(resolveFieldClassName(hasError), 'tabular-nums')}
          maxTime={resolveMovementTimeInputMax({ dateValue, nextDay, nextDayMaxTime })}
          value={timeValue}
          onValueChange={onTimeChange}
        />
      </div>
      {timeError && <p className="text-[9px] text-red-500 font-medium mt-1 pl-1">{timeError}</p>}
      {dateTimeError && (
        <p className="text-[9px] text-red-500 font-medium mt-1 pl-1">{dateTimeError}</p>
      )}
    </div>
  );
};
