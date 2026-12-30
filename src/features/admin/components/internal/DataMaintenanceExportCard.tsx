import React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  Database,
  Download,
  FileJson,
  ShieldCheck,
} from 'lucide-react';
import clsx from 'clsx';

interface DataMaintenanceExportCardProps {
  isExporting: boolean;
  exportError: string | null;
  exportWarning: string | null;
  exportSuccess: boolean;
  exportingScope: 'month' | 'year' | null;
  selectedYear: number;
  selectedMonth: number;
  years: number[];
  months: Array<{ value: number; label: string }>;
  onSelectYear: (year: number) => void;
  onSelectMonth: (month: number) => void;
  onExport: (scope: 'month' | 'year') => void;
}

export const DataMaintenanceExportCard: React.FC<DataMaintenanceExportCardProps> = ({
  isExporting,
  exportError,
  exportWarning,
  exportSuccess,
  exportingScope,
  selectedYear,
  selectedMonth,
  years,
  months,
  onSelectYear,
  onSelectMonth,
  onExport,
}) => (
  <section className="flex flex-col rounded-xl border border-slate-200 bg-white p-4">
    <div className="mb-3 flex items-start gap-2.5">
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-teal-700">
        <Download size={16} aria-hidden="true" />
      </div>
      <div>
        <h2 className="text-sm font-semibold text-slate-900">Exportar respaldo por período</h2>
        <p className="mt-0.5 text-xs text-slate-500">
          Descarga los registros de un mes o del año en curso en JSON.
        </p>
      </div>
    </div>

    <div className="mb-4 grid grid-cols-2 gap-2.5">
      <div className="space-y-1">
        <label
          htmlFor="data-maintenance-export-year"
          className="text-[11px] font-medium text-slate-600"
        >
          Año
        </label>
        <div className="relative">
          <select
            id="data-maintenance-export-year"
            name="dataMaintenanceExportYear"
            value={selectedYear}
            onChange={event => onSelectYear(parseInt(event.target.value, 10))}
            className="h-9 w-full appearance-none rounded-lg border border-slate-200 bg-white px-3 pr-8 text-xs font-medium text-slate-800 outline-none transition-colors focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20"
          >
            {years.map(year => (
              <option key={year} value={year}>
                {year}
              </option>
            ))}
          </select>
          <ChevronDown
            className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400"
            size={13}
          />
        </div>
      </div>
      <div className="space-y-1">
        <label
          htmlFor="data-maintenance-export-month"
          className="text-[11px] font-medium text-slate-600"
        >
          Mes
        </label>
        <div className="relative">
          <select
            id="data-maintenance-export-month"
            name="dataMaintenanceExportMonth"
            value={selectedMonth}
            onChange={event => onSelectMonth(parseInt(event.target.value, 10))}
            className="h-9 w-full appearance-none rounded-lg border border-slate-200 bg-white px-3 pr-8 text-xs font-medium text-slate-800 outline-none transition-colors focus:border-teal-600 focus:ring-2 focus:ring-teal-500/20"
          >
            {months.map(month => (
              <option key={month.value} value={month.value}>
                {month.label}
              </option>
            ))}
          </select>
          <ChevronDown
            className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400"
            size={13}
          />
        </div>
      </div>
    </div>

    <div className="mt-auto space-y-2.5">
      {exportError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700"
        >
          <AlertCircle size={14} className="shrink-0" />
          {exportError}
        </div>
      )}
      {exportWarning && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800"
        >
          <AlertTriangle size={14} className="shrink-0" />
          {exportWarning}
        </div>
      )}
      {exportSuccess && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700">
          <ShieldCheck size={14} className="shrink-0" />
          Respaldo generado correctamente
        </div>
      )}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => onExport('month')}
          disabled={isExporting}
          className={clsx(
            'inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors',
            isExporting
              ? 'cursor-not-allowed bg-slate-100 text-slate-400'
              : 'bg-teal-700 text-white hover:bg-teal-800'
          )}
        >
          {isExporting && exportingScope === 'month' ? (
            <Database className="animate-spin" size={14} />
          ) : (
            <FileJson size={14} />
          )}
          {isExporting && exportingScope === 'month' ? 'Procesando…' : 'Descargar mes en JSON'}
        </button>
        <button
          type="button"
          onClick={() => onExport('year')}
          disabled={isExporting}
          className={clsx(
            'inline-flex items-center justify-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors',
            isExporting
              ? 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400'
              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
          )}
        >
          {isExporting && exportingScope === 'year' ? (
            <Database className="animate-spin" size={14} />
          ) : (
            <Download size={14} />
          )}
          {isExporting && exportingScope === 'year'
            ? 'Procesando…'
            : 'Descargar año hasta la fecha'}
        </button>
      </div>
    </div>
  </section>
);
