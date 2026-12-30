import React from 'react';
import { MovementDateTimeField } from '@/features/census/components/movements/shared/MovementDateTimeField';

interface DischargeTimeFieldProps {
  showDateInput?: boolean;
  dateValue: string;
  value: string;
  minDate?: string;
  maxDate?: string;
  nextDay?: string;
  nextDayMaxTime?: string;
  timeError?: string;
  dateTimeError?: string;
  outsideExportDayHint?: string;
  onDateChange: (value: string) => void;
  onChange: (value: string) => void;
}

export const DischargeTimeField: React.FC<DischargeTimeFieldProps> = ({
  showDateInput = true,
  dateValue,
  value,
  minDate,
  maxDate,
  nextDay,
  nextDayMaxTime,
  timeError,
  dateTimeError,
  outsideExportDayHint,
  onDateChange,
  onChange,
}) => (
  <MovementDateTimeField
    containerClassName="pt-2"
    label={showDateInput ? 'Fecha y Hora de Alta' : 'Hora de Alta'}
    showDateInput={showDateInput}
    dateValue={dateValue}
    timeValue={value}
    minDate={minDate}
    maxDate={maxDate}
    nextDay={nextDay}
    nextDayMaxTime={nextDayMaxTime}
    timeError={timeError}
    dateTimeError={dateTimeError}
    outsideExportDayHint={outsideExportDayHint}
    onDateChange={onDateChange}
    onTimeChange={onChange}
  />
);
