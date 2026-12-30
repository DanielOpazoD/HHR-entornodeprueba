import React from 'react';
import { Conflict } from '@/features/admin/hooks/usePatientAnalysis';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { RefreshCw, History, ShieldCheck, CheckCircle, Info, Check } from 'lucide-react';
import clsx from 'clsx';

interface ConflictPanelProps {
  conflicts: Conflict[];
  onResolve: (rut: string, correctName: string, harmonizeHistory: boolean) => void;
  isHarmonizing?: boolean;
}

export const ConflictPanel: React.FC<ConflictPanelProps> = ({
  conflicts,
  onResolve,
  isHarmonizing,
}) => {
  // Default to master index only; modifying historical daily census records requires explicit opt-in.
  const [applyToHistory, setApplyToHistory] = React.useState(false);

  return (
    <div className="space-y-4">
      {isHarmonizing && (
        <div
          role="status"
          className="flex items-center justify-center gap-2.5 rounded-lg border border-teal-200 bg-teal-50 p-3 text-teal-900"
        >
          <RefreshCw className="animate-spin text-teal-700" size={15} />
          <span className="text-xs font-semibold">
            Armonizando registros históricos… por favor espera
          </span>
        </div>
      )}

      {conflicts.length > 0 && (
        <div
          className={clsx(
            'flex flex-col justify-between gap-3 rounded-xl border p-3.5 sm:flex-row sm:items-center',
            applyToHistory ? 'border-amber-200 bg-amber-50/70' : 'border-slate-200 bg-slate-50/70'
          )}
        >
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600">
              <History size={15} />
            </div>
            <div>
              <h4 className="text-xs font-semibold text-slate-800">
                Alcance de la unificación de identidad
              </h4>
              <p className="text-[11px] text-slate-600">
                {applyToHistory
                  ? 'Corrección histórica activa: además del índice maestro, modificará censos diarios anteriores.'
                  : 'Solo índice maestro: conserva intactos los censos diarios históricos.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-pressed={applyToHistory}
            onClick={() => setApplyToHistory(value => !value)}
            className={clsx(
              'inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors',
              applyToHistory
                ? 'border-amber-300 bg-white text-amber-900 hover:bg-amber-50'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            )}
          >
            <ShieldCheck
              size={14}
              className={applyToHistory ? 'text-amber-600' : 'text-slate-400'}
            />
            {applyToHistory ? 'Incluir historial (activo)' : 'Solo índice maestro'}
          </button>
        </div>
      )}

      {conflicts.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 p-8 text-center">
          <CheckCircle size={28} className="mx-auto mb-2.5 text-emerald-500" />
          <h3 className="text-sm font-semibold text-slate-800">Sin conflictos</h3>
          <p className="mt-1 text-xs text-slate-500">
            No se detectaron inconsistencias de identidad en el historial analizado.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <Info size={14} className="text-slate-400" />
            <span>Inconsistencias de identidad detectadas ({conflicts.length})</span>
          </div>
          {conflicts.map(c => (
            <div
              key={c.rut}
              className="rounded-xl border border-slate-200 bg-white p-4 transition-colors hover:border-slate-300"
            >
              <div className="mb-3 flex items-start justify-between gap-2">
                <div>
                  <div className="font-mono text-sm font-semibold tracking-tight text-slate-800">
                    {c.rut}
                  </div>
                  <div className="text-xs text-amber-700">{c.description}</div>
                </div>
                <span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 tabular-nums">
                  {c.records.length} ocurrencias
                </span>
              </div>

              <div className="mb-3 space-y-1.5">
                <p className="text-[11px] font-medium text-slate-500">
                  Selecciona el nombre correcto:
                </p>
                <div className="grid grid-cols-1 gap-1.5">
                  {c.options.map(option => (
                    <button
                      key={option}
                      type="button"
                      disabled={isHarmonizing}
                      onClick={() => onResolve(c.rut, option, applyToHistory)}
                      className="group flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-left text-xs transition-colors hover:border-teal-300 hover:bg-teal-50/50 disabled:opacity-50"
                    >
                      <span className="font-medium text-slate-800">{option}</span>
                      <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-teal-700 transition-colors group-hover:border-teal-700 group-hover:bg-teal-700 group-hover:text-white">
                        <Check size={11} /> Unificar {applyToHistory ? 'y corregir historial' : ''}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="border-t border-slate-100 pt-2.5">
                <p className="mb-1.5 text-[11px] font-medium text-slate-500">Fechas detectadas:</p>
                <div className="flex flex-wrap gap-1.5">
                  {c.records.map(({ date: r, bedId, crib }) => (
                    <span
                      key={r + bedId + (crib ? 'crib' : '')}
                      className="rounded-md border border-slate-200/80 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-600 tabular-nums"
                    >
                      {formatDateDDMMYYYY(r)}
                      {crib && ' · Cuna'}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
