import React, { useState } from 'react';
import { Upload, FileJson, CheckCircle2, AlertCircle, AlertTriangle, Loader2 } from 'lucide-react';
import {
  MonthBackup,
  validateBackupFile,
  importRecordsFromBackup,
  summarizeBackupImportOutcome,
  type BackupImportResult,
} from '@/features/admin/services/dataMaintenanceService';
import { BaseModal } from '@/components/shared/BaseModal';

interface DataImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export const DataImportModal: React.FC<DataImportModalProps> = ({ isOpen, onClose, onSuccess }) => {
  const [file, setFile] = useState<File | null>(null);
  const [backupData, setBackupData] = useState<MonthBackup | null>(null);
  const [status, setStatus] = useState<
    'IDLE' | 'READING' | 'VALIDATED' | 'IMPORTING' | 'DONE' | 'ERROR'
  >('IDLE');
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [results, setResults] = useState<BackupImportResult>({
    success: 0,
    failed: 0,
    repaired: 0,
    outcome: 'clean',
  });
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const progressPercent =
    progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : 0;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (!selectedFile) return;

    setFile(selectedFile);
    setStatus('READING');
    setError(null);

    const reader = new FileReader();
    reader.onload = event => {
      try {
        const content = JSON.parse(event.target?.result as string);
        if (validateBackupFile(content)) {
          setBackupData(content);
          setStatus('VALIDATED');
        } else {
          setError('El archivo no tiene el formato de respaldo válido de HospitalizadosHHR.');
          setStatus('ERROR');
        }
      } catch (_err) {
        setError('Error al leer el archivo JSON. Asegúrese de que sea un archivo válido.');
        setStatus('ERROR');
      }
    };
    reader.readAsText(selectedFile);
  };

  const handleImport = async () => {
    if (!backupData) return;

    setStatus('IMPORTING');
    setProgress({ current: 0, total: backupData.records.length });
    try {
      const res = await importRecordsFromBackup(backupData, (current, total) => {
        setProgress({ current, total });
      });
      setResults(res);
      setStatus('DONE');
      if (res.outcome !== 'blocked') {
        onSuccess();
      }
    } catch (_err) {
      setError('Error crítico durante la importación. Algunos datos pueden no haberse guardado.');
      setStatus('ERROR');
    }
  };

  const reset = () => {
    setFile(null);
    setBackupData(null);
    setStatus('IDLE');
    setProgress({ current: 0, total: 0 });
    setError(null);
  };

  const outcomeTone =
    results.outcome === 'blocked'
      ? {
          role: 'alert' as const,
          iconWrap: 'bg-rose-50 text-rose-600',
          Icon: AlertCircle,
          heading: 'Importación bloqueada',
          summaryClass: 'text-rose-700',
        }
      : results.outcome === 'partial'
        ? {
            role: 'status' as const,
            iconWrap: 'bg-amber-50 text-amber-600',
            Icon: AlertTriangle,
            heading: 'Importación parcial',
            summaryClass: 'text-amber-800',
          }
        : {
            role: 'status' as const,
            iconWrap: 'bg-emerald-50 text-emerald-600',
            Icon: CheckCircle2,
            heading:
              results.outcome === 'repaired'
                ? 'Importación completada con reparaciones'
                : 'Importación completada',
            summaryClass: 'text-slate-600',
          };

  const OutcomeIcon = outcomeTone.Icon;

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title="Importar respaldo mensual"
      icon={<Upload size={18} />}
      size="lg"
      headerIconColor="text-teal-700"
    >
      <div className="space-y-5">
        {status === 'IDLE' && (
          <div className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-200 bg-slate-50/50 p-7 transition-colors hover:border-teal-300">
            <input
              type="file"
              accept=".json"
              onChange={handleFileChange}
              className="hidden"
              id="backup-upload"
            />
            <label htmlFor="backup-upload" className="flex cursor-pointer flex-col items-center">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-teal-50 text-teal-700">
                <FileJson size={24} />
              </div>
              <p className="text-sm font-semibold text-slate-800">Seleccionar archivo .json</p>
              <p className="mt-1 text-xs text-slate-500">
                Respaldo mensual o anual generado desde HHR
              </p>
            </label>
          </div>
        )}

        {(status === 'READING' || status === 'VALIDATED') && backupData && (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
              <div className="rounded-lg border border-slate-200 bg-white p-2 text-teal-700">
                <FileJson size={20} />
              </div>
              <div className="flex-1 min-w-0">
                <p className="truncate text-sm font-semibold text-slate-800">{file?.name}</p>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500 tabular-nums">
                  <span>
                    Período: {backupData.month}/{backupData.year}
                  </span>
                  <span>Registros: {backupData.recordCount} días</span>
                </div>
              </div>
              <CheckCircle2 className="shrink-0 text-emerald-600" size={18} />
            </div>

            <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <AlertCircle className="mt-0.5 shrink-0 text-amber-600" size={15} />
              <p className="leading-relaxed">
                <strong>Atención:</strong> la importación sobrescribirá los datos locales y remotos
                para los días incluidos en el archivo.
              </p>
            </div>

            {status === 'VALIDATED' && (
              <div className="flex gap-2.5 border-t border-slate-100 pt-3">
                <button
                  type="button"
                  onClick={reset}
                  className="flex-1 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={() => void handleImport()}
                  className="flex-[2] rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-800"
                >
                  Iniciar importación
                </button>
              </div>
            )}
          </div>
        )}

        {status === 'IMPORTING' && (
          <div className="flex flex-col items-center py-5">
            <div className="relative mb-4 flex h-16 w-16 items-center justify-center">
              <Loader2 className="animate-spin text-teal-700" size={38} />
              <span className="absolute text-[11px] font-semibold tabular-nums text-slate-600">
                {progressPercent}%
              </span>
            </div>
            <h4 className="text-sm font-semibold text-slate-800">Procesando registros</h4>
            <p className="mt-1 text-xs text-slate-500 tabular-nums">
              Importando {progress.current} de {progress.total} días…
            </p>

            <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full bg-teal-600 transition-all duration-300"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          </div>
        )}

        {status === 'DONE' && (
          <div role={outcomeTone.role} className="flex flex-col items-center py-5 text-center">
            <div
              className={`mb-3 flex h-12 w-12 items-center justify-center rounded-full ${outcomeTone.iconWrap}`}
            >
              <OutcomeIcon size={24} />
            </div>
            <h4 className="text-base font-semibold text-slate-900">{outcomeTone.heading}</h4>
            <p className={`mt-2 max-w-md text-xs leading-relaxed ${outcomeTone.summaryClass}`}>
              {summarizeBackupImportOutcome(results)}
            </p>
            <div className="mt-5 flex w-full gap-2.5">
              {results.outcome === 'blocked' && (
                <button
                  type="button"
                  onClick={reset}
                  className="flex-1 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
                >
                  Intentar de nuevo
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="flex-1 rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-800"
              >
                {results.outcome === 'blocked' ? 'Cerrar' : 'Entendido'}
              </button>
            </div>
          </div>
        )}

        {status === 'ERROR' && (
          <div role="alert" className="flex flex-col items-center py-5 text-center">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-600">
              <AlertCircle size={24} />
            </div>
            <h4 className="text-base font-semibold text-slate-900">Error en la operación</h4>
            <p className="mt-2 text-xs font-medium text-rose-600">{error}</p>
            <button
              type="button"
              onClick={reset}
              className="mt-5 w-full rounded-lg border border-slate-200 bg-slate-50 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100"
            >
              Intentar de nuevo
            </button>
          </div>
        )}
      </div>
    </BaseModal>
  );
};
