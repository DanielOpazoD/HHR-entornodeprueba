import React from 'react';
import { RefreshCw, Activity, UploadCloud } from 'lucide-react';
import type {
  AnalysisResult,
  MigrationResult,
} from '@/features/admin/patient-flow/patientAnalysisUseCase';

interface SyncPanelProps {
  analysis: AnalysisResult | null;
  isAnalyzing: boolean;
  isMigrating: boolean;
  blocked?: boolean;
  migrationResult: MigrationResult | null;
  onRunAnalysis: () => void;
  onRunMigration: () => void;
}

export const SyncPanel: React.FC<SyncPanelProps> = ({
  analysis,
  isAnalyzing,
  isMigrating,
  blocked,
  migrationResult,
  onRunAnalysis,
  onRunMigration,
}) => {
  const counts = migrationResult?.data;
  const pending = analysis?.conflicts.length ?? 0;
  const ready = (analysis?.uniquePatients ?? 0) - pending;
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <div className="flex flex-col rounded-xl border border-slate-200 bg-slate-50/60 p-4">
        <div className="mb-2.5 flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600">
            <Activity size={16} />
          </div>
          <h3 className="text-sm font-semibold text-slate-900">Análisis de historial</h3>
        </div>

        <p className="mb-4 text-xs leading-relaxed text-slate-500">
          Escanea los registros diarios para reconstruir el historial clínico de cada paciente
          detectado.
        </p>

        {!analysis ? (
          <button
            type="button"
            onClick={onRunAnalysis}
            disabled={isAnalyzing || isMigrating}
            className="mt-auto inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw size={14} className={isAnalyzing ? 'animate-spin text-teal-700' : ''} />
            {isAnalyzing ? 'Analizando…' : 'Iniciar análisis retroactivo'}
          </button>
        ) : (
          <div className="flex-1 space-y-3">
            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-lg border border-slate-200 bg-white p-3">
                <div className="text-[11px] font-medium text-slate-500">Días</div>
                <div className="mt-0.5 text-lg font-semibold tabular-nums text-slate-900">
                  {analysis.totalRecords}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white p-3">
                <div className="text-[11px] font-medium text-slate-500">Pacientes</div>
                <div className="mt-0.5 text-lg font-semibold tabular-nums text-teal-700">
                  {analysis.uniquePatients}
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2">
              <span className="text-xs font-medium text-amber-900">Conflictos detectados</span>
              <span className="rounded-md border border-amber-200 bg-white px-2 py-0.5 text-xs font-semibold tabular-nums text-amber-800">
                {analysis.conflicts.length}
              </span>
            </div>
            <button
              type="button"
              disabled={isMigrating}
              onClick={onRunAnalysis}
              className="w-full text-xs font-medium text-slate-500 underline transition-colors hover:text-teal-700"
            >
              Repetir Análisis
            </button>
          </div>
        )}
      </div>

      <div className="flex flex-col rounded-xl border border-slate-200 bg-white p-4">
        <div className="mb-2.5 flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-50 text-teal-700">
            <UploadCloud size={16} />
          </div>
          <h3 className="text-sm font-semibold text-slate-900">Base maestra de pacientes</h3>
        </div>

        <p className="mb-4 text-xs leading-relaxed text-slate-500">
          {pending
            ? `Quedan fuera de la sincronización por identidad pendiente: ${pending}. Revisa la pestaña Conflictos.`
            : 'Actualiza los pacientes disponibles para el autocompletado del censo.'}
        </p>

        <button
          type="button"
          onClick={onRunMigration}
          disabled={blocked || isAnalyzing || !analysis || isMigrating || ready <= 0}
          className="mt-auto inline-flex w-full items-center justify-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isMigrating ? (
            <>
              <RefreshCw className="animate-spin" size={14} /> Sincronizando…
            </>
          ) : (
            <>Sincronizar Maestro {analysis ? `(${ready})` : ''}</>
          )}
        </button>

        {migrationResult && (
          <div
            role={migrationResult.status === 'success' ? 'status' : 'alert'}
            className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700"
          >
            <strong className="font-semibold text-slate-900">
              {!counts
                ? 'No se pudo confirmar la sincronización'
                : migrationResult.status === 'success'
                  ? 'Sincronización completa'
                  : migrationResult.status === 'partial'
                    ? 'Sincronización parcial'
                    : 'Sincronización fallida'}
            </strong>
            {counts && (
              <p className="mt-1 tabular-nums text-slate-600">
                Actualizados: {counts.successes} · Sin cambios: {counts.unchanged ?? 0} · Con error:{' '}
                {counts.errors}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
