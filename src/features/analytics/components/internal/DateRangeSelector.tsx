import { MONTH_NAMES } from '@/constants/export';
/**
 * DateRangeSelector Component
 * Allows selection of predefined date ranges or custom date range
 */

import React, { useState } from 'react';
import { Calendar, ChevronDown } from 'lucide-react';
import { DateRangePreset, DATE_RANGE_LABELS } from '@/features/analytics/types/minsalTypes';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';

interface DateRangeSelectorProps {
  currentPreset: DateRangePreset;
  customStartDate?: string;
  customEndDate?: string;
  currentYearMonth?: number;
  onPresetChange: (preset: DateRangePreset) => void;
  onCustomRangeChange: (startDate: string, endDate: string) => void;
  onCurrentYearMonthChange: (month: number) => void;
}

const PRESET_OPTIONS: DateRangePreset[] = [
  'today',
  'last7days',
  'lastMonth',
  'currentMonth',
  'yearToDate',
  'last3Months',
  'last6Months',
  'last12Months',
  'custom',
];

export const DateRangeSelector: React.FC<DateRangeSelectorProps> = ({
  currentPreset,
  customStartDate,
  customEndDate,
  currentYearMonth,
  onPresetChange,
  onCustomRangeChange,
  onCurrentYearMonthChange,
}) => {
  const [showCustom, setShowCustom] = useState(currentPreset === 'custom');
  const [localStart, setLocalStart] = useState(customStartDate || '');
  const [localEnd, setLocalEnd] = useState(customEndDate || '');

  const handlePresetClick = (preset: DateRangePreset) => {
    if (preset === 'custom') {
      setShowCustom(true);
    } else {
      setShowCustom(false);
      onPresetChange(preset);
    }
  };

  const handleApplyCustom = () => {
    if (localStart && localEnd) {
      onCustomRangeChange(localStart, localEnd);
    }
  };

  const today = getClinicalCalendarDateISO();
  const currentYear = Number(today.slice(0, 4));
  const maxAvailableMonth = Number(today.slice(5, 7));
  const selectedCurrentYearMonth = currentYearMonth ?? maxAvailableMonth;
  const monthOptions = MONTH_NAMES.slice(0, maxAvailableMonth);

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap gap-1.5">
        {PRESET_OPTIONS.filter(p => p !== 'custom').map(preset => (
          <button
            key={preset}
            type="button"
            onClick={() => handlePresetClick(preset)}
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
              currentPreset === preset && !showCustom
                ? 'bg-teal-700 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900'
            }`}
          >
            {DATE_RANGE_LABELS[preset]}
          </button>
        ))}
        <button
          type="button"
          onClick={() => handlePresetClick('custom')}
          className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
            showCustom
              ? 'bg-teal-700 text-white'
              : 'bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900'
          }`}
        >
          <Calendar className="h-3.5 w-3.5" />
          Personalizado
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform ${showCustom ? 'rotate-180' : ''}`}
          />
        </button>
      </div>

      {showCustom && (
        <div className="mt-3 flex flex-wrap items-center gap-2.5 border-t border-slate-100 pt-3">
          <div className="flex items-center gap-1.5">
            <label className="text-xs text-slate-600">Desde:</label>
            <input
              type="date"
              value={localStart}
              onChange={e => setLocalStart(e.target.value)}
              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20"
            />
          </div>
          <div className="flex items-center gap-1.5">
            <label className="text-xs text-slate-600">Hasta:</label>
            <input
              type="date"
              value={localEnd}
              onChange={e => setLocalEnd(e.target.value)}
              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20"
            />
          </div>
          <button
            type="button"
            onClick={handleApplyCustom}
            disabled={!localStart || !localEnd}
            className="rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-teal-800 disabled:cursor-not-allowed disabled:bg-slate-300"
          >
            Aplicar
          </button>
        </div>
      )}

      {!showCustom && currentPreset === 'currentMonth' && (
        <div className="mt-3 flex flex-wrap items-center gap-2.5 border-t border-slate-100 pt-3">
          <div className="flex items-center gap-1.5">
            <label className="text-xs text-slate-600">Mes ({currentYear}):</label>
            <select
              value={selectedCurrentYearMonth}
              onChange={event => onCurrentYearMonthChange(parseInt(event.target.value, 10))}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20"
            >
              {monthOptions.map((monthName, index) => {
                const monthValue = index + 1;
                return (
                  <option key={monthName} value={monthValue}>
                    {monthName}
                  </option>
                );
              })}
            </select>
          </div>
        </div>
      )}
    </div>
  );
};

export default DateRangeSelector;
