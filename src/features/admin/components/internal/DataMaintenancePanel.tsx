import { MONTH_NAMES } from '@/constants/export';
import React, { useState } from 'react';
import { Download, FileJson, Info, Upload } from 'lucide-react';
import {
  exportMonthRecordsWithOutcome,
  exportYearToDateRecordsWithOutcome,
} from '@/features/admin/services/dataMaintenanceService';
import { DataImportModal } from './DataImportModal';
import { DataMaintenanceExportCard } from './DataMaintenanceExportCard';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';

const months = MONTH_NAMES.map((label, index) => ({ value: index + 1, label }));

interface DataMaintenancePanelProps {
  onDailyExport?: () => void;
  onDailyImport?: () => void;
}

export const DataMaintenancePanel: React.FC<DataMaintenancePanelProps> = ({
  onDailyExport,
  onDailyImport,
}) => {
  const [showImportModal, setShowImportModal] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportWarning, setExportWarning] = useState<string | null>(null);
  const [exportSuccess, setExportSuccess] = useState(false);
  const [exportingScope, setExportingScope] = useState<'month' | 'year' | null>(null);

  const today = getClinicalCalendarDateISO();
  const currentYear = Number(today.slice(0, 4));
  const [selectedYear, setSelectedYear] = useState(currentYear);
  const [selectedMonth, setSelectedMonth] = useState(Number(today.slice(5, 7)));

  const years = Array.from({ length: 5 }, (_, i) => currentYear - i);

  const handleExport = async (scope: 'month' | 'year') => {
    setExportingScope(scope);
    setExportError(null);
    setExportWarning(null);
    setExportSuccess(false);
    try {
      const result =
        scope === 'month'
          ? await exportMonthRecordsWithOutcome(selectedYear, selectedMonth)
          : await exportYearToDateRecordsWithOutcome(selectedYear);

      // Partial: the file was downloaded, but some split days lack their episode documents.
      if (result.status === 'partial' && result.data) {
        setExportWarning(result.userSafeMessage || result.data.userSafeMessage);
        return;
      }

      if (result.status !== 'success' || !result.data) {
        setExportError(
          result.userSafeMessage || result.issues[0]?.message || 'No se pudo exportar.'
        );
        return;
      }

      setExportSuccess(true);
      setTimeout(() => setExportSuccess(false), 5000);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Error desconocido al exportar');
    } finally {
      setExportingScope(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <DataMaintenanceExportCard
          isExporting={exportingScope !== null}
          exportError={exportError}
          exportWarning={exportWarning}
          exportSuccess={exportSuccess}
          exportingScope={exportingScope}
          selectedYear={selectedYear}
          selectedMonth={selectedMonth}
          years={years}
          months={months}
          onSelectYear={setSelectedYear}
          onSelectMonth={setSelectedMonth}
          onExport={scope => void handleExport(scope)}
        />

        <section className="flex flex-col rounded-xl border border-slate-200 bg-white p-4">
          <div className="mb-3 flex items-start gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
              <Upload size={16} aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Importar respaldo por período
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Restaura un respaldo mensual o anual generado desde HHR, validando su estructura
                antes de aplicarlo.
              </p>
            </div>
          </div>

          <div className="mt-auto pt-3">
            <button
              type="button"
              onClick={() => setShowImportModal(true)}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50"
            >
              <Upload size={14} aria-hidden="true" />
              Seleccionar archivo
            </button>
          </div>
        </section>

        {/* Local browser cache JSON export/import (covers all locally stored dates, not just today) */}
        <section className="flex flex-col rounded-xl border border-slate-200 bg-white p-4 md:col-span-2">
          <div className="flex flex-col justify-between gap-3 md:flex-row md:items-center">
            <div className="flex items-start gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                <FileJson size={16} aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Respaldo local completo (JSON)
                </h2>
                <p className="mt-0.5 max-w-xl text-xs text-slate-500">
                  Exporta o importa todos los registros diarios almacenados localmente en este
                  equipo (puede incluir múltiples fechas).
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onDailyExport}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-800"
              >
                <Download size={14} aria-hidden="true" />
                Exportar registros locales
              </button>
              <button
                type="button"
                onClick={onDailyImport}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
              >
                <Upload size={14} aria-hidden="true" />
                Importar respaldo local
              </button>
            </div>
          </div>
        </section>
      </div>

      <div className="flex items-start gap-2.5 rounded-lg border border-amber-200/80 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900">
        <Info className="mt-0.5 shrink-0 text-amber-600" size={15} aria-hidden="true" />
        <p className="leading-relaxed">
          Estos archivos JSON contienen información clínica sensible. Guárdalos en ubicaciones
          protegidas; al importar, los registros se sincronizan con la base central de Firebase para
          todos los usuarios.
        </p>
      </div>

      {showImportModal && (
        <DataImportModal
          isOpen={showImportModal}
          onClose={() => setShowImportModal(false)}
          onSuccess={() => {
            // Could trigger a global refresh if needed
          }}
        />
      )}
    </div>
  );
};
